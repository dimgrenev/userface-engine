/*!
 * New Spiral algorithm adapted from https://github.com/raphlinus/spline-research (1a0fd3d).
 * Copyright (c) 2019 Raph Levien
 *
 * Permission is hereby granted, free of charge, to any
 * person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the
 * Software without restriction, including without
 * limitation the rights to use, copy, modify, merge,
 * publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software
 * is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice
 * shall be included in all copies or substantial portions
 * of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
 * TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
 * SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
 * OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
 * IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */
import type { Point } from './document.js';

export type SplineKind = 'h' | 'r';
export type Chord = { from: Point; to: Point; angle: number; length: number; tension: number };
export type Boundary = { angle?: number; curl: number };
export type Controls = [Point, Point, Point, Point];
export const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const sin = Math.sin,
  cos = Math.cos;

// Hobby (1986). With equal incoming/outgoing tension on each span, the
// zero-angle mock curvatures, up to a common factor, are
//   tau / length * [(1-3*tau)*a + b, a + (1-3*tau)*b].
// Keep the signed turning angles unwrapped for the linear solve.
function hobby(edges: Chord[], cyclic: boolean, start: Boundary, end: Boundary) {
  const size = edges.length + (cyclic ? 0 : 1);
  const rows = Array.from({ length: size }, () => ({ left: 0, mid: 0, right: 0, rhs: 0 }));
  const last = size - 1;
  for (let i = 0; i < size; i++) {
    const prev = edges[(i + edges.length - 1) % edges.length],
      next = edges[i % edges.length];
    const row = rows[i];
    if (!cyclic && (i === 0 || i === last)) {
      const left = i === 0,
        boundary = left ? start : end;
      const chord = left ? next : prev;
      row.mid = 1;
      if (boundary.angle != null) row.rhs = wrapAngle(boundary.angle - chord.angle);
      else {
        const k = 3 * chord.tension - 1;
        const ratio = (1 + boundary.curl * k) / (k + boundary.curl);
        // Unknowns are outgoing angles relative to the next chord, except
        // at the open end where we use the final chord.
        if (left) {
          row.right = ratio;
          if (size > 2) row.rhs = -ratio * wrapAngle(edges[1].angle - next.angle);
        } else row.left = ratio;
      }
      continue;
    }
    const turn = wrapAngle(next.angle - prev.angle);
    const after = edges[(i + 1) % edges.length];
    row.left = prev.tension / prev.length;
    row.right = next.tension / next.length;
    const back = (3 * prev.tension - 1) * row.left;
    row.mid = back + (3 * next.tension - 1) * row.right;
    row.rhs = -back * turn - (cyclic || i + 1 < last ? row.right * wrapAngle(after.angle - next.angle) : 0);
  }
  // Bordered tridiagonal elimination, including the wrap-around coefficients.
  // Eliminate the open block with two RHS columns, then solve the seam.
  if (size === 2 && !cyclic && start.angle == null && end.angle == null) return [edges[0].angle, edges[0].angle];
  const base = new Float64Array(size),
    seam = new Float64Array(size);
  const check = (v: number) => {
    if (!Number.isFinite(v) || Math.abs(v) < 1e-14) throw Error('Indeterminate Hobby tangents');
    return v;
  };
  for (let i = 0; i < last; i++) {
    const r = rows[i];
    const factor = i ? r.left / rows[i - 1].mid : 0;
    r.mid = check(r.mid - (i ? factor * rows[i - 1].right : 0));
    base[i] = r.rhs - (i ? factor * base[i - 1] : 0);
    seam[i] = -(i === 0 ? r.left : 0) - (i === last - 1 ? r.right : 0) - (i ? factor * seam[i - 1] : 0);
  }
  for (let i = last - 1; i >= 0; i--) {
    const r = rows[i];
    base[i] = (base[i] - r.right * base[i + 1]) / r.mid;
    seam[i] = (seam[i] - r.right * seam[i + 1]) / r.mid;
  }
  const r = rows[last];
  base[last] =
    (r.rhs - r.left * base[last - 1] - r.right * base[0]) / check(r.mid + r.left * seam[last - 1] + r.right * seam[0]);
  return rows.map((_, i) => edges[Math.min(i, edges.length - 1)].angle + base[i] + seam[i] * base[last]);
}

function velocity(a: number, b: number) {
  const c = (3 - Math.sqrt(5)) / 2;
  const x = sin(a) - sin(b) / 16,
    y = sin(b) - sin(a) / 16;
  return Math.min(4, (2 + Math.SQRT2 * x * y * (cos(a) - cos(b))) / (3 * (1 + (1 - c) * cos(a) + c * cos(b))));
}

// New Spiral. Signed distances matter: abs() would introduce a jump when
// the tangent passes a cusp. See Levien, spline-research, curves.js.
function spiralArm(a: number, b: number) {
  const offset = 0.3 * sin(2 * b - 0.4 * sin(2 * b));
  const q = a - offset;
  return (cos(q) - 0.2 * cos(3 * q)) / 2.4;
}

function endTurn(a: number, b: number, scale: number) {
  const u = spiralArm(a, b),
    v = spiralArm(b, a);
  return Math.atan2(2 * scale * (-sin(a) + v * sin(a + b)), 3 * u * Math.abs(u));
}

