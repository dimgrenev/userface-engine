import { array, object, records, type Dictionary } from './plist.js';
import { indexFont, glyphAt, layerAt, modern, readLayer, type Selection } from './document.js';
import { drawLayer } from './outline.js';
import { addLocalAxis, smartLayer } from './smart.js';
import { bonesOf, bindBones, measureStrokes, weightLayer } from './bones.js';
import { inkOf, clearInk, setNib, expandInk, type Ink, type Nib } from './ink.js';
import { referencedContours, remapLayerHints } from './hintBindings.js';
import { backupLayer } from './splineEdit.js';
import { cubicPathChange } from './splines.js';

export type Specimen = {
  name: string;
  text: string;
  values: Record<string, number>;
  features: Record<string, boolean>;
  size: number;
  leading: number;
  tracking: number;
  align: 'left' | 'center' | 'right';
  inverse: boolean;
  language: string;
  script: string;
  direction: 'ltr' | 'rtl' | 'auto';
};
export type StudioChange =
  | { op: 'specimen'; value: Specimen | null; index?: number }
  | { op: 'axis'; name: string; min: number; max: number }
  | { op: 'piece'; shape: number; name: string; value: number | null }
  | { op: 'bones'; remove?: boolean }
  | { op: 'joint'; index: number; dx: number; dy: number; delta: number; remove?: boolean }
  | { op: 'weight'; delta: number }
  | { op: 'ink'; shape: number; ink: Ink | null }
  | { op: 'nib'; shape: number; index: number; nib: Nib | null }
  | { op: 'expand' | 'cubic'; shape: number }
  | { op: 'active'; master: boolean; value: boolean }
  | { op: 'context'; context: string; value: number | null };
