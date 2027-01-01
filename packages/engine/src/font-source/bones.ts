import { drawingPath } from './geometry.js';
import type { Drawing } from './outline.js';
import { readLayer, type Point } from './document.js';
import { array, object, records, type Dictionary } from './plist.js';

type Edge = { a: Point; b: Point; u: number; v: number; length: number; contour: number };
export type Bone = {
  x: number;
  y: number;
  nx: number;
  ny: number;
  width: number;
  dx: number;
  dy: number;
  delta: number;
  contour: number;
};
const key = 'com.userface.bones';
const cross = (x: number, y: number, u: number, v: number) => x * v - y * u;
function edgesOf(drawing: Drawing) {
  const edges: Edge[] = [];
  let a = { x: 0, y: 0 },
    first = a,
    start = 0,
    contour = -1;
  function line(b: Point) {
    const x = b.x - a.x,
      y = b.y - a.y,
      length = Math.hypot(x, y);
    if (length > 1e-6) edges.push({ a, b, u: x / length, v: y / length, length, contour });
    a = b;
    if (edges.length > 8000) throw Error('Select fewer contours');
  }
  function subdivide(p: Point[], depth = 0) {
    const end = p[p.length - 1],
      len = Math.hypot(end.x - p[0].x, end.y - p[0].y);
    if (depth >= 10 || p.slice(1).reduce((s, t, i) => s + Math.hypot(t.x - p[i].x, t.y - p[i].y), 0) - len < 0.003) {
      line(end);
      return;
    }
    const l = [p[0]],
      r = [end];
    while (p.length > 1) {
      p = p.slice(1).map((b, i) => ({ x: (p[i].x + b.x) / 2, y: (p[i].y + b.y) / 2 }));
      l.push(p[0]);
      r.unshift(p[p.length - 1]);
    }
    subdivide(l, depth + 1);
    subdivide(r, depth + 1);
  }
  for (const [, cmd, values] of drawingPath(drawing).matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const c = values.trim().split(/\s+/).map(Number);
    if (cmd === 'M') {
      edges.length = start;
      first = a = { x: c[0], y: c[1] };
      contour++;
    } else if (cmd === 'Z') {
      line(first);
      start = edges.length;
    } else if (cmd === 'L') line({ x: c[0], y: c[1] });
    else subdivide([a, ...Array.from({ length: c.length / 2 }, (_, i) => ({ x: c[i * 2], y: c[i * 2 + 1] }))]);
  }
  edges.length = start;
  return edges;
}
// Evaluate both half-rays, counting winding to disambiguate counters and
// overlaps. Reject junctions whose opposite rail has an unrelated tangent.
export function measureStrokes(drawing: Drawing, upm = 1000, contour?: number) {
  const edges = edgesOf(drawing),
    out: Bone[] = [],
    step = Math.max(2, upm / 40);
  let budget = 0;
  for (const edge of edges) {
    if (contour != null && edge.contour !== contour) continue;
    const count = Math.ceil(edge.length / step);
    for (let j = 0; j < count; j++) {
      if (++budget > 4096) throw Error('Select fewer contours');
      const nx = -edge.v,
        ny = edge.u,
        f = (j + 0.5) / count;
      const x = edge.a.x + (edge.b.x - edge.a.x) * f,
        y = edge.a.y + (edge.b.y - edge.a.y) * f;
      let winding = 0,
        positive = Infinity,
        negative = Infinity,
        pos: Edge | undefined,
        neg: Edge | undefined;
      for (const e of edges) {
        if (e === edge) continue;
        const den = cross(nx, ny, e.u, e.v);
        if (Math.abs(den) < 1e-8) continue;
        const dx = e.a.x - x,
          dy = e.a.y - y;
        const along = cross(dx, dy, nx, ny) / den;
        if (along < 0 || along >= e.length) continue;
        const d = cross(dx, dy, e.u, e.v) / den;
        if (d > 0) {
          winding += Math.sign(den);
          if (d < positive) {
            positive = d;
            pos = e;
          }
        }
        if (d < 0 && -d < negative) {
          negative = -d;
          neg = e;
        }
      }
      if (winding && winding !== 1) continue;
      const other = winding ? pos : neg,
        width = winding ? positive : negative;
      if (!other || width < 0.5 || width > upm || edge.u * other.u + edge.v * other.v > -0.78) continue;
      const sign = winding ? 1 : -1,
        cx = x + (sign * nx * width) / 2,
        cy = y + (sign * ny * width) / 2;
      // A diameter of the medial disk must fit inside the ink. A normal
      // between end caps or across a junction hits a closer side boundary.
      if (
        edges.some((e) => {
          if (e === other || e === edge) return false;
          const u = cx - e.a.x,
            v = cy - e.a.y;
          const k = Math.max(0, Math.min(e.length, u * e.u + v * e.v));
          return (u - k * e.u) ** 2 + (v - k * e.v) ** 2 < (width * 0.46) ** 2;
        })
      )
        continue;
      if (out.some((b) => Math.abs(nx * b.nx + ny * b.ny) > 0.94 && Math.hypot(cx - b.x, cy - b.y) < step * 0.55))
        continue;
      out.push({ x: cx, y: cy, nx, ny, width, dx: 0, dy: 0, delta: 0, contour: edge.contour });
    }
  }
  return out;
}

