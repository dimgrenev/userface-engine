import type { Node, Point } from './document.js';
import type { PathChange } from './hintBindings.js';
import { array, object, type Dictionary, type DataValue } from './plist.js';
import {
  solveSpline,
  sampleCubic,
  curvature,
  blendSpiral,
  wrapAngle,
  type SplineKind,
  type Controls,
} from './splineSolver.js';
export type { SplineKind, Controls };
export { sampleCubic };
export type Contour = { nodes: Node[]; closed: boolean; data: Dictionary; kind: 'path' };
const angle = (p: Point, q: Point) => Math.atan2(q.y - p.y, q.x - p.x);
const span = (p: Point, q: Point) => Math.hypot(q.x - p.x, q.y - p.y);
const key = 'com.userface.spline';
const dict = (v: unknown): Dictionary => (object(v) ? v : {});
export type SplineSettings = { direction?: number; tension?: number; curl?: number };
export function knotSettings(value: DataValue): SplineSettings {
  const data = dict(dict(dict(array(value)[3]).userData)[key]);
  const result: SplineSettings = {};
  for (const [name, lo, hi] of [
    ['tension', 0.75, 4],
    ['curl', 0, 10],
    ['direction', -360, 360],
  ] as const) {
    const v = data[name];
    if (v == null) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw Error('Invalid spline ' + name);
    result[name] = v;
  }
  return result;
}
export function setKnot(value: DataValue, patch: Partial<Record<keyof SplineSettings, number | null>>) {
  const row = array(value).slice(),
    attr = { ...dict(row[3]) },
    userData = { ...dict(attr.userData) },
    settings = { ...dict(userData[key]) };
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || (k !== 'direction' && v === 1)) delete settings[k];
    else settings[k] = v;
  }
  if (Object.keys(settings).length) userData[key] = settings;
  else delete userData[key];
  if (Object.keys(userData).length) attr.userData = userData;
  else delete attr.userData;
  if (Object.keys(attr).length || row.length > 4) row[3] = attr;
  else row.length = 3;
  knotSettings(row);
  return row;
}
export function transformKnot(row: DataValue, a: number, b: number, c: number, d: number) {
  if (!Array.isArray(row) || !object(row[3])) return row;
  const th = knotSettings(row).direction;
  if (th == null) return row;
  const u = Math.cos((th * Math.PI) / 180),
    v = Math.sin((th * Math.PI) / 180);
  return setKnot(row, { direction: (Math.atan2(b * u + d * v, a * u + c * v) * 180) / Math.PI });
}

