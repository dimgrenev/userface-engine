/** Glyphs' ASCII plist dialect. No eval, XML, filesystem references or class instantiation. */
export type DataValue = string | number | boolean | null | Dictionary | DataValue[];
export type Dictionary = { [name: string]: DataValue };
export const object = (value: unknown): value is Dictionary =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const array = (value: unknown): DataValue[] => Array.isArray(value) ? value : [];
export const records = (value: unknown): Dictionary[] => array(value).filter(object);

export function readGlyphsPlist(text: string): Dictionary {
  let i = 0;
  function fail(message: string): never {
    const lines = text.slice(0, i).split('\n');
    throw new SyntaxError('Glyphs ' + lines.length + ':' + (lines[lines.length - 1].length + 1) + ' — ' + message);
  }
  function skip() {
    while (i < text.length) {
      if (/\s/.test(text[i])) { i++; continue; }
      if (text.startsWith('//', i)) { i = text.indexOf('\n', i + 2); if (i < 0) i = text.length; continue; }
      if (!text.startsWith('/*', i)) return;
      const end = text.indexOf('*/', i + 2);
      if (end < 0) fail('unfinished comment');
      i = end + 2;
    }
  }
  function expect(c: string) {
    skip();
    if (text[i] !== c) fail('expected ' + c);
    i++;
  }
  const escapes: Record<string, string> = { n: '\n', a: '\x07', b: '\b', e: '\x1b', f: '\f', r: '\r', v: '\v', t: '\t', '\n': '' };
  function quoted(): string {
    let start = ++i, out = '';
    while (i < text.length) {
      const c = text[i++];
      if (c === '"') return out + text.slice(start, i - 1);
      if (c !== '\\') continue;
      out += text.slice(start, i - 1);
      const e = text[i++];
      if (e === 'U' || e === 'u') {
        const hex = text.slice(i, i + 4);
        if (!/^[\da-f]{4}$/i.test(hex)) fail('invalid unicode escape');
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else if (/[0-7]/.test(e)) {
        const octal = text.slice(i - 1, i + 2).match(/^[0-7]+/)![0];
        i += octal.length - 1;
        out += String.fromCharCode(parseInt(octal, 8));
      } else out += escapes[e] ?? e;
      start = i;
    }
    return fail('unfinished string');
  }
  function bare() {
    const start = i;
    while (i < text.length && !/[\s"{}();=,<>]/.test(text[i])) i++;
    if (start === i) fail('missing token');
    return text.slice(start, i);
  }
  function read(depth: number, field = ''): DataValue {
    if (depth > 128) fail('nesting limit');
    skip();
    switch (text[i]) {
      case '{': {
        const d: Dictionary = Object.create(null);
        i++; skip();
        while (text[i] !== '}') {
          const key = text[i] === '"' ? quoted() : bare();
          if (Object.hasOwn(d, key)) fail('duplicate key ' + key);
          expect('=');
          d[key] = read(depth + 1, key);
          expect(';'); skip();
        }
        i++;
        return d;
      }
      case '(': {
        const a: DataValue[] = [];
        i++; skip();
        while (text[i] !== ')') {
          a.push(read(depth + 1, field));
          skip();
          if (text[i] === ')') break;
          expect(','); skip();
        }
        i++;
        return a;
      }
      case '<': {
        const end = text.indexOf('>', ++i);
        if (end < 0) fail('unfinished binary data');
        const hex = text.slice(i, end).replace(/\s/g, '');
        if (hex.length % 2 || /[^\da-f]/i.test(hex)) fail('invalid binary data');
        i = end + 1;
        return { $data: hex };
      }
      case '"': return quoted();
      default: {
        const raw = bare();
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return raw;
        // Glyphs 2 uses unquoted hexadecimal strings, e.g. unicode = 0041.
        if ((field === 'unicode' && /[eE]/.test(raw)) || /^0\d/.test(raw) || /^(glyphname|ref|name|layerId|associatedMasterId|id|kernLeft|kernRight|leftKerningGroup|rightKerningGroup)$/.test(field)) return raw;
        const n = Number(raw);
        if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) return { $number: raw };
        return n;
      }
    }
  }
  const result = read(0);
  skip();
  if (i !== text.length || !object(result)) return fail('expected a single font dictionary');
  return result;
}
