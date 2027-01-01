import { isJsonRecord, parseJsonRecord } from './json.js';
import type { Dictionary } from '../font-source/plist.js';

export const USERFACE_SCHEMA = 'userface' as const;
export const USERFACE_SCHEMA_VERSION = 1 as const;
export const LEGACY_COMPONENT_SCHEMA = 'face' as const;
export const LEGACY_FONT_SCHEMA = 'userface/font' as const;
export type UserfaceDocumentKind = 'component' | 'font';

export function userfaceHeader<K extends UserfaceDocumentKind>(kind: K) {
  return { schema: USERFACE_SCHEMA, 'schema-version': USERFACE_SCHEMA_VERSION, kind } as const;
}

export type UserfaceDocument =
  | (ReturnType<typeof userfaceHeader<'component'>> & Record<string, unknown>)
  | (ReturnType<typeof userfaceHeader<'font'>> & { font: Dictionary });

/** Strict routing for persisted documents. Unversioned props/state heuristics are only
 * appropriate inside a component reader, never for indexing arbitrary JSON files. */
export function hasUserfaceComponentHeader(value: unknown): boolean {
  return isJsonRecord(value) && (value.schema === USERFACE_SCHEMA || value.schema === LEGACY_COMPONENT_SCHEMA)
    && value['schema-version'] === USERFACE_SCHEMA_VERSION
    && (value.kind === undefined || value.kind === 'component') && !Object.hasOwn(value, 'font');
}

function records(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isJsonRecord);
}

export function validFontTree(font: unknown): font is Dictionary {
  if (!isJsonRecord(font) || !records(font.fontMaster) || !records(font.glyphs)) return false;
  const version = font['.formatVersion'] ?? 1;
  if ((typeof version !== 'string' && typeof version !== 'number') || ![1, 2, 3, 4].includes(Number(version))) return false;
  return font.glyphs.every(glyph => (typeof glyph.glyphname === 'string' || typeof glyph.glyphname === 'number') && (glyph.layers == null
    || (records(glyph.layers) && glyph.layers.every(layer =>
      ['anchors', 'paths', 'components', 'shapes'].every(key => layer[key] == null || records(layer[key]))))));
}

/** Normalize only the envelope. Keep extensions and the original payload, including unknown Glyphs fields. */
export function normalizeUserfaceDocument(value: unknown): UserfaceDocument | null {
  if (!isJsonRecord(value) || value['schema-version'] !== USERFACE_SCHEMA_VERSION) return null;
  if ((value.schema === USERFACE_SCHEMA && value.kind === 'font')
    || (value.schema === LEGACY_FONT_SCHEMA && (value.kind === undefined || value.kind === 'font'))) {
    if (Object.hasOwn(value, 'root') || !validFontTree(value.font)) return null;
    return { ...value, ...userfaceHeader('font'), font: value.font };
  }
  if (!hasUserfaceComponentHeader(value)) return null;
  if (!(isJsonRecord(value.root) && typeof value.root.type === 'string' && value.root.type.trim())
    && !(typeof value.name === 'string' && value.name.trim()
      && ['props', 'states', 'controls', 'preview', 'currentState', 'behavior', 'aria', 'usage', 'composition', 'keyboard', 'platform'].some(key => isJsonRecord(value[key]) || Array.isArray(value[key])))) return null;
  return { ...value, ...userfaceHeader('component') };
}

export function decodeUserfaceDocument(source: string): UserfaceDocument | null {
  return normalizeUserfaceDocument(parseJsonRecord(source));
}

export function isUserfaceFontJson(source: string | null | undefined): boolean {
  return typeof source === 'string' && decodeUserfaceDocument(source)?.kind === 'font';
}
