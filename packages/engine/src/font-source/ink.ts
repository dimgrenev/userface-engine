import type { Node, Point } from './document.js';
import { array, object, type Dictionary, type DataValue } from './plist.js';
import { splineCubics, type Contour } from './splines.js';

export type Nib = { width: number; angle: number; ratio: number };
export type Ink = Nib & {
  mode: 'stroke' | 'brush';
  cap: 'round' | 'flat' | 'square';
  join: 'round' | 'bevel' | 'miter';
};
export const defaultInk: Ink = { mode: 'stroke', cap: 'round', join: 'round', width: 60, angle: 30, ratio: 0.4 };
function validNib(n: Nib) {
  if (
    ![n.width, n.angle, n.ratio].every(Number.isFinite) ||
    n.width <= 0 ||
    n.width > 16384 ||
    n.ratio < 0.01 ||
    n.ratio > 1
  )
    throw Error('Invalid nib dimensions');
}
export function inkOf(path: Dictionary): Ink | undefined {
  const v = path.ufInk;
  if (!object(v)) return;
  const ink = v as Ink;
  validNib(ink);
  if (
    !['stroke', 'brush'].includes(ink.mode) ||
    !['round', 'flat', 'square'].includes(ink.cap) ||
    !['round', 'bevel', 'miter'].includes(ink.join)
  )
    throw Error('Invalid stroke style');
  return ink;
}
export function nibAt(path: Dictionary, i: number, defaults: Ink) {
  const attrs = array(array(path.nodes)[i])[3];
  const override = object(attrs) ? attrs.ufNib : null;
  const nib: Nib = object(override) ? { ...defaults, ...override } : defaults;
  validNib(nib);
  return nib;
}
export function setNib(path: Dictionary, index: number, nib: Nib | null) {
  const nodes = array(path.nodes).slice(),
    node = nodes[index];
  if (!Array.isArray(node) || /^[o]|X/.test(String(node[2]))) throw Error('Select an unlocked on-curve node');
  const attrs: Dictionary = object(node[3]) ? { ...node[3] } : {};
  if (nib) {
    validNib(nib);
    attrs.ufNib = { width: nib.width, ratio: nib.ratio, angle: nib.angle };
  } else delete attrs.ufNib;
  nodes[index] = [...node.slice(0, 3), ...(Object.keys(attrs).length ? [attrs] : []), ...node.slice(4)];
  return { ...path, nodes };
}
export function clearInk(path: Dictionary) {
  const data = { ...path };
  delete data.ufInk;
  data.nodes = array(path.nodes).map((n) => {
    if (!Array.isArray(n) || !object(n[3]) || !n[3].ufNib) return n;
    const attr = { ...n[3] };
    delete attr.ufNib;
    return [...n.slice(0, 3), ...(Object.keys(attr).length ? [attr] : []), ...n.slice(4)];
  });
  return data;
}

const plus = (p: Point, q: Point): Point => ({ x: p.x + q.x, y: p.y + q.y });
const minus = (p: Point, q: Point): Point => ({ x: p.x - q.x, y: p.y - q.y });
const mul = (p: Point, t: number): Point => ({ x: p.x * t, y: p.y * t });
const norm = (p: Point) => Math.hypot(p.x, p.y);
const cross = (p: Point, q: Point) => p.x * q.y - p.y * q.x;
const dot = (p: Point, q: Point) => p.x * q.x + p.y * q.y;
const rot = (p: Point, a: number) => ({
  x: p.x * Math.cos(a) - p.y * Math.sin(a),
  y: p.y * Math.cos(a) + p.x * Math.sin(a),
});
function bezier(row: Point[], t: number) {
  while (row.length > 1) row = row.slice(1).map((p, i) => plus(mul(row[i], 1 - t), mul(p, t)));
  return row[0];
}
function lerp(a: Nib, b: Nib, t: number): Nib {
  const d = ((((b.angle - a.angle) % 180) + 270) % 180) - 90;
  return { width: a.width + (b.width - a.width) * t, angle: a.angle + d * t, ratio: a.ratio + (b.ratio - a.ratio) * t };
}
type Sample = { p: Point; u: Point; nib: Nib };
function segments(path: Contour, ink: Ink) {
  const { nodes, closed, data } = splineCubics(path),
    n = nodes.length;
  const first = nodes.findIndex((p) => p.type[0] !== 'o');
  if (first < 0 || (!closed && first > 0) || n < 2) throw Error('Draw a centerline with two or more knots');
  const runs: Sample[][] = [];
  let a = first,
    handles: Node[] = [];
  for (let k = 1; k < n + Number(closed); k++) {
    const i = (first + k) % n,
      p = nodes[i];
    if (p.type[0] === 'o') {
      handles.push(p);
      continue;
    }
    // A chain of TrueType handles implies on-curve midpoints. Split
    // only the evaluator and keep nib overrides indexed by source nodes.
    const from = nibAt(data, a, ink),
      to = nibAt(data, i, ink);
    const count = p.type[0] === 'q' ? Math.max(1, handles.length) : 1;
    const midpoint = (j: number) => mul(plus(handles[j], handles[j + 1]), 0.5);
    for (let segment = 0; segment < count; segment++) {
      const points =
          count === 1
            ? [nodes[a], ...handles, p]
            : [
                segment ? midpoint(segment - 1) : nodes[a],
                handles[segment],
                segment === count - 1 ? p : midpoint(segment),
              ],
        degree = points.length - 1;
      const degreeFor: Record<string, number> = { m: 1, l: 1, q: 2, c: 3, u: 4 };
      if (degreeFor[p.type[0]] !== degree) throw Error('Invalid centerline segment');
      const vel = points.slice(1).map((q, j) => minus(q, points[j]));
      const begin = lerp(from, to, segment / count),
        end = lerp(from, to, (segment + 1) / count);
      function sample(t: number): Sample {
        let d = bezier(vel, t);
        if (norm(d) < 1e-8) d = bezier(vel, t < 0.5 ? t + 1e-5 : t - 1e-5);
        if (norm(d) < 1e-10) throw Error('Zero-length stroke segment');
        return { p: bezier(points, t), u: mul(d, 1 / norm(d)), nib: lerp(begin, end, t) };
      }
      const steps =
        degree === 1 && (ink.mode === 'stroke' || (begin.angle === end.angle && begin.ratio === end.ratio)) ? 1 : 24;
      runs.push(Array.from({ length: steps + 1 }, (_, j) => sample(j / steps)));
      if (runs.length > 2048) throw Error('Stroke segment limit');
    }
    a = i;
    handles = [];
  }
  if (handles.length || !runs.length) throw Error('Incomplete stroke');
  return runs;
}