export type SplineSpan = { from: number; to: number; kind: SplineKind; curves: Controls[] };
export function splineSpans(path: Contour, uniformSpirals = false): SplineSpan[] {
  const { nodes: n, closed } = path,
    count = n.length,
    raw = array(path.data.nodes);
  const ix = (i: number) => (closed ? (i + count) % count : i);
  const kind = (i: number) =>
    ((closed || i > 0) && n[i] && /^[hr]/.test(n[i].type) ? n[i].type[0] : undefined) as SplineKind | undefined;
  const smooth = (i: number) => /[st]/.test(n[i].type);
  const values = n.map((_, i) => knotSettings(raw[i]));
  const chord = (i: number) => {
    const from = n[ix(i - 1)],
      to = n[i],
      length = span(from, to);
    if (from.type.startsWith('o') || !(length > 1e-8) || !Number.isFinite(length))
      throw Error('Invalid spline segment at knot ' + (i + 1));
    return { from, to, angle: angle(from, to), length, tension: values[i].tension ?? 1 };
  };
  const linked = (i: number) => n[i].type.includes('s') && values[i].direction == null && kind(i) === kind(ix(i + 1));
  const boundary = (i: number, incoming: boolean) => {
    const { direction, curl = 1 } = values[i];
    if (direction != null) return { angle: (direction * Math.PI) / 180, curl };
    let l = ix(i - 1),
      r = ix(i + 1);
    if (!smooth(i) || !n[l] || !n[r]) return { curl };
    // A coincident straight segment still has two different source knots.
    // Infer a common tangent without changing the source topology.
    const coincident = !span(n[l], n[i]) || !span(n[i], n[r]);
    while (l !== i && n[l] && !span(n[l], n[i])) l = ix(l - 1);
    while (r !== i && n[r] && !span(n[r], n[i])) r = ix(r + 1);
    if (!n[l] || !n[r] || l === i || r === i) return { curl };
    const a = angle(n[l], n[i]),
      b = angle(n[i], n[r]);
    // A tangent join constrains direction locally. A smooth join
    // between like spans is instead solved as part of the full chain.
    if (coincident || (kind(i) && kind(r))) {
      const left = span(n[l], n[i]),
        right = span(n[i], n[r]);
      return { angle: a + (wrapAngle(b - a) * left) / (left + right), curl };
    }
    return { angle: incoming ? b : a, curl };
  };
  const result = new Map<number, SplineSpan>();
  function chain(first: number, cyclic: boolean) {
    const type = kind(first)!;
    const ends: number[] = [];
    let i = first;
    do {
      ends.push(i);
      if (!linked(i)) break;
      i = ix(i + 1);
    } while (i !== first);
    const from = ix(first - 1);
    const curves = solveSpline(
      type,
      ends.map(chord),
      cyclic,
      boundary(from, false),
      boundary(ends[ends.length - 1], true),
    );
    ends.forEach((to, j) => result.set(to, { from: ix(to - 1), to, kind: type, curves: [curves[j]] }));
  }
  for (let i = 0; i < count; i++) if (kind(i) && !linked(ix(i - 1))) chain(i, false);
  if (!result.size && count && kind(0)) chain(0, true);
  // A pinned tangent fixes direction but does not choose a radius. Match
  // the two one-sided curvatures, or ramp from zero next to a straight.
  const blends = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    if (!smooth(i) || linked(i)) continue;
    const l = result.get(i),
      r = result.get(ix(i + 1));
    if (l?.kind !== 'r' && r?.kind !== 'r') continue;
    if (l && r) {
      const a = curvature(l.curves[0], true),
        b = curvature(r.curves[0], false);
      blends.set(i, l.kind === 'h' ? a : r.kind === 'h' ? b : a * b <= 0 ? 0 : (2 * a * b) / (a + b));
    } else if ((r && (closed || i > 0) && n[i].type[0] === 'l') || (l && n[ix(i + 1)]?.type[0] === 'l'))
      blends.set(i, 0);
  }
  for (const s of result.values())
    if (s.kind === 'r') s.curves = blendSpiral(s.curves[0], blends.get(s.from), blends.get(s.to), uniformSpirals);
  return [...result.values()];
}
export function splinePoint(s: SplineSpan, t: number) {
  const pos = t * s.curves.length,
    section = Math.min(Math.floor(pos), s.curves.length - 1);
  return sampleCubic(s.curves[section], pos - section);
}
export function splineCubics(path: Contour, uniformSpirals = false): Contour {
  return resolveSplines(path, uniformSpirals);
}

function resolveSplines(path: Contour, uniformSpirals: boolean, origins?: (number | null)[]): Contour {
  if (!path.nodes.some((n) => /^[hr]/.test(n.type))) {
    if (origins) path.nodes.forEach((_, i) => origins.push(i));
    return path;
  }
  const segments = new Map(splineSpans(path, uniformSpirals).map((s) => [s.to, s]));
  const raw = array(path.data.nodes),
    nodes: Node[] = [],
    data: DataValue[] = [];
  function add({ x, y }: Point, type: string, extra: DataValue[] = [], source: number | null = null) {
    origins?.push(source);
    if (!Number.isFinite(x + y)) throw Error('Invalid spline control');
    nodes.push({ x, y, type });
    data.push([x, y, type, ...extra]);
  }
  path.nodes.forEach((n, i) => {
    const s = segments.get(i);
    const extra = setKnot(raw[i], { direction: null, tension: null, curl: null }).slice(3);
    if (!s) {
      add(n, !path.closed && i === 0 && /^[hr]/.test(n.type) ? 'l' + n.type.slice(1) : n.type, extra, i);
      return;
    }
    s.curves.forEach(([, a, b, end], k) => {
      add(a, 'o');
      add(b, 'o');
      if (k === s.curves.length - 1) add(n, 'c' + n.type.slice(1), extra, i);
      else add(end, 'cs');
    });
  });
  // Keep the first on-curve node first if its incoming edge crosses the seam.
  if (segments.has(0)) {
    const start = segments.get(0)!.curves.length * 3 - 1;
    nodes.push(...nodes.splice(0, start));
    data.push(...data.splice(0, start));
    if (origins) origins.push(...origins.splice(0, start));
  }
  return { ...path, nodes, data: { ...path.data, nodes: data } };
}

