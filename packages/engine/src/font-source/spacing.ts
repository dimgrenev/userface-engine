import { array, type Dictionary } from './plist.js';
import { componentLayer, glyphAt, indexFont, layerAt, modern, type Selection } from './document.js';
import { bearings, setBearing } from './geometry.js';
import { drawLayer } from './outline.js';

const fields = {
  left: ['metricLeft', 'leftMetricsKey'],
  right: ['metricRight', 'rightMetricsKey'],
  width: ['metricWidth', 'widthMetricsKey'],
} as const;
type Metric = keyof typeof fields;
export type SpacingEdit =
  | { kind: 'centerGlyph' }
  | { kind: 'metricKey'; field: Metric; key: string }
  | { kind: 'syncMetric'; field: Metric };

function readKey(glyph: Dictionary, layer: Dictionary, field: Metric) {
  const [current, old] = fields[field];
  const local = String(layer[current] ?? layer[old] ?? '');
  return local || String(glyph[current] ?? glyph[old] ?? '');
}

// Read the actual spacing on the referenced layer. Imported sources may
// intentionally be out of sync. Opening a document must never move its ink.
function resolve(font: Dictionary, layer: Dictionary, names: Map<string, number>, field: Metric, key: string) {
  const expr = key.replace(/^==?/, '');
  const mirror = expr.startsWith('|');
  if (mirror && field === 'width') return null;
  const source = mirror ? expr.slice(1) : expr;
  if (!mirror && /^-?\d+(?:\.\d+)?$/.test(source)) return Math.round(Number(source));
  const parts = !names.has(source) && /^(.*?)([+*/-])(\d+(?:\.\d+)?)$/.exec(source);
  const name = parts ? parts[1] : source;
  const other = glyphAt(font, names.get(name) ?? -1);
  const ref = mirror && !name ? layer : other && componentLayer(other, layer);
  if (!ref) return null;
  let value = Number(ref.width ?? 0);
  if (field !== 'width') {
    const { drawing, issues } = drawLayer(font, ref, names);
    const measure = !issues.length && bearings(drawing, value);
    if (!measure) return null;
    value = measure[mirror ? (field === 'left' ? 'right' : 'left') : field];
  }
  if (parts) {
    const operand = Number(parts[3]);
    switch (parts[2]) {
      case '+':
        value += operand;
        break;
      case '-':
        value -= operand;
        break;
      case '*':
        value *= operand;
        break;
      case '/':
        value /= operand;
        break;
    }
  }
  return Number.isFinite(value) ? Math.round(value) : null;
}

export function metricLinks(font: Dictionary, glyph: Dictionary, layer: Dictionary, names = indexFont(font)) {
  function link(field: Metric) {
    const key = readKey(glyph, layer, field);
    if (!key) return null;
    const target = resolve(font, layer, names, field, key);
    return { key, target: Number.isSafeInteger(target) ? target : null };
  }
  return { left: link('left'), right: link('right'), width: link('width') };
}

export function editSpacing(font: Dictionary, selection: Selection, command: SpacingEdit) {
  const glyph = glyphAt(font, selection.glyph);
  const layer = layerAt(glyph, selection.layer);
  if (!glyph || !layer) throw Error('Missing layer');
  const next = { ...glyph };
  const edited = { ...layer };
  if (command.kind === 'centerGlyph') {
    const { drawing, issues } = drawLayer(font, layer, indexFont(font));
    const metrics = !issues.length && bearings(drawing, Number(layer.width ?? 0));
    if (!metrics) throw Error('Cannot center an empty or incomplete outline');
    const left = Math.round((metrics.left + metrics.right) / 2);
    Object.assign(edited, setBearing(font, layer, 'left', left), { width: Number(layer.width ?? 0) });
  } else {
    const field = command.field;
    const key = command.kind === 'metricKey' ? command.key.trim() : readKey(glyph, layer, field);
    if (command.kind === 'metricKey') {
      const [current, old] = fields[field];
      const local = key.startsWith('==') || (!key && (layer[current] != null || layer[old] != null));
      delete edited[current];
      delete edited[old];
      if (!local) {
        delete next[current];
        delete next[old];
      }
      if (key) (local ? edited : next)[modern(font) ? current : old] = key;
    }
    if (key) {
      const target = resolve(font, layer, indexFont(font), field, key);
      if (target === null || !Number.isSafeInteger(target)) throw Error('Cannot resolve metric key: ' + key);
      if (field === 'width') edited.width = target;
      else Object.assign(edited, setBearing(font, layer, field, target));
    }
  }
  const glyphs = array(font.glyphs).slice(),
    layers = array(glyph.layers).slice();
  layers[selection.layer] = edited;
  glyphs[selection.glyph] = { ...next, layers };
  return { ...font, glyphs };
}
