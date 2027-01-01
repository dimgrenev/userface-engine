import { array, records, type Dictionary } from './plist.js';
import {

  glyphAt,
  indexFont,
  modern,
  readLayer,
  type Point,
  type Matrix,
  type Shape,
} from './document.js';
import { drawLayer, type Drawing } from './outline.js';

import {splineCubics} from './splines.js';
import {smartLayer} from './smart.js';
import {inkOf,expandInk} from './ink.js';
const identity: Matrix = [1, 0, 0, 1, 0, 0];
function transform(m: Matrix, p: Point) {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}
function combine(a: Matrix, [x, y, u, v, tx, ty]: Matrix): Matrix {
  const pos = transform(a, { x: tx, y: ty });
  return [a[0] * x + a[2] * y, a[1] * x + a[3] * y, a[0] * u + a[2] * v, a[1] * u + a[3] * v, pos.x, pos.y];
}

function visitDrawing(drawing: Drawing, visit: (run: Drawing, m: Matrix) => void, m = identity) {
  visit(drawing, m);
  for (const part of drawing.parts) visitDrawing(part.drawing, visit, combine(m, part.transform));
}

// Paint a glyph in a single nonzero fill. A counter must still cut through
// the outer contour after either one moves into a referenced component.
export function drawingPath(drawing: Drawing): string {
  if (!drawing.parts.length) return drawing.path;
  let path = '';
  visitDrawing(drawing, (run, m) => {
    path += m.every((v, i) => v === identity[i]) ? run.path :
      run.path.replace(/([MLQC])([^MLQCZ]+)/g, (_, command: string, values: string) => {
        const coords = values.trim().split(/\s+/).map(Number);
        for (let i = 0; i < coords.length; i += 2) {
          const p = transform(m, { x: coords[i], y: coords[i + 1] });
          coords[i] = p.x;
          coords[i + 1] = p.y;
        }
        return command + coords.join(' ');
      });
  });
  return path;
}

