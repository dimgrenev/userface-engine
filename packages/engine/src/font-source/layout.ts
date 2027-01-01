import { array, records, object, type Dictionary, type DataValue } from './plist.js';
import { editProduction, fontProduction } from './production.js';
import { materializeAxes, prepareMaster } from './designspace.js';
import { glyphAt, modern } from './document.js';

export function masterOf(layer: Dictionary | undefined) {
  return String(layer?.associatedMasterId ?? layer?.layerId ?? '');
}
export function kerningTable(font: Dictionary, master: string): Dictionary {
  const box = modern(font) ? font.kerningLTR : font.kerning;
  const pairs = object(box) && Object.hasOwn(box, master) ? box[master] : null;
  return object(pairs) ? pairs : {};
}

export function kernKeys(glyph: Dictionary, side: 'left' | 'right') {
  const group = side === 'left' ? glyph.kernRight ?? glyph.rightKerningGroup : glyph.kernLeft ?? glyph.leftKerningGroup;
  return [String(glyph.glyphname), ...(group ? ['@MMK_' + (side === 'left' ? 'L_' : 'R_') + group] : [])];
}

/** A missing pair inherits both available groups. A stored zero is an exception too. */
export function pairBinding(table: Dictionary, left: Dictionary, right: Dictionary) {
  const [a, leftGroup] = kernKeys(left, 'left'), [b, rightGroup] = kernKeys(right, 'right');
  for (const l of [a, leftGroup]) {
    if (!l || !Object.hasOwn(table, l)) continue;
    const row = table[l];
    if (!object(row)) continue;
    for (const r of [b, rightGroup]) {
      if (r && Object.hasOwn(row, r) && Number.isFinite(Number(row[r]))) {
        return { left: l, right: r, leftGroup, rightGroup, value: Number(row[r]), exists: true };
      }
    }
  }
  return { left: leftGroup || a, right: rightGroup || b, leftGroup, rightGroup, value: 0, exists: false };
}

export function pairValue(table: Dictionary, left: Dictionary, right: Dictionary) {
  const p = pairBinding(table, left, right);
  return { value: p.value, direct: p.exists && p.left === left.glyphname && p.right === right.glyphname };
}

export type CodeSection = 'features' | 'featurePrefixes' | 'classes';
export const gridDefaults = {gridLength: 1, gridSubDivision: 1, keyboardIncrement: 1, keyboardIncrementBig: 10, keyboardIncrementHuge: 100};
export function gridSettings(font: Dictionary) {
  const source = modern(font) ? (object(font.settings) ? font.settings : {}) : font;
  const result = {...gridDefaults};
  for (const key of Object.keys(result) as (keyof typeof result)[]) {
    const value = Number(source[key]);
    if (Number.isFinite(value) && (value > 0 || (value === 0 && key === 'gridLength'))) result[key] = value;
  }
  return result;
}

// Interactive edits target glyphs rather than a potentially stale pair of
// table keys. Resolve their scope at execution time, after earlier edits.
type KernPair = { kind: 'kernPair'; master: string; first: number; second: number } & (
  | { value: number | null }
  | { delta: number }
  | { side: 'left' | 'right'; locked: boolean }
);

function resolvePairEdit(font: Dictionary, command: KernPair) {
  const first = glyphAt(font, command.first), second = glyphAt(font, command.second);
  if (!object(first) || !object(second)) throw Error('Missing glyph in pair');
  const pair = pairBinding(kerningTable(font, command.master), first, second);
  const {left, right} = pair;
  if ('value' in command) return {left, right, value: command.value};
  if ('delta' in command) return {left, right, value: pair.value + command.delta};
  const isLeft = command.side === 'left';
  const group = isLeft ? pair.leftGroup : pair.rightGroup;
  if (!group) throw Error('Missing kerning group');
  if (command.locked === ((isLeft ? left : right) === group)) return null;
  // Deleting an exception must not overwrite an underlying one-sided or
  // group rule. An explicit zero takes precedence just like any other value.
  if (command.locked) return {left, right, value: null};
  return {
    left: isLeft ? String(first.glyphname) : left,
    right: isLeft ? right : String(second.glyphname),
    value: pair.value,
  };
}