export type StudioEdit = { kind: 'studio' } & StudioChange;
const specimenKey = 'com.userface.specimens';
const dict = (o: unknown): Dictionary => (object(o) ? o : {});
export function specimensOf(font: Dictionary): Specimen[] {
  return records(dict(font.userData)[specimenKey]).flatMap((d) => {
    if (
      typeof d.name !== 'string' ||
      typeof d.text !== 'string' ||
      ![d.size, d.leading, d.tracking].every(Number.isFinite) ||
      !['auto', 'rtl', 'ltr'].includes(String(d.direction)) ||
      !['left', 'right', 'center'].includes(String(d.align))
    )
      return [];
    return [
      {
        ...(d as Specimen),
        inverse: !!Number(d.inverse),
        values: Object.fromEntries(
          Object.entries(dict(d.values))
            .filter(([, v]) => Number.isFinite(v))
            .map(([k, v]) => [k, Number(v)]),
        ),
        features: Object.fromEntries(Object.entries(dict(d.features)).map(([k, v]) => [k, !!Number(v)])),
      },
    ];
  });
}
export function contextPairs(font: Dictionary, master: string) {
  return Object.entries(dict(font.kerningContext)).flatMap(([context, values]) =>
    object(values) && Number.isFinite(values[master]) ? [{ context, value: Number(values[master]) }] : [],
  );
}
export function editStudio(font: Dictionary, selection: Selection, c: StudioEdit): Dictionary {
  if (c.op === 'specimen') {
    const stored = records(dict(font.userData)[specimenKey]).slice();
    if (stored.length !== specimensOf(font).length) throw Error('Malformed specimen');
    if (c.index != null && !stored[c.index]) throw Error('Missing specimen');
    if (c.value && (!c.value.name.trim() || c.value.text.length > 65536)) throw Error('Check specimen name and length');
    stored.splice(c.index ?? stored.length, c.index == null ? 0 : 1, ...(c.value ? [c.value] : []));
    return { ...font, userData: { ...dict(font.userData), [specimenKey]: stored } };
  }
  if (!modern(font)) throw Error('Convert to Glyphs 3 or newer to edit this property');
  const g = glyphAt(font, selection.glyph),
    l = layerAt(g, selection.layer);
  if (!l || !g) throw Error('Select a glyph and a layer');
  if (l.locked && c.op !== 'context' && !(c.op === 'active' && c.master)) throw Error('Unlock the layer first');
  const master = String(l.associatedMasterId ?? l.layerId);
  const glyph = (value: Dictionary) => ({ ...font, glyphs: array(font.glyphs).map((t) => (t === g ? value : t)) });
  const layer = (value: Dictionary) => glyph({ ...g, layers: array(g.layers).map((t) => (t === l ? value : t)) });
  switch (c.op) {
    case 'context': {
      const pairs = { ...dict(font.kerningContext) },
        p = { ...dict(pairs[c.context]) };
      if (c.value == null) delete p[master];
      else {
        const names = indexFont(font),
          words = c.context.split(/\s+/);
        if (
          words.length < 2 ||
          words.filter((w) => w.endsWith("'")).length !== 1 ||
          !words.every((w) => /^[\w.]+\'?$/.test(w) && names.has(w.replace("'", ''))) ||
          !Number.isFinite(c.value)
        )
          throw Error("Mark one glyph, e.g. A V' A");
        p[master] = c.value;
      }
      if (Object.keys(p).length) pairs[c.context] = p;
      else delete pairs[c.context];
      return { ...font, kerningContext: pairs };
    }
    case 'active':
      if (c.master) {
        const fontMaster = records(font.fontMaster).map((m) =>
          m.id === master ? { ...m, active: Number(c.value) } : m,
        );
        if (!fontMaster.some((m) => Number(m.active ?? 1))) throw Error('Keep at least one active master');
        return { ...font, fontMaster };
      }
      return layer({ ...l, active: Number(c.value) });
    case 'axis':
      return glyph(addLocalAxis(font, g, c.name.trim(), c.min, c.max));
    case 'bones': {
      if (c.remove) return layer(bindBones(l, []));
      if (readLayer(l).shapes.some((p) => p.kind !== 'path' || !p.closed || p.data.ufInk))
        throw Error('Use closed outlines. Expand components and strokes first.');
      const { drawing, issues } = drawLayer(font, l, indexFont(font));
      if (issues.length) throw Error(issues[0]);
      const bones = measureStrokes(drawing, Number(font.unitsPerEm ?? 1000));
      if (!bones.length) throw Error('No matching edges');
      return layer(bindBones(l, bones));
    }
    case 'joint': {
      const b = bonesOf(l);
      if (!b || b.stale || !b.bones[c.index]) throw Error('Regenerate bones');
      if (![c.dx, c.dy, c.delta].every(Number.isFinite) || c.delta + b.bones[c.index].width < 1)
        throw Error('Invalid bone dimensions');
      return layer(
        bindBones(
          l,
          b.bones.flatMap((p, i) =>
            i !== c.index ? [p] : c.remove ? [] : [{ ...p, dx: c.dx, dy: c.dy, delta: c.delta }],
          ),
        ),
      );
    }
    case 'weight':
      return layer(weightLayer(l, c.delta));
  }
  const path = readLayer(l).shapes[c.shape];
  if (!path || !array(l.shapes).includes(path.data)) throw Error('Select a shape');
  const replaced = (...items: Dictionary[]) => ({
    ...l,
    shapes: records(l.shapes).flatMap((p) => (p === path.data ? items : [p])),
  });
  if (c.op === 'piece') {
    if (path.kind !== 'component') throw Error('Select a component');
    if (path.data.locked) throw Error('Unlock the component first');
    const target = glyphAt(font, indexFont(font).get(path.ref) ?? -1);
    if (!target) throw Error('Missing component');
    const key = path.data.smartComponentValues ? 'smartComponentValues' : 'piece',
      piece = { ...dict(path.data[key]) };
    if (c.value == null) delete piece[c.name];
    else piece[c.name] = c.value;
    const updated = { ...path.data, [key]: piece };
    smartLayer(target, l, updated);
    return layer(replaced(updated));
  }
  if (path.kind !== 'path') throw Error('Select a contour');
  if (path.data.locked || path.nodes.some((n) => n.type.includes('X')))
    throw Error('Unlock the contour before changing it');
  if ((c.op === 'expand' || (c.op === 'ink' && c.ink)) && referencedContours(l).has(path.data))
    throw Error('Contour has indexed hints');
  if (c.op === 'cubic') {
    if (!path.nodes.some((n) => /^[hru]/.test(n.type))) throw Error('Select a spline');
    const change = cubicPathChange(path);
    const converted = remapLayerHints(l, replaced(change.after), [change]);
    const layers = records(g.layers);
    const original = backupLayer(l, layers, 'Original spline');
    return glyph({
      ...g,
      layers: [...layers.map((item) => (item === l ? converted : item)), original],
    });
  }
  if (path.nodes.some((n) => /^u/.test(n.type))) throw Error('Convert quartics before editing strokes');
  if (c.op === 'ink') {
    if (!c.ink) return layer(replaced(clearInk(path.data)));
    const data = { ...path.data, ufInk: c.ink };
    inkOf(data);
    expandInk({ ...path, data }, c.ink);
    return layer(replaced(data));
  }
  const ink = inkOf(path.data);
  if (!ink) throw Error('Select a stroke');
  if (c.op === 'nib') return layer(replaced(setNib(path.data, c.index, c.nib)));
  return layer(remapLayerHints(l, replaced(...expandInk(path, ink))));
}