function signature(layer: Dictionary) {
  // Coordinates are included. Moving a rail is as significant as removing a node.
  const s = JSON.stringify(records(layer.shapes).map((p) => [p.closed, p.nodes, p.ref, p.ufInk]));
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ s.charCodeAt(i);
  }
  return [s.length, a, b].join('.');
}
export function bonesOf(layer: Dictionary) {
  const data = object(layer.userData) ? layer.userData[key] : null;
  if (!object(data)) return;
  const bones = records(data.bones) as Bone[];
  return {
    bones,
    stale:
      data.source !== signature(layer) ||
      bones.some((b) => ![b.x, b.y, b.nx, b.ny, b.width, b.dx, b.dy, b.delta].every(Number.isFinite) || b.width <= 0),
  };
}
export function bindBones(layer: Dictionary, bones: Bone[]) {
  const userData: Dictionary = object(layer.userData) ? { ...layer.userData } : {};
  if (!bones.length) delete userData[key];
  else userData[key] = { bones, source: signature(layer) };
  return { ...layer, userData };
}
export function weightLayer(layer: Dictionary, weight: number) {
  const result = bonesOf(layer);
  if (!result || result.stale) throw Error('Regenerate bones after editing the outline');
  const { bones } = result;
  if (!Number.isFinite(weight) || bones.some((b) => b.width + weight + b.delta < 1))
    throw Error('This change would collapse a stroke');
  function shift({ x, y }: Point) {
    let normal: Bone | undefined;
    let best = Infinity,
      dx = 0,
      dy = 0;
    for (const b of bones) {
      const u = x - b.x,
        v = y - b.y,
        d = u * b.nx + v * b.ny;
      const dist = Math.hypot(Math.abs(d) - b.width / 2, u * b.ny - v * b.nx) + 0.08 * b.width;
      if (dist >= best) continue;
      best = dist;
      normal = b;
      const expansion = ((weight + b.delta) * Math.sign(d)) / 2;
      dx = b.dx + b.nx * expansion;
      dy = b.dy + b.ny * expansion;
    }
    // Where two strokes meet, satisfy both rail displacements at their
    // intersection. Moving only the closest stroke would taper the crossbar.
    if (normal) {
      let nearest = Infinity,
        extraX = 0,
        extraY = 0;
      for (const b of bones) {
        const det = cross(normal.nx, normal.ny, b.nx, b.ny);
        if (Math.abs(det) < 0.65) continue;
        const u = x - b.x,
          v = y - b.y,
          d = u * b.nx + v * b.ny;
        const dist = Math.hypot(Math.abs(d) - b.width / 2, u * b.ny - v * b.nx);
        if (dist >= nearest || dist > best * 2 + 0.25 * b.width || Math.abs(Math.abs(d) - b.width / 2) > b.width * 0.1)
          continue;
        nearest = dist;
        const want = ((weight + b.delta) * Math.sign(d)) / 2 + (b.dx - dx) * b.nx + (b.dy - dy) * b.ny;
        extraX = (-normal.ny * want) / det;
        extraY = (normal.nx * want) / det;
      }
      dx += extraX;
      dy += extraY;
    }
    return { x: x + dx, y: y + dy };
  }
  const shapes = readLayer(layer).shapes.map((shape) => {
    if (shape.kind !== 'path' || !shape.closed || shape.data.ufInk) throw Error('Use closed outlines');
    if (shape.data.locked) throw Error('Unlock the contour first');
    const points = shape.nodes.map(shift);
    const nodes = shape.nodes.map((n, i) => {
      if (/X/.test(n.type)) throw Error('Unlock nodes first');
      let { x, y } = points[i];
      if (n.type[0] === 'o') {
        const count = points.length;
        const j = [-1, 1, -2, 2].map((d) => (i + count + d) % count).find((k) => shape.nodes[k]?.type[0] !== 'o');
        if (j != null) {
          x = n.x + points[j].x - shape.nodes[j].x;
          y = n.y + points[j].y - shape.nodes[j].y;
        }
      }
      return [
        Math.round(x * 100) / 100,
        Math.round(y * 100) / 100,
        n.type,
        ...array(array(shape.data.nodes)[i]).slice(3),
      ];
    });
    return { ...shape.data, nodes };
  });
  return bindBones(
    { ...layer, shapes },
    bones.map((b) => ({
      ...b,
      x: b.x + b.dx,
      y: b.y + b.dy,
      width: b.width + weight + b.delta,
      delta: 0,
      dx: 0,
      dy: 0,
    })),
  );
}
