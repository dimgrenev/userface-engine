import { array, object, records, readGlyphsPlist, type DataValue, type Dictionary } from './plist.js';

export const FONT_SOURCE_SUFFIX = '.userface-font.json';
export const isGlyphsPackage = (path: string) => /\.glyphspackage$/i.test(path);
export const isFontSourcePath = (path: string) => isGlyphsPackage(path) || /\.(?:glyphs|userface-font\.json)$/i.test(path);
export const isGlyphsPackageFile = (name: string) =>
  /^(?:fontinfo\.plist|order\.plist|UIState\.plist|kerning\.plist|note\.md|glyphs\/[^/\\]+\.glyph|features\/[^/\\]+\.fea)$/.test(name);
export type FontDocument = { schema: 'userface/font'; 'schema-version': 1; font: Dictionary };
export type Point = { x: number; y: number };
export type Node = Point & { type: string };
export type Matrix = [number, number, number, number, number, number];
export type Shape = { kind: 'path'; nodes: Node[]; closed: boolean; data: Dictionary }
  | { kind: 'component'; ref: string; matrix: Matrix; data: Dictionary }
  | { kind: 'other'; data: Dictionary };
export type Layer = { data: Dictionary; shapes: Shape[]; anchors: (Point & { name: string })[] };
export type Selection = { glyph: number; layer: number };
export function newFont(familyName: string): FontDocument {
  return { schema: 'userface/font', 'schema-version': 1, font: {
    '.formatVersion': 3, familyName, unitsPerEm: 1000, versionMajor: 1, versionMinor: 0,
    metrics: ['ascender', 'cap height', 'x-height', 'baseline', 'descender'].map(type => ({ type })),
    fontMaster: [{ id: 'regular', name: 'Regular', metricValues: [800, 700, 500, 0, -200].map(pos => ({ pos })) }], glyphs: [],
  } };
}

function checkList(value: DataValue, name: string) {
  if (!Array.isArray(value) || !value.every(object)) throw Error('Invalid font field: ' + name);
}

/** Store the complete tree once. Layer views are projections, never a second persisted outline. */
export function openFont(source: string, fileName: string): FontDocument {
  // The filename is a discovery hint. Detect the dictionary grammar from
  // its first key so a renamed file never goes to the wrong decoder.
  const text = source.replace(/^\uFEFF/, '');
  const json = /^\s*\{\s*"(?:[^"\\]|\\.)*"\s*:/.test(text);
  const value: unknown = json ? JSON.parse(text)
    : { schema: 'userface/font', 'schema-version': 1, font: readGlyphsPlist(text) };
  if (!object(value) || value.schema !== 'userface/font' || value['schema-version'] !== 1 || !object(value.font)) {
    throw Error('Unsupported Userface font document: ' + fileName);
  }
  const font = value.font;
  if (![1, 2, 3, 4].includes(Number(font['.formatVersion'] ?? 1))) throw Error('Unsupported Glyphs version');
  checkList(font.fontMaster, 'fontMaster');
  checkList(font.glyphs, 'glyphs');
  for (const glyph of records(font.glyphs)) {
    if (glyph.glyphname == null) throw Error('Missing glyph name');
    if (glyph.layers != null) checkList(glyph.layers, 'layers');
    for (const layer of records(glyph.layers)) {
      for (const field of ['anchors', 'paths', 'components', 'shapes']) {
        if (layer[field] != null) checkList(layer[field], field);
      }
    }
  }
  return value as FontDocument;
}

export function unicodeValues(font: Dictionary, glyph: Dictionary): number[] {
  const raw = glyph.unicode;
  if (raw == null) return [];
  const radix = modern(font) ? 10 : 16;
  return (Array.isArray(raw) ? raw : String(raw).split(',')).map(v => parseInt(String(v).trim(), radix))
    .filter(n => Number.isInteger(n) && n >= 0 && n <= 0x10ffff);
}
export const modern = (font: Dictionary) => Number(font['.formatVersion'] || 1) >= 3;
export const glyphAt = (font: Dictionary, index: number) => array(font.glyphs)[index] as Dictionary | undefined;
export const layerAt = (glyph: Dictionary | undefined, index: number) => array(glyph?.layers)[index] as Dictionary | undefined;
function tuple(value: DataValue, defaults: number[]): number[] {
  const parts = typeof value === 'string' ? value.replace(/[{}()]/g, '').split(',') : array(value);
  return defaults.map((d, i) => parts[i] == null ? d : Number(parts[i]));
}
const kinds: Record<string, string> = { MOVE: 'm', LINE: 'l', CURVE: 'c', QCURVE: 'q', OFFCURVE: 'o' };
export function layerGuides(layer:Dictionary){
  return records(layer.guides??layer.guideLines).map(guide=>{
    const [x,y]=tuple(guide.pos??guide.position,[0,0]);
    return {x,y,angle:Number(guide.angle??0),name:String(guide.name??''),locked:!!guide.locked};
  });
}
function node(value: DataValue): Node {
  if (Array.isArray(value)) return { x: Number(value[0]), y: Number(value[1]), type: String(value[2]) };
  const [x, y, kind, smooth] = String(value).trim().split(/\s+/, 4);
  return { x: Number(x), y: Number(y), type: (kinds[kind] ?? '?') + (smooth === 'SMOOTH' ? 's' : '') };
}
function transform(d: Dictionary): Matrix {
  if (d.transform != null) return tuple(d.transform, [1, 0, 0, 1, 0, 0]) as Matrix;
  const [x, y] = tuple(d.pos, [0, 0]), [sx, sy] = tuple(d.scale, [1, 1]);
  const radians = Math.PI / 180;
  const [tx, ty] = tuple(d.slant, [0, 0]).map(n => Math.tan(n * radians));
  const angle = Number(d.angle || 0) * radians, c = Math.cos(angle), s = Math.sin(angle);
  return [sx * (c - s * ty), sx * (s + c * ty), sy * (c * tx - s), sy * (s * tx + c), x, y];
}
export function readLayer(data: Dictionary): Layer {
  const shapes = [...records(data.shapes), ...records(data.paths), ...records(data.components)];
  return { data, shapes: shapes.map((shape): Shape => {
    if (Array.isArray(shape.nodes)) return { kind: 'path', data: shape,
      closed: Boolean(Number(shape.closed ?? 1)), nodes: shape.nodes.map(node) };
    const ref = shape.ref ?? shape.name;
    return ref != null ? { kind: 'component', data: shape, ref: String(ref), matrix: transform(shape) } : { kind: 'other', data: shape };
  }), anchors: records(data.anchors).map(anchor => {
    const [x, y] = tuple(anchor.pos ?? anchor.position, [0, 0]);
    return { name: String(anchor.name ?? ''), x, y };
  }) };
}
export function indexFont(font: Dictionary) {
  const index = new Map<string, number>();
  records(font.glyphs).forEach((glyph, i) => index.set(String(glyph.glyphname), i));
  return index;
}
export function componentLayer(glyph: Dictionary, from: Dictionary) {
  const layers = records(glyph.layers);
  const master = from.associatedMasterId ?? from.layerId;
  return layers.find(layer => layer.layerId === from.layerId) ?? layers.find(layer => layer.layerId === master);
}
