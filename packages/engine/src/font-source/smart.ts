import { inkOf, nibAt, type Nib } from './ink.js';
import { componentLayer, readLayer } from './document.js';
import { array, object, records, type Dictionary } from './plist.js';

export const enabled = (data: Dictionary) => Boolean(Number(data.active ?? 1));
const get = (v: unknown): Dictionary => (object(v) ? v : {});
const coords = (l: Dictionary) => array(get(l.attr).coordinates);
export function localAxes(g?: Dictionary) {
  const axes = records(g?.axes),
    settings = records(g?.partsSettings);
  return (axes.length ? axes : settings).map((axis, i, all) => {
    const name = String(axis.name || axis.tag),
      tag = String(axis.tag || name);
    const vals = records(g?.layers)
      .map((l) => Number(coords(l).slice(-all.length)[i]))
      .filter(Number.isFinite);
    const p = settings.find((s) => s.name === name) ?? axis;
    const min = Number(p.bottomValue ?? (vals.length ? Math.min(...vals, 0) : 0)),
      max = Number(p.topValue ?? (vals.length ? Math.max(...vals) : 100));
    return { name, tag, min, max };
  });
}
type Axis = ReturnType<typeof localAxes>[number];
function point(layer: Dictionary, axes: Axis[], v4: boolean) {
  const values = coords(layer).slice(-axes.length);
  return axes.map(({ name, min, max }, i) => {
    const end = get(layer.partSelection)[name];
    return end != null
      ? Number(end) === 2
        ? max
        : min
      : v4 && values[i] != null && values[i] !== '-'
        ? Number(values[i])
        : min;
  });
}
export function smartControls(g: Dictionary | undefined, from: Dictionary, data: Dictionary) {
  if (!g) return [];
  const axes = localAxes(g),
    master = data.masterId ?? from.associatedMasterId ?? from.layerId;
  const base = records(g.layers).find((l) => l.layerId === master);
  const defaults = point(base ?? {}, axes, !!array(g.axes).length);
  const p = get(data.piece ?? data.smartComponentValues);
  return axes.map((a, i) => ({ ...a, defaultValue: defaults[i], value: Number(p[a.name] ?? p[a.tag] ?? defaults[i]) }));
}

