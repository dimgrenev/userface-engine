import { array, records, type Dictionary, type DataValue } from './plist.js';
import { glyphAt, modern, readLayer, type Selection, type Point } from './document.js';
import { bind, interpolate, withWeights } from './pointWeights.js';
import { remapLayerHints } from './hintBindings.js';
import {
  setKnot,
  knotSettings,
  splineSpans,
  splinePoint,
  type Contour,
  type SplineKind,
  type SplineSettings,
} from './splines.js';

export type SplineEdit = { kind: 'spline'; shape: number } & (
  | { op: 'append'; type: SplineKind; at: Point }
  | { op: 'close'; type: SplineKind }
  | { op: 'convert'; type: SplineKind | 'l'; index?: number; allMasters?: boolean }
  | {
      op: 'knot';
      index: number;
      join?: 's' | 't' | 'corner';
      settings?: Partial<Record<keyof SplineSettings, number | null>>;
    }
  | { op: 'insert'; index: number; t: number }
  | { op: 'open'; index: number }
);
export function backupLayer(l: Dictionary, layers: Dictionary[], name: string) {
  let id = String(l.layerId) + '-original';
  const used = new Set(layers.map((x) => x.layerId));
  while (used.has(id)) id += '-copy';
  return { ...l, active: 0, associatedMasterId: l.associatedMasterId ?? l.layerId, layerId: id, name };
}
const retype = (row: DataValue[], type: string) => [row[0], row[1], type, ...row.slice(3)];
const joined = (t: string, join: string) => t[0] + join + t.slice(1).replace(/[st]/g, '');
function editable(row: DataValue[]) {
  if (row.length < 3 || String(row[2]).includes('X')) throw Error('Missing or locked knot');
}
function convert(path: Contour, type: SplineKind | 'l', index?: number) {
  const raw = array(path.data.nodes);
  const { nodes: n, closed } = path;
  const polygon = n.every((p) => /^[lm]/.test(p.type));
  const implied = new Set<number>();
  const remove = new Set<number>(),
    updated = new Map<number, DataValue[]>();
  if (index != null && (!n[index] || n[index].type.startsWith('o') || (!closed && !index)))
    throw Error('Choose a segment endpoint');
  const prev = (i: number) => (closed ? (i + n.length - 1) % n.length : i - 1);
  for (let i = 0; i < n.length; i++) {
    const k = n[i].type;
    if (k[0] === 'o' || (index != null && i !== index) || (!closed && i === 0)) continue;
    // Straight spans in a mixed contour also carry the original tangent
    // and may be zero-length compatibility spacers in one master.
    if (index == null && !polygon && k[0] === 'l') continue;
    if (!/^[lqchru]/.test(k)) throw Error('Unsupported segment');
    const row = array(raw[i]);
    editable(row);
    let j = prev(i),
      controls = 0;
    while (j !== i && n[j]?.type[0] === 'o') {
      editable(array(raw[j]));
      remove.add(j);
      controls++;
      j = prev(j);
    }
    if (!n[j] || j === i) throw Error('A spline needs distinct endpoints');
    editable(array(raw[j]));
    // Consecutive quadratic controls encode additional on-curve points.
    // Preserve them as real knots instead of erasing the intermediate arc.
    if (k[0] === 'q' && controls > 1 && type !== 'l') {
      for (let m = 1; m < controls; m++) {
        const a = (j + m) % n.length,
          b = (a + 1) % n.length;
        const p = interpolate(bind(n[a], raw[a]), bind(n[b], raw[b]), 0.5);
        updated.set(a, array(withWeights([p.x, p.y, type + 's'], p)));
        remove.delete(a);
        implied.add(a);
      }
    }
    let connection = k.slice(1);
    if (type !== 'l' && !/^[hr]/.test(k) && !/[st]/.test(k)) {
      // Preserve actual corners at line/curve boundaries. A polygon
      // converted as a whole gets smooth knots, individual edges do not.
      const next = n[(i + 1) % n.length];
      if (index == null && polygon) connection = 's' + connection;
      else if (controls && next?.type[0] === 'o') {
        const h = n[prev(i)],
          u = n[i];
        const turn = Math.atan2(u.y - h.y, u.x - h.x) - Math.atan2(next.y - u.y, next.x - u.x);
        if (Math.cos(turn) > 0.999) connection = 's' + connection;
      }
    }
    const newRow = retype(row, type + connection);
    updated.set(
      i,
      type === 'h'
        ? newRow
        : setKnot(newRow, { tension: null, curl: null, ...(type === 'l' ? { direction: null } : {}) }),
    );
  }
  if (!updated.size) throw Error('Select a path with at least two on-curve knots');
  const retained = raw.map((_, i) => i).filter((i) => !remove.has(i));
  return {
    nodes: retained.map((i) => updated.get(i) ?? raw[i]),
    origins: retained.map((i) => (implied.has(i) ? null : i)),
    backup: remove.size > 0,
  };
}