function spiral(edges: Chord[], cyclic: boolean, start: Boundary, end: Boundary) {
  const n = edges.length,
    count = n + (cyclic ? 0 : 1);
  const angles = Array.from({ length: count }, (_, i) => {
    if (!cyclic && !i) return start.angle ?? edges[0].angle;
    if (!cyclic && i === n) return end.angle ?? edges[n - 1].angle;
    const l = edges[(i + n - 1) % n],
      r = edges[i];
    return l.angle + (wrapAngle(r.angle - l.angle) * l.length) / (l.length + r.length);
  });
  const steps = new Float64Array(count);
  // Match curvature angles scaled by the geometric mean chord. Jacobi
  // updates ensure closed contours do not depend on the first knot.
  for (let pass = 0; pass < 64; pass++) {
    let max = 0;
    if (!cyclic) {
      if (start.angle == null) angles[0] = edges[0].angle + 0.5 * sin(2 * (edges[0].angle - angles[1]));
      if (end.angle == null) angles[n] = edges[n - 1].angle - 0.5 * sin(2 * (angles[n - 1] - edges[n - 1].angle));
    }
    for (let i = cyclic ? 0 : 1; i < n; i++) {
      const l = edges[(i + n - 1) % n],
        r = edges[i];
      const a = angles[(i + count - 1) % count] - l.angle,
        d = r.angle - angles[(i + 1) % count];
      const scale = Math.sqrt(r.length / l.length);
      const error = (th: number) => endTurn(l.angle - th, a, scale) - endTurn(th - r.angle, d, 1 / scale);
      const e = error(angles[i]);
      const deriv = (error(angles[i] + 1e-5) - error(angles[i] - 1e-5)) / 2e-5;
      if (Math.abs(deriv) < 1e-10 && Math.abs(e) > 1e-7) throw Error('Indeterminate spiral tangent');
      steps[i] = Math.abs(e) < 1e-10 ? 0 : Math.max(-0.5, Math.min(0.5, -e / deriv)) * Math.tanh(0.25 * (pass + 1));
      max = Math.max(max, Math.abs(e));
    }
    if (max < 1e-9) break;
    for (let i = 0; i < count; i++) angles[i] += steps[i];
    if (pass === 63 && max > 1e-4) throw Error('Spiral did not converge. Add a corner or constrain the tangent.');
  }
  return angles;
}

export function solveSpline(kind: SplineKind, edges: Chord[], cyclic: boolean, start: Boundary, end: Boundary) {
  const angles = kind === 'h' ? hobby(edges, cyclic, start, end) : spiral(edges, cyclic, start, end);
  return edges.map(({ from, to, angle, length, tension }, i): Controls => {
    const u = angles[i],
      v = angles[(i + 1) % angles.length];
    const a = wrapAngle(u - angle),
      b = wrapAngle(angle - v);
    const arm = (x: number, y: number) => length * (kind === 'h' ? velocity(x, y) / tension : spiralArm(x, y));
    const s = arm(a, b),
      t = arm(b, a);
    if (!Number.isFinite(s + t)) throw Error('Invalid spline controls');
    return [
      from,
      { x: from.x + s * cos(u), y: from.y + s * sin(u) },
      { x: to.x - t * cos(v), y: to.y - t * sin(v) },
      to,
    ];
  });
}
export function sampleCubic([a, b, c, d]: Controls, t: number) {
  const u = 1 - t;
  const axis = (k: 'x' | 'y') => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
  return { x: axis('x'), y: axis('y') };
}
export function curvature([a, b, c, d]: Controls, atEnd: boolean) {
  const p = atEnd ? d : a,
    q = atEnd ? c : b,
    r = atEnd ? b : c;
  const dx = q.x - p.x,
    dy = q.y - p.y,
    len = Math.hypot(dx, dy);
  return len < 1e-9 ? 0 : ((atEnd ? -1 : 1) * 2 * (dx * (r.y - p.y) - dy * (r.x - p.x))) / (3 * len ** 3);
}

// C2 correction for constrained New Spiral joins. Match position, tangent
// and endpoint curvature by a quintic Hermite correction. Four fixed cubic
// spans give identical topology across masters, even at zero curvature.
export function blendSpiral(original: Controls, k0?: number, k1?: number, uniform = false): Controls[] {
  if (!uniform && k0 == null && k1 == null) return [original];
  function rescale(p: Point, q: Point, k: number | undefined, atEnd: boolean) {
    if (k == null) return q;
    const old = curvature(original, atEnd);
    const ratio = Math.abs(old) < 1e-12 ? 1 : k / old;
    const f = ratio < 0 ? 1 : 3 / (2 + ratio);
    return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
  }
  const [a, b, c, d] = original;
  const curve: Controls = [a, rescale(a, b, k0, false), rescale(d, c, k1, true), d];
  function adjust(p: Point, q: Point, k: number | undefined, atEnd: boolean) {
    const x = q.x - p.x,
      y = q.y - p.y;
    const f = k == null ? 0 : (atEnd ? -1 : 1) * 9 * Math.hypot(x, y) * (k - curvature(curve, atEnd));
    return { x: -f * y, y: f * x };
  }
  const j = adjust(a, curve[1], k0, false),
    l = adjust(d, curve[2], k1, true);
  function at(t: number, derivative: number) {
    const u = 1 - t;
    const axis = (k: 'x' | 'y') => {
      const h = (x: number) => 0.5 * x * x * (1 - x) ** 3,
        dh = (x: number) => 0.5 * x * (1 - x) ** 2 * (2 - 5 * x);
      const [a, b, c, d] = curve;
      const slope = 3 * (u * u * (b[k] - a[k]) + 2 * u * t * (c[k] - b[k]) + t * t * (d[k] - c[k]));
      return sampleCubic(curve, t)[k] + j[k] * h(t) + l[k] * h(u) + derivative * (slope + j[k] * dh(t) - l[k] * dh(u));
    };
    return { x: axis('x'), y: axis('y') };
  }
  return Array.from({ length: 4 }, (_, i) => [
    at(i / 4, 0),
    at(i / 4, 1 / 12),
    at((i + 1) / 4, -1 / 12),
    at((i + 1) / 4, 0),
  ]);
}
