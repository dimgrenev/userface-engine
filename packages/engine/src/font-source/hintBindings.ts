import { readLayer, type Shape } from './document.js';
import { array, object, type DataValue, type Dictionary } from './plist.js';

// Glyphs indexPath uses path ordinals, not positions in the mixed shapes
// array. It is unrelated to TrueType point IDs, gvar weights or coordinates.
const fields = ['origin', 'target', 'other1', 'other2'] as const;
type Field = (typeof fields)[number];
type Path = Extract<Shape, { kind: 'path' }>;
export type HintBinding = {
  layerId: string;
  hint: number;
  type: string;
  field: Field;
  address: number[];
};
export class HintBindingError extends Error {
  constructor(
    readonly binding: HintBinding,
    readonly offset: number,
  ) {
    const { hint, field, address, layerId } = binding;
    super(
      'Hint ' +
        (hint + 1) +
        ' (' +
        field +
        ') in layer ' +
        layerId +
        ' needs a replacement for contour ' +
        (address[offset] + 1) +
        ', node ' +
        (address[offset + 1] + 1) +
        '. Choose a node in Hint bindings.',
    );
    this.name = 'HintBindingError';
  }
}

export type PathChange = {
  before: Dictionary;
  after: Dictionary;
  // Source node for each output node. A generated knot or control has no
  // identity, even when it occupies a removed control's old array slot.
  origins: readonly (number | null)[];
  reversed?: boolean;
};

