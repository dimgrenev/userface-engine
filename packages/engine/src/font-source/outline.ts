import { glyphAt, readLayer, type Shape, type Point, type Matrix } from './document.js';
import type { Dictionary } from './plist.js';
import {inkOf, expandInk} from './ink.js';
import {splineCubics,type Contour} from './splines.js';
import {smartLayer} from './smart.js';
export function outlinePath(shape:Contour){
  const ink=inkOf(shape.data);
  if(!ink)return plainPath(splineCubics(shape));
  return readLayer({shapes:expandInk(shape,ink)}).shapes.map(p=>plainPath(p as Contour)).join('');
}
const point = (p: Point) => p.x + ' ' + p.y;
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// SVG has no quartic segment. Subdivide only the display curve, leaving the
// original five control points editable and intact for source export.
function quartic(p: Point[], depth = 0): string {
  const [a,b,c,d,e] = p;
  const flat = [b,c,d].every((v,i) => {
    const t = (i + 1) / 4;
    return Math.hypot(v.x - a.x - (e.x - a.x) * t, v.y - a.y - (e.y - a.y) * t) < .125;
  });
  if (flat || depth >= 10) return 'L' + point(e);
  const ab = midpoint(a,b), bc = midpoint(b,c), cd = midpoint(c,d), de = midpoint(d,e);
  const l = midpoint(ab,bc), m = midpoint(bc,cd), r = midpoint(cd,de);
  const f = midpoint(l,m), g = midpoint(m,r), h = midpoint(f,g);
  return quartic([a,ab,l,f,h], depth + 1) + quartic([h,g,r,de,e], depth + 1);
}

/** The node type describes the segment ending at that node. Closed paths
 * may start with handles, and consecutive quadratic handles imply midpoints. */
function plainPath(shape: Extract<Shape, { kind: 'path' }>): string {
  const { nodes, closed } = shape;
  if (!nodes.length) return '';
  if (nodes.some(n => !Number.isFinite(n.x) || !Number.isFinite(n.y))) throw Error('Invalid point');
  const start = nodes.findIndex(n => !n.type.startsWith('o'));
  if (!closed && start !== 0) throw Error('Missing start point');
  if (start < 0) {
    return 'M' + point(midpoint(nodes[nodes.length - 1], nodes[0])) +
      nodes.map((p, i) => 'Q' + point(p) + ' ' + point(midpoint(p, nodes[(i + 1) % nodes.length]))).join('') + 'Z';
  }
  let d = 'M' + point(nodes[start]), previous = nodes[start];
  const handles: Point[] = [];
  for (let i = 1; i < nodes.length + Number(closed); i++) {
    const n = nodes[(start + i) % nodes.length], type = n.type[0];
    if (type === 'o') { handles.push(n); continue; }
    if (type === 'c' && handles.length === 2) d += 'C' + handles.map(point).join(' ') + ' ' + point(n);
    else if (type === 'u' && handles.length === 3) d += quartic([previous, ...handles, n]);
    else if (type === 'q' && handles.length) {
      handles.forEach((h, j) => { d += 'Q' + point(h) + ' ' + point(handles[j + 1] ? midpoint(h, handles[j + 1]) : n); });
    } else if ((type === 'l' || type === 'm') && !handles.length) d += (type === 'l' ? 'L' : 'M') + point(n);
    else throw Error('Unsupported segment: ' + n.type + ' / ' + handles.length);
    previous = n;
    handles.length = 0;
  }
  if (handles.length) throw Error('Unattached handles');
  return d + (closed ? 'Z' : '');
}

export type Drawing = { path: string; parts: { transform: Matrix; drawing: Drawing; index: number }[] };
export function drawLayer(font: Dictionary, layer: Dictionary, names: Map<string, number>) {
  const issues = new Set<string>(), stack = new Set<Dictionary>();
  let count = 0;
  function draw(data: Dictionary): Drawing {
    const result: Drawing = { path: '', parts: [] };
    if (stack.has(data)) { issues.add('Circular component'); return result; }
    if (stack.size >= 48 || ++count > 4096) { issues.add('Component limit'); return result; }
    stack.add(data);
    readLayer(data).shapes.forEach((shape, index) => {
      if (shape.kind === 'path') {
        try { result.path += outlinePath(shape); }
        catch (error) { issues.add(String(error)); }
      } else if (shape.kind === 'component') {
        const glyph = glyphAt(font, names.get(shape.ref) ?? -1);
        let child;
        try {child=glyph && smartLayer(glyph,data,shape.data)}
        catch(e){issues.add(String(e));return;}
        if (!child || !shape.matrix.every(Number.isFinite)) issues.add('Unresolved component: ' + shape.ref);
        else result.parts.push({ transform: shape.matrix, drawing: draw(child), index });
      } else issues.add('Unsupported shape');
    });
    stack.delete(data);
    return result;
  }
  return { drawing: draw(layer), issues: Array.from(issues) };
}
