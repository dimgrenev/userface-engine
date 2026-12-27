import { array, object, records, readGlyphsPlist, type DataValue, type Dictionary } from './plist.js';
import { openFont, type FontDocument } from './document.js';

function quote(value: string) {
  return '"' + value.replace(/[\x00-\x1f"\\]/g, c =>
    c === '"' || c === '\\' ? '\\' + c : '\\U' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '"';
}

/** Rebuild the OpenStep document from the same tree that edits update. */
export function writeGlyphs(doc: FontDocument) {
  function encode(v: DataValue, depth: number): string {
    if (depth > 128 || v === null) throw Error('Value cannot be represented in Glyphs');
    if (typeof v === 'string') return quote(v);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? '1' : '0';
    if (Array.isArray(v)) return '(' + v.map(item => encode(item, depth + 1)).join(',\n') + ')';
    if (!object(v)) throw Error('Invalid value');
    const keys = Object.keys(v);
    if (keys.length === 1 && typeof v.$data === 'string' && /^(?:[\da-f]{2})*$/i.test(v.$data)) return '<' + v.$data + '>';
    if (keys.length === 1 && typeof v.$number === 'string' && /^[+-]?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v.$number)) return v.$number;
    return '{\n' + keys.map(key => (/^[.a-z_][\w.]*$/i.test(key) ? key : quote(key)) +
      ' = ' + encode(v[key], depth + 1) + ';\n').join('') + '}';
  }
  return encode(doc.font, 0) + '\n';
}

/** Bundle entries arrive as relative names and text. Never follow references
 * or open paths provided by an imported font. */
export function openGlyphsPackage(entries: Record<string, string>) {
  if (!Object.hasOwn(entries, 'fontinfo.plist')) throw Error('Missing fontinfo.plist');
  const font = readGlyphsPlist(entries['fontinfo.plist']);
  const glyphs = new Map<string, Dictionary>();
  for (const [file, text] of Object.entries(entries)) {
    if (!/^glyphs\/[^/]+\.glyph$/i.test(file)) continue;
    const glyph = readGlyphsPlist(text), name = String(glyph.glyphname ?? '');
    if (!name || glyphs.has(name)) throw Error('Invalid or duplicate glyph in ' + file);
    glyphs.set(name, glyph);
  }
  const order = entries['order.plist'] ? array(readGlyphsPlist('{ list = ' + entries['order.plist'] + '\n; }').list) : [];
  const names = new Set([...order.map(String), ...glyphs.keys()]);
  font.glyphs = Array.from(names).flatMap(name => glyphs.has(name) ? [glyphs.get(name)!] : []);
  if (entries['kerning.plist']) {
    const k = readGlyphsPlist(entries['kerning.plist']);
    for (const key of Object.keys(k)) font[key] = k[key];
  }
  if (entries['UIState.plist']) {
    const ui = readGlyphsPlist(entries['UIState.plist']);
    if (ui.displayStrings != null) font.DisplayStrings = ui.displayStrings;
  }
  if (entries['note.md'] != null) font.note = entries['note.md'];
  const pending = new Set(Object.keys(entries).filter(k => /^features\/[^/]+\.fea$/i.test(k)));
  for (const [key, prefix] of [['featurePrefixes', '_'], ['classes', '@'], ['features', '']]) {
    const count = new Map<string, number>();
    for (const feature of records(font[key])) {
      const stem = prefix + String(feature.tag ?? feature.name);
      const n = (count.get(stem) ?? 0) + 1;
      count.set(stem, n);
      const file = 'features/' + stem + (n === 1 ? '' : '.' + n) + '.fea';
      if (pending.delete(file)) feature.code = entries[file];
    }
  }
  for (const file of pending) {
    const stem = file.slice(9, -4), key = stem.startsWith('@') ? 'classes' : stem.startsWith('_') ? 'featurePrefixes' : 'features';
    font[key] = [...array(font[key]), { name: stem.replace(/^[@_]/, ''), code: entries[file] }];
  }
  return openFont(JSON.stringify({ schema: 'userface/font', 'schema-version': 1, font }), 'bundle.userface-font.json');
}
