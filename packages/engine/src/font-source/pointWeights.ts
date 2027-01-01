import { array, object, type DataValue, type Dictionary } from './plist.js';
import type { Point } from './document.js';

// ufPoint identifies the surviving instruction target. ufBlend describes
// motion, independently of identity. Flatten weights at each subdivision so
// the document never depends on a history log or intermediate point numbers.
type Weight = [number, number];
export type BoundPoint = Point & { weights: Weight[] };

export function bind(p: Point, node: DataValue): BoundPoint {
  const data = Array.isArray(node) && object(node[3]) ? node[3] : {};
  const weights: Weight[] = [];
  if (Array.isArray(data.ufBlend)) {
    for (const pair of data.ufBlend) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'number' || typeof pair[1] !== 'number')
        throw Error('Invalid point binding');
      weights.push([pair[0], pair[1]]);
    }
  } else if (typeof data.ufPoint === 'number') weights.push([data.ufPoint, 1]);
  return { ...p, weights };
}

export function interpolate(a: BoundPoint, b: BoundPoint, t: number): BoundPoint {
  const weights = new Map<number, number>();
  for (const [i, w] of a.weights) weights.set(i, w * (1 - t));
  for (const [i, w] of b.weights) weights.set(i, (weights.get(i) ?? 0) + w * t);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, weights: [...weights] };
}

export function withWeights(node: DataValue, p: BoundPoint, copy = false): DataValue {
  if (!Array.isArray(node) || (!p.weights.length && !copy)) return node;
  const data: Dictionary = { ...(object(node[3]) ? node[3] : {}) };
  if (p.weights.length) data.ufBlend = p.weights;
  if (copy) {
    delete data.ufPoint;
    delete data.ufTargets;
  }
  if (!Object.keys(data).length) return node.slice(0, 3);
  return [...node.slice(0, 3), data, ...node.slice(4)];
}

/** A replacement redirects references only. Never assign the deleted
 * point's variation weights or native identity to the chosen node. */
export function bindTarget(shapes: DataValue, source: number, target: { shape: number; index: number } | null) {
  if (!Number.isInteger(source) || source < 0 || source > 65535) throw Error('Invalid original point');
  let found = false;
  const result = array(shapes).map((shape, k) => {
    if (!object(shape) || !Array.isArray(shape.nodes)) return shape;
    const nodes = shape.nodes.map((node, i) => {
      if (!Array.isArray(node)) return node;
      const data: Dictionary = object(node[3]) ? { ...node[3] } : {};
      if (data.ufPoint === source) throw Error('Original point still exists');
      const old = array(data.ufTargets);
      const selected = target?.shape === k && target.index === i;
      if (!selected && !old.includes(source)) return node;
      if (shape.locked || String(node[2]).includes('X')) throw Error('Locked point');
      const ids = old.filter(id => id !== source);
      if (selected) {
        ids.push(source);
        found = true;
      }
      if (ids.length) data.ufTargets = ids;
      else delete data.ufTargets;
      return [...node.slice(0, 3), data, ...node.slice(4)];
    });
    return { ...shape, nodes };
  });
  if (target && !found) throw Error('Missing replacement point');
  return result;
}
