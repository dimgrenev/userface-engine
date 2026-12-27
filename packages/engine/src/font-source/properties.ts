import { modern } from './document.js';
import { array, object, records, type Dictionary } from './plist.js';

const properties = {
  designer: 'designers', designerURL: 'designerURL',
  manufacturer: 'manufacturers', manufacturerURL: 'manufacturerURL',
  copyright: 'copyrights', trademark: 'trademarks',
  license: 'licenses', licenseURL: 'licenseURL',
} as const;
export type FontProperty = keyof typeof properties;
export const fontPropertyKeys = Object.freeze(Object.keys(properties) as FontProperty[]);
const isDefault = (entry: Dictionary) => entry.language === 'dflt' || entry.language === 'default';

/** The default locale is independent of every translation, even when it is absent. */
export function fontProperty(font: Dictionary, field: FontProperty): string {
  const prop = records(font.properties).find(p => p.key === properties[field]);
  const localized = prop && records(prop.values).find(isDefault);
  const parameter = records(font.customParameters).find(p => p.name === field && !p.disabled);
  return String(localized?.value ?? prop?.value ?? font[field] ?? parameter?.value ?? '');
}

export function setFontProperty(font: Dictionary, field: FontProperty, value: string): Dictionary {
  if (!Object.hasOwn(properties, field) || typeof value !== 'string') throw Error('Invalid font property');
  const key = properties[field];
  const items = array(font.properties).slice();
  const index = items.findIndex(p => object(p) && p.key === key);
  // Preserve the location used by mixed-version sources and legacy custom parameters.
  if (index < 0) {
    if (Object.hasOwn(font, field)) return { ...font, [field]: value };
    const params = array(font.customParameters).slice();
    const i = params.findIndex(p => object(p) && p.name === field && !p.disabled);
    if (i >= 0 || (!modern(font) && (field === 'license' || field === 'licenseURL' || field === 'trademark'))) {
      const current = params[i];
      params[i < 0 ? params.length : i] = { ...(object(current) ? current : { name: field }), value };
      return { ...font, customParameters: params };
    }
    if (!modern(font)) return { ...font, [field]: value };
  }
  const old = items[index];
  const entry: Dictionary = object(old) ? { ...old } : { key };
  if (Array.isArray(entry.values) || (!field.endsWith('URL') && !Object.hasOwn(entry, 'value'))) {
    const values = array(entry.values).slice();
    const i = values.findIndex(v => object(v) && isDefault(v));
    const previous = values[i];
    values[i < 0 ? values.length : i] = { ...(object(previous) ? previous : { language: 'dflt' }), value };
    entry.values = values;
  } else entry.value = value;
  items[index < 0 ? items.length : index] = entry;
  return { ...font, properties: items };
}