type Change = { nodes: DataValue[]; origins?: (number | null)[]; backup?: boolean; closed?: 0 | 1 };
function change(path: Contour, c: SplineEdit): Change {
  const nodes = array(path.data.nodes).slice();
  const { closed, nodes: n } = path;
  const at = (i: number) => array(nodes[i]);
  if (c.op === 'convert') return convert(path, c.type, c.index);
  if (c.op === 'append' || c.op === 'close') {
    if (closed || !nodes.length || n[n.length - 1].type[0] === 'o') throw Error('Select the end of an open contour');
    const last = n.length - 1;
    editable(at(last));
    if (c.op === 'append') {
      if (!Number.isFinite(c.at.x + c.at.y)) throw Error('Invalid point');
      nodes.push([c.at.x, c.at.y, c.type + 's']);
      return { nodes };
    }
    editable(at(0));
    if (n.filter((x) => x.type[0] !== 'o').length < 3) throw Error('Place at least three knots before closing');
    nodes[0] = retype(at(0), c.type + joined(n[0].type, 's').slice(1));
    return { nodes, closed: 1 };
  }
  const i = c.index;
  const row = at(i);
  editable(row);
  if (n[i].type.startsWith('o')) throw Error('Select a knot');
  if (c.op === 'open') {
    if (!closed || !/^[hr]/.test(n[i].type)) throw Error('Select a spline endpoint');
    nodes[i] = setKnot(retype(row, 'l' + n[i].type.slice(1)), { tension: null });
    const origins = nodes.map((_, j) => (j + i) % nodes.length);
    return { nodes: origins.map((j) => nodes[j]), origins, closed: 0 };
  }
  if (c.op === 'insert') {
    if (!(c.t > 0 && c.t < 1)) throw Error('Choose a point inside the curve');
    const segment = splineSpans(path).find((s) => s.to === i);
    if (!segment) throw Error('Select a spline segment');
    editable(at(segment.from));
    const p = splinePoint(segment, c.t);
    const blended = interpolate(bind(n[segment.from], at(segment.from)), bind(n[i], row), c.t);
    const tension = knotSettings(row).tension;
    const inserted = withWeights([p.x, p.y, segment.kind + 's'], blended);
    const index = i === 0 ? nodes.length : i;
    const origins: (number | null)[] = nodes.map((_, j) => j);
    origins.splice(index, 0, null);
    nodes.splice(index, 0, tension != null ? setKnot(inserted, { tension }) : inserted);
    return { nodes, origins };
  }
  const next = n[closed ? (i + 1) % n.length : i + 1];
  if (!/^[hr]/.test(n[i].type) && !next?.type.match(/^[hr]/)) throw Error('Select a knot on a spline');
  const newRow = c.join ? retype(row, joined(n[i].type, c.join === 'corner' ? '' : c.join)) : row;
  nodes[i] = setKnot(newRow, c.settings ?? {});
  return { nodes };
}

// Validate all native geometry changes before publishing the replacement.
export function validateSplineShape(shape: Dictionary) {
  const next = readLayer({ shapes: [shape] }).shapes[0];
  if (next?.kind !== 'path') throw Error('Invalid spline path');
  splineSpans(next);
}
export function editSpline(font: Dictionary, selection: Selection, c: SplineEdit) {
  if (!modern(font)) throw Error('Native splines require a Glyphs 3 or 4 document');
  const g = glyphAt(font, selection.glyph);
  if (!g) throw Error('Select a glyph');
  const layers = records(g.layers),
    selected = layers[selection.layer];
  const original = selected && readLayer(selected).shapes[c.shape];
  if (!selected || original?.kind !== 'path') throw Error('Select a path');
  const across = c.op === 'convert' && c.allMasters;
  const masters = new Set(records(font.fontMaster).map((m) => m.id));
  if (
    across &&
    (!masters.has(selected.layerId) || [...masters].some((id) => layers.filter((l) => l.layerId === id).length !== 1))
  )
    throw Error('Choose a master with matching layers');
  const backups: Dictionary[] = [];
  const updated = layers.map((l) => {
    if (l !== selected && (!across || !masters.has(l.layerId))) return l;
    const path = readLayer(l).shapes[c.shape];
    if (
      path?.kind !== 'path' ||
      path.closed !== original.closed ||
      path.nodes.length !== original.nodes.length ||
      path.nodes.some((p, i) => p.type[0] !== original.nodes[i].type[0])
    )
      throw Error('Incompatible contour in ' + l.layerId);
    if (path.data.locked || l.locked) throw Error('Unlock the contour and layer first');
    if (!array(l.shapes).includes(path.data)) throw Error('Select a native source path');
    const result = change(path, c);
    if (result.backup) backups.push(backupLayer(l, layers.concat(backups), 'Original outline'));
    const shape = { ...path.data, nodes: result.nodes, ...('closed' in result ? { closed: result.closed } : {}) };
    validateSplineShape(shape);
    const next = { ...l, shapes: array(l.shapes).map((s) => (s === path.data ? shape : s)) };
    return result.origins
      ? remapLayerHints(l, next, [{ before: path.data, after: shape, origins: result.origins }])
      : next;
  });
  const replacement = { ...g, layers: [...updated, ...backups] };
  return { ...font, '.formatVersion': 4, glyphs: array(font.glyphs).map((item) => (item === g ? replacement : item)) };
}
