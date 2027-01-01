import { array, records } from './plist.js';
import { indexFont, readLayer, unicodeValues, type FontDocument } from './document.js';
import { coordinates, designAxes } from './designspace.js';
import { productionErrors } from './production.js';
import { projectFont, SourceProblem } from './projection.js';
import { outlinePath } from './outline.js';

export type FontIssue = {
  code: 'production' | 'units' | 'masters' | 'master-id' | 'axis' | 'location' | 'glyph-count' | 'name'
    | 'unicode' | 'duplicate-unicode' | 'layer' | 'width' | 'bounds' | 'path' | 'open'
    | 'component' | 'cycle' | 'transform' | 'anchor' | 'incompatible' | 'shape';
  detail: string;
  glyph?: number;
  layer?: number;
};
export type FontPreflight = { total: number; issues: FontIssue[] };
export type FontCheckScope = { master?: string; variable?: boolean };

/** Check the release projection without changing a draft. Only compare topology
 * across masters when interpolating. A static export can use one finished master. */
export function preflightFont({ font }: FontDocument, scope: FontCheckScope = {}): FontPreflight {
  const result: FontPreflight = { total: 0, issues: [] };
  function add(code: FontIssue['code'], detail: string, glyph?: number, layer?: number) {
    result.total++;
    if (result.issues.length < 200) result.issues.push({ code, detail: detail.slice(0, 256), glyph, layer });
  }
  const source = font;
  try {
    font = projectFont(source, scope.variable ? undefined : scope.master);
  } catch (e) {
    if (e instanceof SourceProblem) add('shape', e.message, e.glyph, e.layer);
    else add('production', String(e));
    return result;
  }
  // Release-only layers can disappear or move. Inspector navigation always
  // targets the editable source, including a disabled mandatory layer.
  const sourceGlyphs = records(source.glyphs);
  for (const problem of productionErrors(font)) add('production', problem);
  const glyphs = records(font.glyphs);
  const names = indexFont(font);
  const all = records(font.fontMaster);
  const masters = scope.master == null || scope.variable ? all : all.filter(m => String(m.id) === scope.master);
  const variable = scope.variable ?? masters.length > 1;
  const upm = Number(font.unitsPerEm ?? 1000);
  if (!Number.isInteger(upm) || upm < 16 || upm > 16384) add('units', String(upm));
  if (!masters.length || (variable && masters.length < 2)) add('masters', scope.master ?? String(masters.length));
  const axisTags = new Set<string>();
  const locations = new Set<string>();
  const ids = new Set<string>();
  if (variable) for (const { tag } of designAxes(font)) {
    if (!/^[\x20-\x7e]{4}$/.test(tag) || axisTags.has(tag)) add('axis', tag);
    axisTags.add(tag);
  }
  for (const master of masters) {
    const id = String(master.id ?? '');
    if (!id || ids.has(id)) add('master-id', id);
    ids.add(id);
    if (!variable) continue;
    const values = coordinates(font, master);
    const key = values.join(',');
    if (!values.every(Number.isFinite) || locations.has(key)) add('location', id + ' · ' + key);
    locations.add(key);
  }

  const codes = new Map<number, string>();
  let count = 0;
  glyphs.forEach((g, i) => {
    const name = String(g.glyphname);
    if (!name.trim() || names.get(name) !== i) add('name', name, i);
    if (g.export === 0 || g.export === false) return;
    count++;
    const values = unicodeValues(font, g);
    const raw = g.unicode;
    if (raw != null && values.length !== (Array.isArray(raw) ? raw : String(raw).split(',')).length)
      add('unicode', name + ' · ' + String(raw), i);
    for (const v of values) {
      if (codes.has(v)) add('duplicate-unicode', name + ' / ' + codes.get(v) + ' · U+' + v.toString(16).toUpperCase().padStart(4, '0'), i);
      else codes.set(v, name);
    }
  });
  if (!count || count + Number(!names.has('.notdef')) > 65535) add('glyph-count', String(count));

  const topology = new Map<number, string>();
  for (const id of ids) {
    const seen = new Set<number>(), visiting = new Set<number>();
    function visit(i: number) {
      const g = glyphs[i], name = String(g.glyphname);
      const layers = records(g.layers);
      const index = layers.findIndex(l => String(l.layerId) === id);
      const sourceIndex = source === font ? index
        : records(sourceGlyphs[i]?.layers).findIndex(l => String(l.layerId) === id);
      const report = (code: FontIssue['code'], note = '') =>
        add(code, name + ' · ' + id + (note ? ' · ' + note : ''), sourceGlyphs[i] ? i : undefined,
          sourceIndex < 0 ? undefined : sourceIndex);
      if (visiting.has(i) || visiting.size >= 48) return report('cycle');
      if (seen.has(i)) return;
      seen.add(i);
      if (index < 0) return report('layer');
      if (layers.some((l, n) => n !== index && String(l.layerId) === id)) report('layer');
      visiting.add(i);
      const layer = layers[index];
      const width = Number(layer.width);
      if (!Number.isFinite(width) || width < 0 || width > 65535) report('width', String(width));
      const { shapes, anchors } = readLayer(layer);
      const anchorsSeen = new Set<string>();
      for (const a of anchors) {
        if (!a.name || anchorsSeen.has(a.name) || !Number.isFinite(a.x) || !Number.isFinite(a.y)) report('anchor', a.name);
        anchorsSeen.add(a.name);
      }
      const signature = shapes.map(shape => {
        if (shape.kind === 'component') {
          const ref = names.get(shape.ref);
          if (ref == null) report('component', shape.ref);
          else visit(ref);
          const [a,b,c,d] = shape.matrix;
          if (!shape.matrix.every(Number.isFinite) || a*d === b*c) report('transform', shape.ref);
          return ['component', shape.ref];
        }
        if (shape.kind === 'other') { report('shape'); return []; }
        if (!shape.closed) report('open');
        if (!shape.nodes.length) report('path');
        if (shape.nodes.some(n => [n.x,n.y].some(v => v < -32768 || v > 32767))) report('bounds');
        try { outlinePath(shape); } catch (e) { report('path', String(e)); }
        return ['path', shape.closed, shape.nodes.map(n => n.type[0]).join('')];
      });
      if (variable) {
        const key = JSON.stringify(signature);
        if (!topology.has(i)) topology.set(i, key);
        else if (topology.get(i) !== key) report('incompatible');
      }
      visiting.delete(i);
    }
    glyphs.forEach((g, i) => { if (g.export !== 0 && g.export !== false) visit(i); });
  }
  return result;
}