function indexed(value: DataValue) {
  return Array.isArray(value) || (typeof value === 'string' && /^\s*[{(]/.test(value));
}

function hasIndexedHints(layer: Dictionary) {
  return array(layer.hints).some((h) => object(h) && fields.some((key) => indexed(h[key])));
}

function address(value: DataValue): number[] | undefined {
  let parts: DataValue[];
  if (Array.isArray(value)) parts = value;
  else if (typeof value === 'string') {
    const s = value.trim();
    if (!((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('(') && s.endsWith(')')))) return;
    parts = s
      .slice(1, -1)
      .split(',')
      .map((p) => p.trim());
  } else return;
  if (parts.length < 2 || parts.length > 4) return;
  const ids = parts.map((p) => (typeof p === 'string' && /^\d+$/.test(p) ? Number(p) : p));
  if (ids.every((p): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 0 && p <= 0xffffffff))
    return ids;
}

function encode(original: DataValue, ids: number[]): DataValue {
  if (typeof original === 'string')
    return original.trimStart().startsWith('{') ? '{' + ids.join(', ') + '}' : '(' + ids.join(', ') + ')';
  return ids;
}

function same(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function bindings(layer: Dictionary, strict: boolean) {
  const result: HintBinding[] = [];
  const layerId = String(layer.layerId ?? '');
  array(layer.hints).forEach((h, hint) => {
    if (!object(h)) return;
    for (const field of fields) {
      const value = h[field];
      if (!indexed(value)) continue; // left/right bearings, ghost hints, etc.
      const ids = address(value);
      if (ids) result.push({ layerId, hint, type: String(h.type ?? ''), field, address: ids });
      else if (strict) throw Error('Invalid hint address · ' + (hint + 1) + ' · ' + field + ' · ' + layerId);
    }
  });
  return result;
}

export function layerHintBindings(layer: Dictionary): HintBinding[] {
  return bindings(layer, false);
}

function paths(layer: Dictionary) {
  return readLayer(layer).shapes.filter((shape): shape is Path => shape.kind === 'path');
}

// An expansion or extraction can move unrelated contours in the path list,
// but it cannot implicitly transfer a glyph hint to another drawing.
export function referencedContours(layer: Dictionary) {
  const result = new Set<Dictionary>();
  if (!hasIndexedHints(layer)) return result;
  const contours = paths(layer);
  for (const { address: ids } of bindings(layer, true)) {
    if (contours[ids[0]]) result.add(contours[ids[0]].data);
    if (ids.length === 4 && contours[ids[2]]) result.add(contours[ids[2]].data);
  }
  return result;
}

// An inflection or intersection names an incoming segment by its end node.
// Match both ends so splitting a span cannot silently bind it to the last piece.
function previous(path: Path, end: number) {
  if (!path.nodes[end] || path.nodes[end].type.startsWith('o')) return -1;
  for (let step = 1; step <= path.nodes.length; step++) {
    if (!path.closed && step > end) break;
    const i = (end - step + path.nodes.length) % path.nodes.length;
    if (!path.nodes[i].type.startsWith('o')) return i;
  }
  return -1;
}

function correspondence(change: PathChange) {
  const indices = new Map<number, number>();
  if (change.origins.length !== array(change.after.nodes).length) throw Error('Incomplete node correspondence');
  change.origins.forEach((source, i) => {
    if (source == null) return;
    if (indices.has(source) || source < 0 || source >= array(change.before.nodes).length)
      throw Error('Invalid node correspondence');
    indices.set(source, i);
  });
  return { ...change, indices };
}

/** Resolve every operand against the same original layer before publishing.
 * Unmodified paths are shared by identity. No mapping is stored in the file. */
export function remapLayerHints(before: Dictionary, after: Dictionary, changes: PathChange[] = []): Dictionary {
  if (!hasIndexedHints(before)) return after;
  const source = paths(before),
    output = paths(after);
  if (source.length === output.length && source.every((s, i) => s.data === output[i].data)) return after;
  const positions = new Map(output.map((p, i) => [p.data, i]));
  const edits = new Map(changes.map((c) => [c.before, correspondence(c)]));
  const hints = array(before.hints).slice();
  let changed = false;
  for (const binding of bindings(before, true)) {
    const { hint, field, address: ids } = binding;
    const next = ids.slice();
    // Two entries denote a point, three an inflection, four two intersecting spans.
    for (const offset of ids.length === 4 ? [0, 2] : [0]) {
      const p = ids[offset],
        n = ids[offset + 1];
      const fail = (): never => {
        throw new HintBindingError(binding, offset);
      };
      const path = source[p];
      if (!path?.nodes[n]) fail();
      const change = edits.get(path.data);
      const index = positions.get(change?.after ?? path.data) ?? fail();
      next[offset] = index;
      if (!change) continue;
      const node = change.indices.get(n) ?? fail();
      next[offset + 1] = node;
      if (ids.length > 2) {
        const start = change.indices.get(previous(path, n)) ?? fail();
        const [from, to] = change.reversed ? [node, start] : [start, node];
        const target = output[index];
        if (previous(target, to) !== from) fail();
        if (ids.length === 3 && (!/^[cqhur]/.test(target.nodes[to].type) || change.reversed)) fail();
        next[offset + 1] = to;
      }
    }
    if (same(ids, next)) continue;
    const row = hints[hint] as Dictionary;
    hints[hint] = { ...row, [field]: encode(row[field], next) };
    changed = true;
  }
  return changed ? { ...after, hints } : after;
}

/** Explicit replacement is the only way to change the meaning of a binding.
 * Require the exact operand shown by the inspector, not just its ordinal. */
export function rebindHint(layer: Dictionary, binding: HintBinding, shape: number, index: number): Dictionary {
  const current = layerHintBindings(layer).find((b) => b.hint === binding.hint && b.field === binding.field);
  if (
    !current ||
    current.layerId !== binding.layerId ||
    current.type !== binding.type ||
    !same(current.address, binding.address)
  )
    throw Error('Hint binding changed');
  const shapes = readLayer(layer).shapes,
    target = shapes[shape];
  if (target?.kind !== 'path' || !target.nodes[index] || target.nodes[index].type.startsWith('o'))
    throw Error('Select an on-curve node');
  const contours = shapes.filter((s): s is Path => s.kind === 'path');
  const sourceLocked = (offset: number) => {
    const path = contours[current.address[offset]];
    return path?.data.locked || path?.nodes[current.address[offset + 1]]?.type.includes('X');
  };
  if (
    layer.locked ||
    target.data.locked ||
    target.nodes[index].type.includes('X') ||
    sourceLocked(0) ||
    (current.address.length === 4 && sourceLocked(2))
  )
    throw Error('Unlock the contour and layer first');
  const hints = array(layer.hints).slice();
  const { hint, field } = current;
  const row = hints[hint] as Dictionary;
  hints[hint] = { ...row, [field]: encode(row[field], [contours.indexOf(target), index]) };
  return { ...layer, hints };
}