// Support function of a rotated ellipse. The contact point of an angled
// pen is generally not on the outline normal.
function support(dir: Point, nib: Nib, brush: boolean) {
  if (!brush) return mul(dir, nib.width / 2);
  const a = (nib.angle * Math.PI) / 180,
    n = rot(dir, -a),
    s = nib.ratio;
  return rot(mul({ x: n.x, y: n.y * s * s }, nib.width / 2 / Math.hypot(n.x, s * n.y)), a);
}
export function expandInk(path: Contour, ink: Ink): Dictionary[] {
  const runs = segments(path, ink),
    brush = ink.mode === 'brush';
  const normal = (s: Sample) => ({ x: -s.u.y, y: s.u.x });
  const edge = (s: Sample) => plus(s.p, support(normal(s), s.nib, brush));
  const backwards = runs
    .slice()
    .reverse()
    .map((run) =>
      run
        .slice()
        .reverse()
        .map((s) => ({ ...s, u: mul(s.u, -1) })),
    );
  const out: Dictionary[] = [];
  let nodes: DataValue[] = [];
  const point = (p: Point, type = 'l') => {
    if (!Number.isFinite(p.x + p.y)) throw Error('Invalid stroke');
    nodes.push([p.x, p.y, type]);
  };
  function arc(s: Sample, angle: number) {
    const steps = Math.ceil(Math.abs(angle) / (Math.PI / 4)),
      h = angle / steps;
    const at = (a: number) => plus(s.p, support(rot(normal(s), a), s.nib, brush));
    const delta = (a: number) => mul(minus(at(a + 1e-5), at(a - 1e-5)), (0.5e5 * h) / 3);
    for (let i = 0; i < steps; i++) {
      point(plus(at(i * h), delta(i * h)), 'o');
      point(minus(at((i + 1) * h), delta((i + 1) * h)), 'o');
      point(at((i + 1) * h), 'c');
    }
  }
  function cap(s: Sample) {
    if (ink.cap === 'round') arc(s, -Math.PI);
    else {
      const opposite = minus(mul(s.p, 2), edge(s));
      if (ink.cap === 'square') {
        const v = mul(s.u, s.nib.width / 2);
        point(plus(edge(s), v));
        point(plus(opposite, v));
      }
      point(opposite);
    }
  }
  function side(lines: Sample[][]) {
    for (let j = 0; j < lines.length; j++) {
      const run = lines[j],
        start = run[0],
        end = run[run.length - 1];
      if (!j && !nodes.length) point(edge(start));
      for (let i = 1; i < run.length; i++) {
        const a = edge(run[i - 1]),
          b = edge(run[i]);
        if (run.length > 2) {
          const prev = i > 1 ? edge(run[i - 2]) : minus(mul(a, 2), b);
          const next = i + 1 < run.length ? edge(run[i + 1]) : minus(mul(b, 2), a);
          point(plus(a, mul(minus(b, prev), 1 / 6)), 'o');
          point(minus(b, mul(minus(next, a), 1 / 6)), 'o');
          point(b, 'c');
        } else point(b);
      }
      const next = lines[(j + 1) % lines.length][0];
      if (j === lines.length - 1 && !path.closed) {
        cap(end);
        return;
      }
      const turn = cross(end.u, next.u),
        theta = Math.atan2(turn, dot(end.u, next.u));
      if (Math.abs(theta) < 1e-6) continue;
      if (theta < 0 && ink.join === 'round') {
        arc(end, theta);
        continue;
      }
      const x = edge(end),
        y = edge(next);
      if (Math.abs(turn) > 1e-6 && (ink.join === 'miter' || theta > 0)) {
        const d = cross(minus(y, x), next.u) / turn;
        if (Math.abs(d) < end.nib.width * 2) {
          const intersection = plus(x, mul(end.u, d));
          if (theta > 0 && run.length === 2 && lines[(j + 1) % lines.length].length === 2) {
            nodes.pop();
            point(intersection);
            if (j === lines.length - 1 && path.closed) nodes[0] = nodes.at(-1)!;
            continue;
          }
          point(intersection);
        }
      }
      point(y);
    }
  }
  function finish() {
    const a = array(nodes[0]),
      b = array(nodes[nodes.length - 1]);
    if (Math.hypot(Number(a[0]) - Number(b[0]), Number(a[1]) - Number(b[1])) < 1e-6) {
      nodes[0] = nodes.pop()!;
    }
    if (nodes.length < 3) throw Error('Collapsed stroke');
    const data = clearInk(path.data);
    out.push({ ...data, closed: 1, nodes });
    nodes = [];
  }
  side(runs);
  if (path.closed) finish();
  side(backwards);
  finish();
  return out;
}
