import { decodeUserfaceDocument, userfaceHeader, validFontTree, type UserfaceDocument } from '../userface-contract/document.js';
import { array, object, records, readGlyphsPlist, type DataValue, type Dictionary } from './plist.js';

/** Kept as the dedicated legacy suffix for callers that filter paths without reading contents. */
export const FONT_SOURCE_SUFFIX = '.userface-font.json';
export const isJsonFile = (name: string) => /\.json$/i.test(name);
export const fontSourceStem = (path: string) => path.replace(/\.(?:glyphspackage|glyphs|ufoz?|designspace(?:\.zip)?|otf|ttf|woff2?|userface-font\.json|json)$/i, '');
export const fontDocumentPath = (path: string) => isJsonFile(path) ? path : fontSourceStem(path) + '.json';
export const isGlyphsPackage = (path: string) => /\.glyphspackage$/i.test(path);
export const isFontSourcePath = (path: string) => isGlyphsPackage(path) || /\.(?:glyphs|userface-font\.json)$/i.test(path);
export const isGlyphsPackageFile = (name: string) =>
  /^(?:fontinfo\.plist|order\.plist|UIState\.plist|kerning\.plist|note\.md|glyphs\/[^/\\]+\.glyph|features\/[^/\\]+\.fea)$/.test(name);
export type FontDocument = Extract<UserfaceDocument, { kind: 'font' }>;
export type Point = { x: number; y: number };
export type Node = Point & { type: string };
export type Matrix = [number, number, number, number, number, number];
export type Shape = { kind: 'path'; nodes: Node[]; closed: boolean; data: Dictionary }
  | { kind: 'component'; ref: string; matrix: Matrix; data: Dictionary }
  | { kind: 'other'; data: Dictionary };
export type Layer = { data: Dictionary; shapes: Shape[]; anchors: (Point & { name: string })[] };
export type Selection = { glyph: number; layer: number };
export function newFont(familyName: string): FontDocument {
  return { ...userfaceHeader('font'), font: {
    '.formatVersion': 3, familyName, unitsPerEm: 1000, versionMajor: 1, versionMinor: 0,
    metrics: ['ascender', 'cap height', 'x-height', 'baseline', 'descender'].map(type => ({ type })),
    fontMaster: [{ id: 'regular', name: 'Regular', metricValues: [800, 700, 500, 0, -200].map(pos => ({ pos })) }], glyphs: [],
  } };
}

export function fontFromTree(font: Dictionary): FontDocument {
  if (!validFontTree(font)) throw Error('Invalid font source tree');
  return { ...userfaceHeader('font'), font };
}

/** Store the complete tree once. Layer views are projections, never a second persisted outline. */
export function openFont(source: string, fileName: string): FontDocument {
  // The filename is a discovery hint. Detect the dictionary grammar from
  // its first key so a renamed file never goes to the wrong decoder.
  const text = source.replace(/^\uFEFF/, '');
  const json = /^\s*\{\s*"(?:[^"\\]|\\.)*"\s*:/.test(text);
  if (!json) return fontFromTree(readGlyphsPlist(text));
  const document = decodeUserfaceDocument(text);
  if (document?.kind !== 'font') throw Error('Unsupported Userface font document: ' + fileName);
  return document;
}

export function unicodeValues(font: Dictionary, glyph: Dictionary): number[] {
  const raw = glyph.unicode;
  if (raw == null) return [];
  const radix = modern(font) ? 10 : 16;
  const valid = radix === 10 ? /^[0-9]+$/ : /^[0-9a-f]+$/i;
  return (Array.isArray(raw) ? raw : String(raw).split(',')).map(value => {
    const text = String(value).trim();
    return valid.test(text) ? parseInt(text, radix) : NaN;
  }).filter(n => n >= 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff));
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
// Designspace/UFO round trips can regenerate layer IDs independently per
// glyph. Match a unique location within the same master, never by list order.
function layerLocation(layer: Dictionary) {
  const attr = object(layer.attr) ? layer.attr : {};
  if (Array.isArray(attr.coordinates)) return 'at:' + JSON.stringify(attr.coordinates);
  if (Array.isArray(attr.axisRules)) return 'range:' + JSON.stringify(attr.axisRules.map(rule =>
    object(rule) ? [rule.min, rule.max] : rule));
  if (typeof layer.name === 'string' && /(?:\{[^}]+\}|\][^\[]+\]|\[[^\]]+\])$/.test(layer.name)) return layer.name;
}

export function componentLayer(glyph: Dictionary, from: Dictionary) {
  const layers = records(glyph.layers);
  const master = from.associatedMasterId ?? from.layerId;
  const exact = layers.find(layer => layer.layerId === from.layerId);
  if (exact) return exact;
  const location = from.associatedMasterId && layerLocation(from);
  if (location) {
    const matches = layers.filter(l => l.associatedMasterId === master && layerLocation(l) === location);
    if (matches.length === 1) return matches[0];
  }
  return layers.find(layer => layer.layerId === master);
}