// Measure the actual outline, including affine component transforms. Control
// handles can lie outside the ink. Use extrema of each projected Bézier.
export function bearings(drawing: Drawing, width: number) {
  let min = Infinity,
    max = -Infinity;
  function extend(x: number) {
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  function visit(run: Drawing, m: Matrix) {
    let last = 0;
    for (const segment of run.path.matchAll(/([MLQC])([^MLQCZ]+)/g)) {
      const pairs = segment[2].trim().split(/\s+/).map(Number);
      const x = (i: number) => m[0] * pairs[i] + m[2] * pairs[i + 1] + m[4];
      const end = x(pairs.length - 2);
      extend(end);
      if (segment[1] === 'C' || segment[1] === 'Q') {
        const p = segment[1] === 'C' ? x(0) : last + (2 * (x(0) - last)) / 3;
        const q = segment[1] === 'C' ? x(2) : end + (2 * (x(0) - end)) / 3;
        const a = -last + 3 * p - 3 * q + end,
          b = 2 * (last - 2 * p + q),
          c = p - last;
        const d = Math.sqrt(b * b - 4 * a * c);
        const roots = Math.abs(a) < 1e-10 ? [-c / b] : [(-b + d) / (2 * a), (-b - d) / (2 * a)];
        for (const t of roots)
          if (t > 0 && t < 1) {
            const u = 1 - t;
            extend(u * u * u * last + 3 * u * u * t * p + 3 * u * t * t * q + t * t * t * end);
          }
      }
      last = end;
    }
  }
  visitDrawing(drawing, visit);
  return Number.isFinite(min + max + width) ? { left: Math.round(min), right: Math.round(width - max) } : null;
}
type PathShape = Extract<Shape, { kind: 'path' }>;
function mapNodes(shape: PathShape, m: Matrix) {
  const nodes = array(shape.data.nodes).map((old, i) => {
    const p = shape.nodes[i];
    if (p.type.includes('X')) throw Error('Locked point');
    const { x, y } = transform(m, p);
    if (!Number.isFinite(x + y)) throw Error('Invalid point');
    return Array.isArray(old) ? [x, y, ...old.slice(2)] : String(old).replace(/^\s*\S+\s+\S+/, () => x + ' ' + y);
  });
  return { ...shape.data, nodes };
}
export function setBearing(font: Dictionary, layer: Dictionary, side: 'left' | 'right', value: number): Dictionary {
  const { drawing, issues } = drawLayer(font, layer, indexFont(font));
  const width = Number(layer.width ?? 0);
  const old = bearings(drawing, width);
  if (!old || issues.length || !Number.isFinite(value)) throw Error('Cannot measure the outline');
  const dx = value - old[side];
  if (side === 'right') return { width: width + dx };
  const move: Matrix = [1, 0, 0, 1, dx, 0];
  const result: Dictionary = { width: width + dx };
  const byData = new Map(readLayer(layer).shapes.map((shape) => [shape.data, shape]));
  for (const key of ['shapes', 'components', 'paths'])
    if (Array.isArray(layer[key])) {
      result[key] = records(layer[key]).map((data) => {
        const shape = byData.get(data);
        if (!shape || shape.kind === 'other' || data.locked) throw Error('Unmovable shape');
        if (shape.kind === 'path') return mapNodes(shape, move);
        const [a, b, c, d, x, y] = shape.matrix;
        return modern(font) && data.transform == null
          ? { ...data, pos: [x + dx, y], alignment: -1 }
          : { ...data, transform: '{' + [a, b, c, d, x + dx, y].join(', ') + '}', alignment: -1 };
      });
    }
  if (Array.isArray(layer.anchors))
    result.anchors = readLayer(layer).anchors.map(({ x, y }, i) => {
      const data = records(layer.anchors)[i];
      if (data.locked) throw Error('Locked anchor');
      return modern(font) ? { ...data, pos: [x + dx, y] } : { ...data, position: '{' + (x + dx) + ', ' + y + '}' };
    });
  return result;
}

export function decompose(
  font: Dictionary,
  layer: Dictionary,
  shape: Extract<Shape, { kind: 'component' }>,
): Dictionary {
  const names = indexFont(font),
    stack = new Set([layer]),
    paths: Dictionary[] = [];
  let count = 0;
  function expand(item: Extract<Shape, { kind: 'component' }>, parent: Dictionary, m: Matrix) {

    const target = glyphAt(font, names.get(item.ref) ?? -1);
    const child = target && smartLayer(target,parent,item.data);
    if (!child || stack.has(child) || stack.size >= 48 || ++count > 4096) throw Error('Invalid component: ' + item.ref);
    const matrix = combine(m, item.matrix);
    stack.add(child);
    for (const part of readLayer(child).shapes) {
      if (part.kind === 'component') expand(part, child, matrix);
      else if(part.kind==='path'){
        const ink=inkOf(part.data);
        if(ink){for(const path of readLayer({shapes:expandInk(part,ink)}).shapes)if(path.kind==='path')paths.push(mapNodes(path,matrix))}
        else paths.push(mapNodes(splineCubics(part),matrix));
      }
      else throw Error('Unknown component shape');
    }
    stack.delete(child);
  }
  expand(shape, layer, identity);
  if (!paths.length) throw Error('Empty component');
  if (array(layer.shapes).includes(shape.data))
    return { shapes: array(layer.shapes).flatMap((s) => (s === shape.data ? paths : [s])) };
  return {
    components: array(layer.components).filter((c) => c !== shape.data),
    paths: [...array(layer.paths), ...paths],
  };
}

export function anchorMatches(font: Dictionary, layer: Dictionary, names: Map<string, number>) {
  const view = readLayer(layer);
  const base = new Map(view.anchors.map((a) => [a.name, { x: a.x, y: a.y }]));
  return view.shapes.map((shape) => {
    const matches: { name: string; at: Point }[] = [];
    if (shape.kind !== 'component') return matches;
    const glyph = glyphAt(font, names.get(shape.ref) ?? -1);
    if(Number(shape.data.traverseAnchors??1)===0)return matches;
    let target;
    try{target=glyph && smartLayer(glyph,layer,shape.data)}catch{return matches;}
    if (!target) return matches;
    const anchors = readLayer(target).anchors;
    for (const mark of anchors) {
      if (!mark.name.startsWith('_')) continue;
      const name = mark.name.slice(1),
        pos = base.get(name);
      if (pos) {
        const { x, y } = transform(shape.matrix, mark);
        matches.push({ name, at: { x: pos.x - x + shape.matrix[4], y: pos.y - y + shape.matrix[5] } });
      }
    }
    for (const anchor of anchors)
      if (!anchor.name.startsWith('_')) base.set(anchor.name, transform(shape.matrix, anchor));
    return matches;
  });
}
