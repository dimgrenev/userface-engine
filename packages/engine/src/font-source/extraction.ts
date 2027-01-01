import { referencedContours, remapLayerHints } from './hintBindings.js';
import { array, records, type Dictionary } from './plist.js';
import { glyphAt, modern, readLayer, type Selection } from './document.js';
import { outlinePath } from './outline.js';

/** Omitted = use an unambiguous match. Null = intentionally leave this layer alone. */
export type ExtractionChoices = Record<string, number | null>;
export type ContourOption = {
  shape: number;
  count: number;
  path: string;
  compatible: boolean;
};
export type ExtractionLayer = {
  id: string;
  options: ContourOption[];
  viewBox: string;
  match?: number;
  blocked?: 'locked' | 'hints' | 'empty';
};

function contours(layer: Dictionary, slot: string) {
  const bound = referencedContours(layer);
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  const options = readLayer(layer).shapes.flatMap((item, shape) => {
    if (item.kind !== 'path' || !item.closed || !item.nodes.length || !array(layer[slot]).includes(item.data)) return [];
    let path: string;
    try { path = outlinePath(item); } catch { return []; }
    for (const {x, y} of item.nodes) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
    }
    const signature = item.nodes.map(node => node.type[0]).join('');
    return [{ shape, path, signature, locked: !!item.data.locked, bound: bound.has(item.data) }];
  });
  const blocked = layer.locked ? 'locked' : !options.length ? 'empty' :
    options.every(o => o.bound) ? 'hints' : options.every(o => o.locked || o.bound) ? 'locked' : undefined;
  const viewBox = options.length ? [left, -top, Math.max(1, right-left), Math.max(1, top-bottom)].join(' ') : '0 0 1 1';
  return {options, blocked, viewBox} as const;
}

/** Pure projection shared between the inspector and the writer. Shape indices
 * are local to a layer. Equal indices alone are never evidence of a match. */
export function planComponentExtraction(font: Dictionary, selection: Selection, shape: number): ExtractionLayer[] {
  const glyph = glyphAt(font, selection.glyph);
  const layers = records(glyph?.layers);
  const ids = layers.map(l => String(l.layerId ?? ''));
  if (layers.length !== array(glyph?.layers).length || ids.includes('') || new Set(ids).size !== layers.length)
    throw Error('Missing or duplicate layer ID');
  const candidates = layers.map(layer => contours(layer, modern(font) ? 'shapes' : 'paths'));
  const origin = candidates[selection.layer];
  const source = origin?.options.find(o => o.shape === shape);
  if (!source || source.locked || source.bound || origin.blocked) {
    if (source?.bound || origin?.blocked === 'hints') throw Error('Contour has indexed hints');
    throw Error('Select an unlocked closed contour');
  }
  const unique = origin.options.filter(o => o.signature === source.signature).length === 1;
  return candidates.map(({options, blocked, viewBox}, i) => {
    const matches = options.filter(o => o.signature === source.signature);
    const only = origin.options.length === 1 && options.length === 1;
    const candidate = i === selection.layer ? source : only ? options[0] :
      unique && matches.length === 1 ? matches[0] : undefined;
    return {
      id: ids[i],
      viewBox,
      blocked,
      match: blocked || candidate?.locked || candidate?.bound ? undefined : candidate?.shape,
      options: blocked ? [] : options.filter(o => !o.locked && !o.bound).map(o => ({
        shape: o.shape, path: o.path, count: o.signature.length, compatible: o.signature === source.signature,
      })),
    };
  });
}

// Keep location, metrics and layer-specific drawing attributes. Guides,
// annotations, anchors, backgrounds and glyph-level hints stay with the owner.
function componentLayerData(layer: Dictionary) {
  const data: Dictionary = {};
  for (const key of ['layerId', 'associatedMasterId', 'attr', 'name', 'active', 'width', 'vertWidth', 'vertOrigin',
    'partSelection', 'color', 'visible'])
    if (layer[key] !== undefined) data[key] = layer[key];
  return data;
}

export function extractContours(font: Dictionary, selection: Selection, shape: number, choices: ExtractionChoices, link: Dictionary) {
  const plan = planComponentExtraction(font, selection, shape);
  const glyph = glyphAt(font, selection.glyph)!;
  const masters = records(font.fontMaster);
  if (Object.keys(choices).some(id => !plan.some(row => row.id === id))) throw Error('Unknown component layer');
  const current = modern(font);
  const slot = current ? 'shapes' : 'paths';
  const parts: Dictionary[] = [];
  const updated = records(glyph.layers).map((layer, i) => {
    const row = plan[i];
    const chosen = Object.prototype.hasOwnProperty.call(choices, row.id) ? choices[row.id] : row.match;
    if (selection.layer === i && chosen !== shape) throw Error('Cannot change the selected contour');
    if (chosen === null) {
      // A skipped backup must not create an empty interpolation override.
      if (masters.some(m => m.id === layer.layerId)) parts.push(componentLayerData(layer));
      return layer;
    }
    if (chosen === undefined || !row.options.some(o => o.shape === chosen))
      throw Error('Incompatible component contours: choose a contour or skip layer ' + row.id);
    const path = readLayer(layer).shapes[chosen].data;
    const items = array(layer[slot]).slice();
    const index = items.indexOf(path);
    parts.push({ ...componentLayerData(layer), [slot]: [path] });
    if (current) {
      items[index] = { ...link };
      return remapLayerHints(layer, { ...layer, shapes: items });
    }
    items.splice(index, 1);
    return remapLayerHints(layer, { ...layer, paths: items, components: [...array(layer.components), { ...link }] });
  });
  for (const m of masters) {
    if (!parts.some(l => l.layerId === m.id)) parts.push({ layerId: m.id, width: 0 });
  }
  return { updated, parts };
}
