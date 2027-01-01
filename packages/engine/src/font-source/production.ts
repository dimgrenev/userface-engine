import { object, type Dictionary } from './plist.js';
import { indexFont } from './document.js';
import { designAxes } from './designspace.js';

export const PRODUCTION_KEY = 'com.userface.production';
export type ColorLayers = { glyph: string; layers: { glyph: string; index: number }[] };
export type SvgGlyph = { glyph: string; document: string };
export type GlyphInstructions = { glyph: string; master: string; signature: string; assembly: string };
export type AxisCondition = { axis: string; min?: number; max?: number };
export type SubstitutionRule = {
  name: string;
  // OR between sets, AND within each set. Axis tags survive display name changes.
  conditions: AxisCondition[][];
  substitutions: { from: string; to: string }[];
};
export type FontProduction = {
  palettes: string[][];
  colors: ColorLayers[];
  /** A shared COLR v1 graph and sparse overrides keyed by source master, never by display name. */
  paints: {
    glyph: string;
    paint: Dictionary;
    clip?: number[];
    variants?: { master: string; paint: Dictionary; clip?: number[] }[];
  }[];
  svg: SvgGlyph[];
  rules: SubstitutionRule[];
  processing: 'first' | 'last';
  programs: GlyphInstructions[];
  cvt: number[];
  prep: string;
  fpgm: string;
};

export type ProductionEdit = { kind: 'production'; patch: Partial<FontProduction> };

export function fontProduction(font: Dictionary): FontProduction {
  const value = object(font.userData) ? font.userData[PRODUCTION_KEY] : undefined;
  const data = object(value) ? value : {};
  const items = <T>(key: string) => (Array.isArray(data[key]) ? data[key] as T[] : []);
  return {
    palettes: items<string[]>('palettes'),
    colors: items<ColorLayers>('colors'),
    paints: items<FontProduction['paints'][number]>('paints'),
    svg: items<SvgGlyph>('svg'),
    rules: items<SubstitutionRule>('rules'),
    processing: data.processing === 'last' ? 'last' : 'first',
    programs: items<GlyphInstructions>('programs'),
    cvt: items<number>('cvt'),
    prep: String(data.prep ?? ''),
    fpgm: String(data.fpgm ?? ''),
  };
}

export function productionErrors(font: Dictionary, p = fontProduction(font)): string[] {
  const names = indexFont(font);
  const errors = new Set<string>();
  const masters = new Set((Array.isArray(font.fontMaster) ? font.fontMaster.filter(object) : []).map(m => m.id));
  for (const program of p.programs) {
    if (!masters.has(program.master) || typeof program.assembly !== 'string' || !program.assembly.trim()
        || typeof program.signature !== 'string' || !/^[a-f0-9]{64}$/.test(program.signature))
      errors.add('Invalid TrueType program · '+program.glyph);
  }
  const axes = new Set(designAxes(font).map(a => a.tag));
  const color = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
  const valid = (value: number) => Number.isInteger(value) && value >= -32768 && value <= 32767;
  if (p.cvt.length > 65535 || !p.cvt.every(valid)) errors.add('Invalid control values');
  const columns = p.palettes[0]?.length ?? 0;
  if (p.palettes.length * columns > 65535 || p.palettes.some(row =>
    !Array.isArray(row) || !columns || row.length !== columns || row.some(c => !color.test(c))))
    errors.add('Palettes need the same number of #RRGGBB or #RRGGBBAA colors');
  for (const list of [p.colors, p.svg, p.programs]) {
    const seen = new Set<string>();
    for (const entry of list) {
      const key = JSON.stringify([entry.glyph, 'master' in entry ? entry.master : '']);
      if (seen.has(key) || !names.has(entry.glyph)) errors.add('Missing or duplicate glyph · ' + entry.glyph);
      seen.add(key);
    }
  }
  for (const base of p.colors) {
    if (!base.layers.length || !columns || base.layers.some(l => !names.has(l.glyph)
      || !Number.isInteger(l.index) || (l.index !== 65535 && (l.index < 0 || l.index >= columns))))
      errors.add('Invalid color layer · ' + base.glyph);
  }
  const paintNames = new Set(p.colors.map(c => c.glyph));
  const checkPaint = (value: unknown, depth: number): boolean => {
    if (depth > 64) return false;
    if (Array.isArray(value)) return value.every(v => checkPaint(v, depth+1));
    if (!object(value)) return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
    if (value.Glyph != null && !names.has(String(value.Glyph))) return false;
    const i = value.PaletteIndex;
    if (i != null && (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || (i !== 65535 && i >= columns))) return false;
    return Object.values(value).every(v => checkPaint(v, depth+1));
  };
  // A variable COLR graph can change scalar paint values but not the layer
  // topology, glyph references, extend modes or palette indices.
  const compatible = (a: unknown, b: unknown, key = ''): boolean => {
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v,i) => compatible(v,b[i]));
    if (object(a)) return object(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.entries(a).every(([k,v]) => Object.hasOwn(b,k) && compatible(v,b[k],k));
    if (typeof a === 'number' && !['Format','Glyph','PaletteIndex','Extend','CompositeMode'].includes(key))
      return typeof b === 'number';
    return a === b;
  };
  for (const entry of p.paints) {
    if (!columns || !names.has(entry.glyph) || paintNames.has(entry.glyph) || !object(entry.paint) ||
        !Number.isInteger(entry.paint.Format) || !checkPaint(entry.paint,0) ||
        (entry.clip && (entry.clip.length !== 4 || !entry.clip.every(valid))))
      errors.add('Invalid COLR paint · '+entry.glyph);
    else if (entry.variants != null) {
      const seen = new Set<string>();
      if (!Array.isArray(entry.variants)) errors.add('Invalid COLR variants · '+entry.glyph);
      else for (const v of entry.variants) {
        if (!v || !masters.has(v.master) || seen.has(v.master) || !checkPaint(v.paint,0) ||
            !compatible(entry.paint,v.paint) ||
            (v.clip && (!Array.isArray(v.clip) || v.clip.length !== 4 || !v.clip.every(valid)))) {
          errors.add('Incompatible COLR masters · '+entry.glyph);
          break;
        }
        seen.add(v.master);
      }
    }
    paintNames.add(entry.glyph);
  }
  for (const entry of p.svg) {
    if (!/^\s*<svg[\s>]/i.test(entry.document) || entry.document.length > 1_048_576)
      errors.add('Expected an SVG document · ' + entry.glyph);
  }
  for (const rule of p.rules) {
    if (!rule.conditions.length || rule.conditions.some(set => !set.length || set.some(c =>
      !axes.has(c.axis) || (c.min == null && c.max == null) ||
      (c.min != null && !Number.isFinite(c.min)) || (c.max != null && !Number.isFinite(c.max)) ||
      (c.max != null && c.min != null && c.min > c.max))) ||
      !rule.substitutions.length || rule.substitutions.some(s => s.from === s.to || !names.has(s.from) || !names.has(s.to)))
      errors.add('Invalid designspace rule · ' + rule.name);
  }
  return [...errors];
}

export function editProduction(font: Dictionary, patch: Partial<FontProduction>): Dictionary {
  const user = object(font.userData) ? font.userData : {};
  const previous = user[PRODUCTION_KEY];
  const next = { ...fontProduction(font), ...patch };
  const errors = productionErrors(font, next);
  if (errors.length) throw Error(errors.join('\n'));
  return { ...font, userData: { ...user, [PRODUCTION_KEY]: { ...(object(previous) ? previous : {}), ...patch } } };
}