// Interpolate the enclosing cell, never across glyphs or unrelated masters.
// Missing corners are errors, never silently replaced by the base master.
export function smartLayer(g: Dictionary, from: Dictionary, data: Dictionary): Dictionary | undefined {
  const master = data.masterId ?? from.associatedMasterId ?? from.layerId;
  const axes = smartControls(g, from, data),
    v4 = !!array(g.axes).length;
  const base = componentLayer(g, data.masterId ? { layerId: master } : from);
  if (!axes.length) {
    if (Object.keys(get(data.piece ?? data.smartComponentValues)).length)
      throw Error('Missing local axes for ' + g.glyphname);
    return base;
  }
  const fail = (reason: string): never => {
    throw Error(g.glyphname + ' · ' + reason);
  };
  if (axes.length > 10) fail('Too many local axes');
  const layers = records(g.layers).filter(
    (l) =>
      enabled(l) &&
      (l.layerId === master ||
        (l.associatedMasterId === master && (Object.keys(get(l.partSelection)).length || (v4 && coords(l).length)))),
  );
  const samples = layers.map((l) => ({ l, p: point(l, axes, v4) }));
  let corners: { p: number[]; w: number }[] = [{ p: [], w: 1 }];
  axes.forEach(({ value, name }, i) => {
    const vs = samples.map((s) => s.p[i]);
    const lo = Math.max(...vs.filter((x) => x <= value)),
      hi = Math.min(...vs.filter((x) => x >= value));
    if (!Number.isFinite(lo + hi)) fail('No support for ' + name + ' ' + value);
    const t = hi === lo ? 0 : (value - lo) / (hi - lo);
    corners = corners.flatMap(({ p, w }) => [
      { p: [...p, lo], w: w * (1 - t) },
      ...(t ? [{ p: [...p, hi], w: w * t }] : []),
    ]);
  });
  const blend = corners.map(({ p, w }) => {
    const found = samples.filter((s) => s.p.every((x, j) => p[j] === x));
    if (found.length !== 1) fail((found.length ? 'Duplicate' : 'Missing') + ' local layer ' + p.join(', '));
    return { l: found[0].l, w };
  });
  if (blend.length === 1) return blend[0].l;
  const mix = (values: unknown[]) => {
    const n = blend.reduce((a, { w }, i) => a + Number(values[i]) * w, 0);
    return Number.isFinite(n) ? n : fail('Invalid local coordinate');
  };
  const source = blend[0].l,
    views = blend.map((b) => readLayer(b.l));
  const shapes = views[0].shapes.map((s, i) => {
    const rest = views.map((v) => v.shapes[i]);
    if (rest.some((t) => t?.kind !== s.kind)) fail('Incompatible shape ' + (i + 1));
    if (s.kind === 'path') {
      const paths = rest.map((t) => (t.kind === 'path' ? t : fail('Incompatible path')));
      if (paths.some((p) => p.nodes.length !== s.nodes.length || p.closed !== s.closed))
        fail('Incompatible contour ' + (i + 1));
      const inks = paths.map((p) => inkOf(p.data));
      const first = inks[0];
      if (inks.some((ink) => ink?.mode !== first?.mode || ink?.cap !== first?.cap || ink?.join !== first?.join))
        fail('Incompatible brush styles');
      const mixNib = (ns: Nib[]) => ({
        width: mix(ns.map((n) => n.width)),
        angle: mix(ns.map((n) => n.angle)),
        ratio: mix(ns.map((n) => n.ratio)),
      });
      return {
        ...s.data,
        ...(first ? { ufInk: { ...first, ...mixNib(inks as Nib[]) } } : {}),
        nodes: s.nodes.map((n, j) => {
          if (paths.some((p) => p.nodes[j].type[0] !== n.type[0])) fail('Incompatible node ' + (j + 1));
          const attrs = array(array(s.data.nodes)[j]).slice(3);
          if (first && paths.some((p) => get(array(array(p.data.nodes)[j])[3]).ufNib)) {
            attrs[0] = { ...get(attrs[0]), ufNib: mixNib(paths.map((p, i) => nibAt(p.data, j, inks[i]!))) };
          }
          return [mix(paths.map((p) => p.nodes[j].x)), mix(paths.map((p) => p.nodes[j].y)), n.type, ...attrs];
        }),
      };
    }
    if (s.kind !== 'component' || rest.some((t) => t.kind !== 'component' || t.ref !== s.ref))
      return fail('Incompatible component');
    const component = { ...s.data };
    for (const [key, def] of [
      ['pos', 0],
      ['scale', 1],
      ['slant', 0],
    ] as const)
      if (rest.some((t) => t.data[key]))
        component[key] = [0, 1].map((j) => mix(rest.map((t) => array(t.data[key])[j] ?? def)));
    if (rest.some((t) => t.data.angle != null)) component.angle = mix(rest.map((t) => t.data.angle ?? 0));
    const keys = new Set(rest.flatMap((t) => Object.keys(get(t.data.piece))));
    if (keys.size)
      component.piece = Object.fromEntries([...keys].map((k) => [k, mix(rest.map((t) => get(t.data.piece)[k]))]));
    return component;
  });
  if (views.some((v) => v.shapes.length !== shapes.length || v.anchors.length !== views[0].anchors.length))
    fail('Incompatible local layers');
  const anchors = records(source.anchors).map((a) => ({
    ...a,
    pos: ['x', 'y'].map((k) => mix(views.map((v) => v.anchors.find((x) => x.name === a.name)?.[k as 'x' | 'y']))),
  }));
  return { ...source, shapes, anchors, width: mix(blend.map((b) => b.l.width ?? 0)) };
}

export function addLocalAxis(font: Dictionary, g: Dictionary, name: string, min: number, max: number) {
  const axes = localAxes(g),
    v4 = Number(font['.formatVersion']) >= 4;
  if (
    !name.trim() ||
    axes.some((a) => a.name === name) ||
    !(min < max) ||
    ![min, max].every(Number.isSafeInteger) ||
    axes.length >= 10
  )
    throw Error('Use a unique axis name and increasing integer limits');
  const layers = records(g.layers),
    masters = new Set(records(font.fontMaster).map((m) => m.id));
  if (layers.length > 1024) throw Error('Too many local layers');
  const extra: Dictionary[] = [];
  const updated = layers.map((l) => {
    if (!masters.has(l.layerId) && !l.partSelection && !(v4 && axes.length && coords(l).length)) return l;
    if (l.locked) throw Error('Unlock layer ' + l.layerId + ' first');
    const at = (top: boolean): Dictionary => ({
      ...l,
      partSelection: { ...get(l.partSelection), [name]: top ? 2 : 1 },
      ...(v4 ? { attr: { ...get(l.attr), coordinates: [...coords(l), top ? max : min] } } : {}),
    });
    const id = String(l.layerId) + '-local-' + (axes.length + 1);
    if (layers.some((t) => t.layerId === id)) throw Error('Duplicate local layer ID');
    extra.push({
      ...at(true),
      layerId: id,
      associatedMasterId: l.associatedMasterId ?? l.layerId,
      name: [l.name, name, max].filter(Boolean).join(' '),
    });
    return at(false);
  });
  if (!extra.length) throw Error('Missing base master');
  return {
    ...g,
    layers: [...updated, ...extra],
    partsSettings: [...records(g.partsSettings), { name, bottomValue: min, topValue: max }],
    ...(v4 ? { axes: [...records(g.axes), { name, tag: 'UF' + String(axes.length).padStart(2, '0') }] } : {}),
  };
}