export type LayoutEdit =
  | KernPair
  | { kind: 'kern'; master: string; left: string; right: string; value: number | null }
  | { kind: 'feature'; section?: CodeSection; index: number; tag: string; code: string; disabled?: boolean; automatic?: boolean }
  | { kind: 'removeFeature'; section: CodeSection; index: number }
  | { kind: 'gridSetting'; field: keyof typeof gridDefaults; value: number }
  | { kind: 'instanceInfo'; index: number; field: 'active' | 'weightClass' | 'widthClass' | 'isBold' | 'isItalic' | 'linkStyle'; value: string | boolean }
  | { kind: 'masterName'; master: string; name: string }
  | { kind: 'master'; from: string; name: string }
  | { kind: 'metric'; master: string; field: string; value: number }
  | { kind: 'kernGroup'; glyphs?: number[]; side: 'left' | 'right'; name: string }
  | { kind: 'renameKernGroup'; side: 'left' | 'right'; from: string; name: string }
  | { kind: 'unicode'; codes: number[] };

// Glyph-side membership and the side of a pair are opposite. Rename the
// actual dictionary keys, never glyph names, feature classes or exceptions.
function renameGroup(font: Dictionary, side: 'left' | 'right', from: string, input: string): Dictionary {
  const name = input.trim();
  if (!from || !name || /[\s@]/.test(name)) throw Error('Invalid kerning group');
  if (name === from) return font;
  const pairSide = side === 'right' ? 'left' : 'right';
  const prefix = side === 'right' ? '@MMK_L_' : '@MMK_R_';
  const before = prefix + from, after = prefix + name;
  const members: number[] = [];
  const conflict = () => { throw Error('Kerning group already exists: ' + name); };
  records(font.glyphs).forEach((glyph, i) => {
    const group = kernKeys(glyph, pairSide)[1];
    if (group === after) conflict();
    if (group === before) members.push(i);
  });
  if (!members.length) throw Error('Missing kerning group');
  const result = editLayout(font, members[0], { kind: 'kernGroup', side, name, glyphs: members });
  // Keep the other side (including a group with exactly the same name)
  // intact. Reject collisions even with orphan rules in a different master.
  for (const key of ['kerning', 'kerningLTR', 'kerningRTL','kerningVertical']) {
    const all = font[key];
    if (!object(all)) continue;
    const updated = { ...all };
    for (const [id, table] of Object.entries(all)) {
      if (!object(table)) continue;
      const rewrite = (row: Dictionary) => {
        if (Object.hasOwn(row, after)) conflict();
        if (!Object.hasOwn(row, before)) return row;
        const copy = { ...row, [after]: row[before] };
        delete copy[before];
        return copy;
      };
      // Some producers store the RTL tables in logical pair order.
      // The MMK prefix identifies the side even in a reversed table.
      const rows = rewrite(table);
      let next = rows;
      for (const [first, row] of Object.entries(rows)) {
        if (!object(row)) continue;
        const changed = rewrite(row);
        if (changed !== row) {
          if (next === rows) next = { ...rows };
          next[first] = changed;
        }
      }
      updated[id] = next;
    }
    result[key] = updated;
  }
  if(object(font.kerningContext)){
    const contexts:Dictionary={};
    for(const [text,values] of Object.entries(font.kerningContext)){
      const key=text.split(/(\s+)/).map(token=>token===before?after:token===before+"'"?after+"'":token).join('');
      if(Object.hasOwn(contexts,key))conflict();
      contexts[key]=values;
    }
    result.kerningContext=contexts;
  }
  return result;
}

