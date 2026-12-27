import { array, records, type Dictionary } from './plist.js';
import { modern } from './document.js';

import { setFontProperty, type FontProperty } from './properties.js';

export type DesignEdit =
  | { kind: 'fontProperty'; field: FontProperty; value: string }
  | { kind: 'coordinate'; owner: 'master' | 'instance'; index: number; axis: number; value: number }
  | { kind: 'axis'; name: string; tag: string; value: number }
  | { kind: 'instance'; from: string; name: string }
  | { kind: 'instanceName'; index: number; name: string }
  | { kind: 'removeInstance'; index: number }
  | { kind: 'fontInfo'; field: 'versionMajor' | 'versionMinor' | 'unitsPerEm'; value: number };

const weight = { name: 'Weight', tag: 'wght' };
const width = { name: 'Width', tag: 'wdth' };
function legacyField(index: number, instance: boolean) {
  const prop = ['Weight', 'Width', 'Custom', 'Custom1', 'Custom2', 'Custom3'][index];
  if (!prop) throw Error('Unsupported legacy axis');
  return instance ? 'interpolation' + prop : prop[0].toLowerCase() + prop.slice(1) + 'Value';
}
export function designAxes(font: Dictionary) {
  const custom = records(font.customParameters).find((p) => p.name === 'Axes');
  const axes = records(modern(font) ? font.axes : custom?.value);
  if (axes.length) return axes.map((a) => ({ name: String(a.name ?? a.Name), tag: String(a.tag ?? a.Tag) }));
  const two = records(font.fontMaster).some((m) => m.widthValue != null || array(m.axesValues).length > 1);
  return two ? [weight, width] : [weight];
}
export function coordinates(font: Dictionary, item: Dictionary, instance = false) {
  return designAxes(font).map((_, i) =>
    Number((modern(font) ? array(item.axesValues)[i] : item[legacyField(i, instance)]) ?? (i < 2 ? 100 : 0)),
  );
}
function position(font: Dictionary, item: Dictionary, values: number[], instance: boolean) {
  const result = { ...item };
  if (modern(font)) result.axesValues = [...values, ...array(item.axesValues).slice(values.length)];
  else
    values.forEach((v, i) => {
      result[legacyField(i, instance)] = v;
    });
  return result;
}
export function prepareMaster(font: Dictionary, original: Dictionary, name: string, id: string) {
  const values = coordinates(font, original);
  const existing = records(font.fontMaster).map((m) => coordinates(font, m));
  while (existing.some((row) => row.every((v, i) => v === values[i]))) {
    const next = values[0] + 100;
    if (!Number.isFinite(next) || next === values[0]) throw Error('Invalid axis coordinate');
    values[0] = next;
  }
  return position(font, { ...original, name, id }, values, false);
}
export function materializeAxes(font: Dictionary): Dictionary {
  if (!modern(font) || records(font.axes).length) return font;
  return {
    ...font,
    axes: designAxes(font),
    fontMaster: records(font.fontMaster).map((m) => position(font, m, coordinates(font, m), false)),
  };
}
export function editDesign(source: Dictionary, command: DesignEdit): Dictionary {
  if (command.kind === 'fontProperty') return setFontProperty(source, command.field, command.value);
  if (command.kind === 'fontInfo') {
    const { field, value } = command;
    if (
      !['unitsPerEm', 'versionMajor', 'versionMinor'].includes(field) ||
      !Number.isInteger(value) ||
      value < (field === 'unitsPerEm' ? 16 : 0) ||
      value > (field === 'versionMinor' ? 999 : 16384)
    )
      throw Error('Invalid font metric');
    return { ...source, [field]: value };
  }
  const font = materializeAxes(source);
  const axes = designAxes(font),
    masters = records(font.fontMaster),
    instances = records(font.instances);
  if (command.kind === 'axis') {
    const tag = command.tag.trim(),
      name = command.name.trim();
    if (!modern(font)) throw Error('Adding an axis requires a Glyphs 3 or newer source');
    if (!name || !/^[A-Za-z0-9]{4}$/.test(tag) || axes.some((a) => a.tag === tag) || !Number.isFinite(command.value))
      throw Error('Invalid or duplicate axis');
    const extend = (item: Dictionary, instance: boolean) => {
      if (array(item.axesValues).length > axes.length) throw Error('Unexpected axis data');
      return position(font, item, [...coordinates(font, item, instance), command.value], instance);
    };
    return {
      ...font,
      axes: [...array(font.axes), { tag, name }],
      fontMaster: masters.map((m) => extend(m, false)),
      instances: instances.map((i) => (i.type === 'variable' ? i : extend(i, true))),
    };
  }
  if (command.kind === 'coordinate') {
    const { axis, index, value } = command;
    const instance = command.owner === 'instance',
      list = instance ? instances : masters;
    const item = list[index];
    if (!item || !axes[axis] || !Number.isFinite(value) || item.type === 'variable') throw Error('Invalid coordinate');
    const values = coordinates(font, item, instance);
    values[axis] = value;
    if (!instance && masters.some((m, j) => j !== index && coordinates(font, m).every((v, k) => v === values[k])))
      throw Error('Duplicate master location');
    list[index] = position(font, item, values, instance);
    return { ...font, [instance ? 'instances' : 'fontMaster']: list };
  }
  if (command.kind === 'removeInstance') {
    if (!instances[command.index]) throw Error('Missing instance');
    instances.splice(command.index, 1);
    return { ...font, instances };
  }
  const name = command.name.trim();
  if (
    !name ||
    instances.some((item, index) => item.name === name && (command.kind === 'instance' || index !== command.index))
  )
    throw Error('Missing or duplicate instance name');
  if (command.kind === 'instance') {
    const master = masters.find((m) => m.id === command.from);
    if (!master) throw Error('Missing master');
    instances.push(position(font, { name }, coordinates(font, master), true));
  } else {
    if (!instances[command.index]) throw Error('Missing instance');
    instances[command.index] = { ...instances[command.index], name };
  }
  return { ...font, instances };
}