export function cubicConversion(input: Contour) {
  return cubicPathChange(input).after;
}

// Rendering and publishing share exactly the same control generation. Keep
// provenance through seam rotation and any further quartic subdivision.
export function cubicPathChange(input: Contour, uniformSpirals = false): PathChange {
  const sources: (number | null)[] = [];
  const path = resolveSplines(input, uniformSpirals, sources);
  const { nodes: n, closed } = path,
    raw = array(path.data.nodes);
  if (!n.some((p) => p.type[0] === 'u')) return { before: input.data, after: path.data, origins: sources };
  const out: DataValue[] = [];
  const origins: (number | null)[] = [];
  function copy(i: number) {
    out.push(raw[i]);
    origins.push(sources[i]);
  }
  type XY = Pick<Node, 'x' | 'y'>;
  // Match both endpoint derivatives. Degree elevation to four leaves only
  // the middle Bernstein coefficient different. B(2,4) peaks at 3/8.
  function reduce(p: XY[], attrs: DataValue[], source: number | null, depth = 0) {
    const [a, b, c, d, e] = p;
    const control = (q: XY, r: XY) => ({ x: (4 * q.x - r.x) / 3, y: (4 * q.y - r.y) / 3 });
    const mid = (q: XY, r: XY) => ({ x: (q.x + r.x) / 2, y: (q.y + r.y) / 2 });
    const left = control(b, a),
      right = control(d, e);
    if (span(mid(left, right), c) * 0.375 <= 0.125) {
      out.push([left.x, left.y, 'o'], [right.x, right.y, 'o'], [e.x, e.y, ...attrs]);
      origins.push(null, null, source);
      return;
    }
    if (depth >= 10 || out.length > 65536) throw Error('Quartic subdivision limit');
    const l = [a],
      r = [e];
    while (p.length > 1) {
      p = p.slice(1).map((v, i) => mid(p[i], v));
      l.push(p[0]);
      r.unshift(p[p.length - 1]);
    }
    reduce(l, ['cs'], null, depth + 1);
    reduce(r, attrs, source, depth + 1);
  }
  const first = n.findIndex((p) => p.type[0] !== 'o');
  if (first < 0 || (!closed && first !== 0)) throw Error('Missing start point');
  let previous = first,
    controls: number[] = [];
  if (!closed) copy(first);
  for (let j = 1; j < n.length + Number(closed); j++) {
    const k = (j + first) % n.length,
      v = n[k];
    if (v.type[0] === 'o') {
      controls.push(k);
      continue;
    }
    if (v.type[0] === 'u') {
      if (controls.length !== 3 || controls.some((i) => array(raw[i]).length > 3))
        throw Error('Check quartic controls and attached metadata');
      reduce(
        [n[previous], ...controls.map((i) => n[i]), v],
        ['c' + v.type.slice(1), ...array(raw[k]).slice(3)],
        sources[k],
      );
    } else {
      controls.forEach(copy);
      copy(k);
    }
    previous = k;
    controls = [];
  }
  if (controls.length) throw Error('Unattached controls');
  if (closed) {
    out.unshift(out.pop()!);
    origins.unshift(origins.pop()!);
  }
  return { before: input.data, after: { ...path.data, nodes: out }, origins };
}