export function editLayout(font: Dictionary, glyphIndex: number, command: LayoutEdit): Dictionary {
  if (command.kind === 'renameKernGroup') return renameGroup(font, command.side, command.from, command.name);
  if (command.kind === 'gridSetting') {
    const { field, value } = command;
    if (!Object.hasOwn(gridDefaults, field) || !Number.isInteger(value) || value < (field === 'gridLength' ? 0 : 1) || value > 16384) throw Error('Invalid grid setting');
    return modern(font) ? { ...font, settings: { ...(object(font.settings) ? font.settings : {}), [field]: value } } : { ...font, [field]: value };
  }
  if (command.kind === 'instanceInfo') {
    const instances = array(font.instances).slice(), item = instances[command.index];
    const { field, value } = command;
    if (!object(item) || !['active','weightClass','widthClass','isBold','isItalic','linkStyle'].includes(field)
      || (['active','isBold','isItalic'].includes(field) ? typeof value !== 'boolean' : typeof value !== 'string')) throw Error('Invalid instance property');
    instances[command.index] = { ...item, [field]: typeof value === 'boolean' ? Number(value) : value.trim(),
      ...(field === 'active' ? { exports: Number(value) } : {}) };
    return { ...font, instances };
  }
  if (command.kind === 'feature' || command.kind === 'removeFeature') {
    const section = command.section ?? 'features';
    if (!['features','classes','featurePrefixes'].includes(section)) throw Error('Invalid section');
    const entries = array(font[section]).slice();
    const prev = entries[command.index];
    if (command.kind === 'removeFeature') {
      if (!object(prev)) throw Error('Missing entry');
      entries.splice(command.index, 1);
    } else {
      const tag = command.tag.trim();
      const valid = section === 'features' ? /^[\da-zA-Z]{1,4}$/.test(tag) : section === 'classes' ? /^[\w.-]+$/.test(tag) : !!tag;
      if (!valid || (command.index !== entries.length && !object(prev)) ||
          (section === 'classes' && entries.some((item, i) => i !== command.index && object(item) && item.name === tag))) throw Error('Invalid or duplicate OpenType name');
      const key = (object(prev) ? prev.tag != null : section === 'features' && modern(font)) ? 'tag' : 'name';
      const next = { ...(object(prev) ? prev : {}), [key]: tag, code: command.code };
      for (const flag of ['disabled', 'automatic'] as const) {
        if (command[flag] === true) next[flag] = 1;
        if (command[flag] === false) delete next[flag];
      }
      entries[command.index] = next;
    }
    return { ...font, [section]: entries };
  }
  if (command.kind === 'unicode' || command.kind === 'kernGroup') {
    const glyphs = array(font.glyphs).slice();
    if (command.kind === 'kernGroup') {
      const current = command.side === 'left' ? 'kernLeft' : 'kernRight';
      const legacy = command.side + 'KerningGroup';
      const key = modern(font) ? current : legacy;
      const name = command.name.trim();
      if (/[\s@]/.test(name)) throw Error('Invalid kerning group');
      for (const index of new Set(command.glyphs ?? [glyphIndex])) {
        const original = glyphs[index];
        if (!object(original)) throw Error('Missing glyph');
        const glyph = { ...original };
        delete glyph[legacy];
        delete glyph[current];
        if (name) glyph[key] = name;
        glyphs[index] = glyph;
      }
      return { ...font, glyphs };
    }
    const item = glyphs[glyphIndex];
    if (!object(item)) throw Error('Missing glyph');
    const glyph = { ...item };
    const codes = [...new Set(command.codes)];
    if (codes.some(v => !Number.isInteger(v) || v < 0 || v > 0x10ffff || (v >= 0xd800 && v <= 0xdfff))) throw Error('Invalid Unicode');
    if (!codes.length) delete glyph.unicode;
    else glyph.unicode = modern(font) ? codes.length === 1 ? codes[0] : codes :
      codes.map(v => v.toString(16).padStart(4, '0').toUpperCase()).join(',');
    glyphs[glyphIndex] = glyph;
    return { ...font, glyphs };
  }
  const masters = records(font.fontMaster);
  const id = command.kind === 'master' ? command.from : command.master;
  const master = masters.find(m => m.id === id);
  if (!master) throw Error('Missing master');
  const box = modern(font) ? 'kerningLTR' : 'kerning';
  if (command.kind === 'master') {
    const name = command.name.trim();
    if (!name || masters.some(m => m.name === name)) throw Error('Missing or duplicate master name');
    let index = masters.length, next: string;
    do { next = 'userface-' + ++index; } while (masters.some(m => m.id === next));
    const design = materializeAxes(font);
    const updated: Dictionary = { ...design, fontMaster: [...records(design.fontMaster), prepareMaster(design,master,name,next)],
      glyphs: records(font.glyphs).map(g => {
        const layers = records(g.layers), base = layers.find(layer => layer.layerId === id);
        return base ? { ...g, layers: [...layers, { ...base, layerId: next }] } : g;
      }) };
    for (const key of [box, 'kerningRTL', 'kerningVertical']) {
      const pairs = font[key];
      if (object(pairs) && Object.hasOwn(pairs, id)) updated[key] = { ...pairs, [next]: pairs[id] };
    }
    const { paints } = fontProduction(font);
    if (paints.some(p => p.variants?.some(v => v.master === id))) {
      return editProduction(updated, { paints: paints.map(p => {
        const base = p.variants?.find(v => v.master === id);
        return base ? { ...p, variants: [...(p.variants ?? []), { ...base, master: next }] } : p;
      }) });
    }
    return updated;
  }
  if (command.kind === 'masterName') {
    const name = command.name.trim();
    if (!name || masters.some(m => m !== master && m.name === name)) throw Error('Missing or duplicate master name');
    return { ...font, fontMaster: masters.map(m => m === master ? { ...m, name } : m) };
  }
  if (command.kind === 'metric') {
    if (!Number.isFinite(command.value)) throw Error('Invalid metric');
    const next = { ...master };
    if (modern(font)) {
      const metrics = array(font.metrics);
      const slot = metrics.findIndex(m => object(m) && !m.filter && (m.type ?? m.name) === command.field);
      if (slot < 0) throw Error('Missing metric');
      const values = array(master.metricValues).slice();
      while (values.length <= slot) values.push({});
      const old = values[slot];
      values[slot] = { ...(object(old) ? old : {}), pos: command.value };
      next.metricValues = values;
    } else {
      if (!['ascender','descender','capHeight','xHeight'].includes(command.field)) throw Error('Invalid metric');
      next[command.field] = command.value;
    }
    return { ...font, fontMaster: masters.map(m => m === master ? next : m) };
  }
  const resolved = command.kind === 'kernPair' ? resolvePairEdit(font, command) : command;
  if (!resolved) return font;
  const { left, right, value } = resolved;
  if (value !== null && (!Number.isFinite(value) || Math.abs(value) > 32767)) throw Error('Invalid kerning value');
  if (command.kind === 'kern') {
    const glyphs = records(font.glyphs);
    if (!glyphs.some(g => kernKeys(g, 'left').includes(left)) || !glyphs.some(g => kernKeys(g, 'right').includes(right))) throw Error('Missing glyph or group in pair');
  }
  const all = font[box], table = { ...kerningTable(font, id) };
  const existing: DataValue = table[left], row = object(existing) ? { ...existing } : {};
  if (value == null) delete row[right];
  else Object.defineProperty(row, right, { value, enumerable: true, configurable: true });
  if (Object.keys(row).length) Object.defineProperty(table, left, { value: row, enumerable: true, configurable: true });
  else delete table[left];
  return { ...font, [box]: { ...(object(all) ? all : {}), [id]: table } };
}
