import { array, records, type DataValue, type Dictionary } from './plist.js';
import {
  glyphAt,
  componentLayer,
  indexFont,
  layerAt,
  modern,
  readLayer,
  type FontDocument,
  type Point,
  type Selection,
} from './document.js';

import { bind, bindTarget, interpolate, withWeights, type BoundPoint } from './pointWeights.js';
import { anchorMatches, decompose, setBearing } from './geometry.js';
import { editProduction, type ProductionEdit } from './production.js';
import { coordinates, designAxes, editDesign, type DesignEdit } from './designspace.js';
import { editSpacing, type SpacingEdit } from './spacing.js';
import { editLayout, type LayoutEdit } from './layout.js';

import { extractContours, type ExtractionChoices } from './extraction.js';
export { planComponentExtraction, type ExtractionChoices, type ExtractionLayer, type ContourOption } from './extraction.js';

import { editSpline, validateSplineShape, type SplineEdit } from './splineEdit.js';
import { transformKnot, setKnot, knotSettings } from './splines.js';
import { rebindHint, remapLayerHints, type HintBinding } from './hintBindings.js';
export { HintBindingError, layerHintBindings, type HintBinding } from './hintBindings.js';
import {editStudio,type StudioEdit} from './studio.js';
export type FontEdit =
  | SplineEdit
  | StudioEdit
  | ProductionEdit
  | SpacingEdit
  | { kind: 'glyphInfo'; glyphs?: number[]; export?: boolean; tags?: string[]; note?: string }
  | { kind: 'componentRef'; shape: number; ref: string }
  | { kind: 'transformComponent'; shape: number; scaleX: number; scaleY: number; degrees: number; dx: number; dy: number; copy?: boolean }
  | LayoutEdit
  | DesignEdit
  | { kind: 'guide'; at: Point; angle: number; index?: number }
  | { kind: 'removeGuide'; index: number }
  | { kind: 'decompose'; shape: number }
  | { kind: 'bearing'; side: 'left' | 'right'; value: number }
  | { kind: 'primitive'; type: 'rectangle' | 'ellipse'; at: Point; to: Point }
  | { kind: 'duplicateGlyph'; name: string }
  | { kind: 'reversePath'; shape: number }
  | {
      kind: 'transformPath';
      shape: number;
      dx: number;
      dy: number;
      scaleX: number;
      scaleY: number;
      degrees: number;
      copy?: boolean;
    }
  | { kind: 'translateNodes'; points: { shape: number; index: number }[]; dx: number; dy: number }
  | { kind: 'splitSegment'; shape: number; index: number }
  | { kind: 'curveSegment'; shape: number; index: number }
  | { kind: 'renameAnchor'; index: number; name: string }
  | { kind: 'bindHint'; binding: HintBinding; shape: number; index: number }
  | { kind: 'bindPoint'; source: number; target: { shape: number; index: number } | null }
  | { kind: 'removeNode'; shape: number; index: number }
  | { kind: 'smooth'; shape: number; index: number }
  | { kind: 'openPath'; shape: number }
  | { kind: 'family'; name: string }
  | { kind: 'glyph'; name: string; unicode?: number }
  | { kind: 'layer'; master: string }
  | { kind: 'specialLayer'; mode: 'alternate' | 'intermediate'; axis: string; value: number }
  | { kind: 'removeSpecialLayer' }
  | { kind: 'width'; value: number }
  | { kind: 'anchor'; name: string; at: Point }
  | { kind: 'moveAnchor'; index: number; at: Point }
  | { kind: 'removeAnchor'; index: number }
  | { kind: 'component'; ref: string; at: Point; align?: boolean; allMasters?: boolean; copyWidth?: boolean }
  | { kind: 'extractComponent'; shape: number; name: string; choices?: ExtractionChoices }
  | { kind: 'moveComponent'; shape: number; at: Point }
  | { kind: 'path'; at: Point }
  | { kind: 'removeShape'; shape: number }
  | { kind: 'moveNode'; shape: number; index: number; at: Point }
  | { kind: 'extend'; shape: number; at: Point; cubic: boolean }
  | { kind: 'close'; shape: number };

function name(input: string): string {
  const cleaned = input.trim();
  if (!cleaned || /[\u0000-\u001f]/.test(cleaned)) throw Error('Invalid name');
  return cleaned;
}
function replace(list: DataValue, index: number, entry?: Dictionary) {
  const result = array(list).slice();
  if (!Number.isInteger(index) || !result[index]) throw Error('Missing selection');
  if (entry) result[index] = entry;
  else result.splice(index, 1);
  return result;
}
function checkReference(font: Dictionary, target: number, ref: string) {
  const names = indexFont(font),
    pending = [ref],
    seen = new Set<string>();
  while (pending.length) {
    const key = pending.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    const i = names.get(key);
    if (i === undefined) throw Error('Missing component: ' + key);
    if (i === target) throw Error('Circular component: ' + key);
    for (const layer of records(glyphAt(font, i)?.layers)) {
      for (const shape of readLayer(layer).shapes) if (shape.kind === 'component') pending.push(shape.ref);
    }
  }
}

/** Shared command boundary. The undo owner can retain unchanged glyphs by reference. */
export function editFont(doc: FontDocument, selection: Selection, command: FontEdit): FontDocument {
  if (command.kind === 'spline') return { ...doc, font: editSpline(doc.font, selection, command) };
  if(command.kind==='studio')return {...doc,font:editStudio(doc.font,selection,command)};
  if (command.kind === 'production') return { ...doc, font: editProduction(doc.font, command.patch) };
  if (
    command.kind === 'coordinate' ||
    command.kind === 'axis' ||
    command.kind === 'instance' ||
    command.kind === 'removeInstance' ||
    command.kind === 'instanceName' ||
    command.kind === 'fontProperty' ||
    command.kind === 'fontInfo'
  )
    return { ...doc, font: editDesign(doc.font, command) };
  if (
    command.kind === 'feature' ||
    command.kind === 'removeFeature' ||
    command.kind === 'masterName' ||
    command.kind === 'instanceInfo' ||
    command.kind === 'gridSetting' ||
    command.kind === 'kern' ||
    command.kind === 'kernPair' ||
    command.kind === 'metric' ||
    command.kind === 'master' ||
    command.kind === 'unicode' ||
    command.kind === 'renameKernGroup' ||
    command.kind === 'kernGroup'
  ) {
    return { ...doc, font: editLayout(doc.font, selection.glyph, command) };
  }
  if (command.kind === 'metricKey' || command.kind === 'syncMetric' || command.kind === 'centerGlyph')
    return { ...doc, font: editSpacing(doc.font, selection, command) };
  const font = doc.font,
    current = modern(font),
    masters = records(font.fontMaster);
  const update = (patch: Dictionary) => ({ ...doc, font: { ...font, ...patch } });
  if ('at' in command && (!Number.isFinite(command.at.x) || !Number.isFinite(command.at.y)))
    throw Error('Invalid point');
  if (command.kind === 'family') return update({ familyName: name(command.name) });
  const blank = (master: Dictionary) => ({ layerId: master.id, width: 600 });
  if (command.kind === 'glyph') {
    const glyphname = name(command.name);
    if (indexFont(font).has(glyphname)) throw Error('Duplicate glyph: ' + glyphname);
    const glyph: Dictionary = { glyphname, layers: masters.map(blank) };
    const code = command.unicode;
    if (code != null) {
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
        throw Error('Invalid Unicode');
      glyph.unicode = current ? code : code.toString(16).padStart(4, '0').toUpperCase();
    }
    return update({ glyphs: [...array(font.glyphs), glyph] });
  }
  if (command.kind === 'glyphInfo') {
    const glyphs = array(font.glyphs).slice();
    for (const index of new Set(command.glyphs ?? [selection.glyph])) {
      const item = glyphAt(font, index);
      if (!Number.isInteger(index) || !item) throw Error('Missing glyph');
      const updated = { ...item };
      if (command.export !== undefined) updated.export = Number(command.export);
      if (command.note !== undefined) {
        if (command.note) updated.note = command.note;
        else delete updated.note;
      }
      if (command.tags !== undefined) {
        const tags = [...new Set(command.tags.map(name))];
        if (tags.length) updated.tags = tags;
        else delete updated.tags;
      }
      glyphs[index] = updated;
    }
    return update({ glyphs });
  }
  const glyph = glyphAt(font, selection.glyph);
  if (!glyph) throw Error('Missing glyph');
  if (command.kind === 'duplicateGlyph') {
    const glyphname = name(command.name);
    if (indexFont(font).has(glyphname)) throw Error('Duplicate glyph: ' + glyphname);
    const copy: Dictionary = { ...glyph, glyphname };
    for (const key of ['unicode', 'production', 'productionName', 'id']) delete copy[key];
    return update({ glyphs: [...array(font.glyphs), copy] });
  }
  const setLayers = (layers: DataValue[]) =>
    update({ glyphs: replace(font.glyphs, selection.glyph, { ...glyph, layers }) });
  if (command.kind === 'layer') {
    const master = masters.find((m) => m.id === command.master);
    if (!master || records(glyph.layers).some((l) => l.layerId === master.id)) throw Error('Invalid master');
    return setLayers([...array(glyph.layers), blank(master)]);
  }
  const layer = layerAt(glyph, selection.layer);
  if (!layer) throw Error('Missing layer');
  if (command.kind === 'removeSpecialLayer') {
    if (!layer.associatedMasterId || masters.some(m => m.id === layer.layerId)) throw Error('Cannot remove master layer');
    return setLayers(array(glyph.layers).filter((_, i) => i !== selection.layer));
  }
  if (command.kind === 'specialLayer') {
    if (!current) throw Error('Special layers need a Glyphs 3 source');
    const axes = designAxes(font);
    const axis = axes.findIndex(a => a.tag === command.axis);
    const master = masters.find(m => m.id === layer.layerId);
    if (!master || axis < 0 || !Number.isFinite(command.value)) throw Error('Select a master and a valid axis');
    const location = coordinates(font, master);
    location[axis] = command.value;
    const values = masters.map(m => coordinates(font,m)[axis]);
    if (command.value <= Math.min(...values) || command.value >= Math.max(...values))
      throw Error('Choose a coordinate between masters');
    const intermediate = command.mode === 'intermediate';
    if (intermediate && masters.some(m => coordinates(font,m).every((v,i) => v === location[i])))
      throw Error('A master already exists at this location');
    const name = intermediate ? '{'+location.join(', ')+'}' : '['+command.axis+' '+command.value+']';
    const attr: Dictionary = intermediate ? { coordinates: location } :
      { axisRules: axes.map((_, i): Dictionary => i === axis ? { min: command.value } : {}) };
    const layers = records(glyph.layers);
    const copies = intermediate ? [layer] : masters.map(m => layers.find(l => l.layerId === m.id));
    const extra = copies.map(base => {
      if (!base) throw Error('Missing master layer');
      if (layers.some(l => l.associatedMasterId === base.layerId && l.name === name))
        throw Error('Duplicate special layer');
      const prefix = String(base.layerId)+'-variant-';
      let n = 1;
      while (layers.some(l => l.layerId === prefix+n)) n++;
      return { ...base, layerId: prefix+n, associatedMasterId: base.layerId, name, attr };
    });
    return setLayers([...layers, ...extra]);
  }
  const set = (patch: Dictionary) => setLayers(replace(glyph.layers, selection.layer, { ...layer, ...patch }));
  const point = ({ x, y }: Point): Dictionary => (current ? { pos: [x, y] } : { position: '{' + x + ', ' + y + '}' });
  const pathNode = ({ x, y }: Point, kind: 'o' | 'l' | 'c') =>
    current ? [x, y, kind] : x + ' ' + y + ' ' + { l: 'LINE', c: 'CURVE', o: 'OFFCURVE' }[kind];
  const view = readLayer(layer);
  const component = (ref: string, { x, y }: Point): Dictionary => current
    ? { ref, pos: [x, y], alignment: -1 }
    : { name: ref, transform: '{1, 0, 0, 1, ' + x + ', ' + y + '}', alignment: -1 };
  switch (command.kind) {
    case 'bindHint':
      return set(rebindHint(layer, command.binding, command.shape, command.index));
    case 'bindPoint':
      return set({ shapes: bindTarget(layer.shapes, command.source, command.target) });
    case 'bearing':
      return set(setBearing(font, layer, command.side, command.value));
    case 'guide':
    case 'removeGuide': {
      const key = layer.guides ? 'guides' : layer.guideLines ? 'guideLines' : current ? 'guides' : 'guideLines';
      const guides = array(layer[key]);
      const old = command.index == null ? undefined : records(guides)[command.index];
      if (command.index != null && (!old || old.locked)) throw Error('Missing or locked guide');
      if (command.kind === 'removeGuide') return set({ [key]: replace(guides, command.index) });
      if (!Number.isFinite(command.angle)) throw Error('Invalid guide angle');
      const item = { ...old, ...point(command.at), angle: command.angle };
      return set({ [key]: command.index == null ? [...guides, item] : replace(guides, command.index, item) });
    }
    case 'width':
      if (!Number.isFinite(command.value)) throw Error('Invalid width');
      return set({ width: command.value });
    case 'anchor': {
      const key = name(command.name);
      if (view.anchors.some((a) => a.name === key)) throw Error('Duplicate anchor: ' + key);
      return set({ anchors: [...array(layer.anchors), { name: key, ...point(command.at) }] });
    }
    case 'renameAnchor': {
      const key = name(command.name);
      if (view.anchors.some((a, i) => i !== command.index && a.name === key)) throw Error('Duplicate anchor: ' + key);
      return set({
        anchors: replace(layer.anchors, command.index, { ...records(layer.anchors)[command.index], name: key }),
      });
    }
    case 'moveAnchor':
      return set({
        anchors: replace(layer.anchors, command.index, {
          ...records(layer.anchors)[command.index],
          ...point(command.at),
        }),
      });
    case 'removeAnchor':
      return set({ anchors: replace(layer.anchors, command.index) });
    case 'primitive': {
      const x = Math.min(command.at.x, command.to.x),
        y = Math.min(command.at.y, command.to.y);
      const w = Math.abs(command.to.x - command.at.x),
        h = Math.abs(command.to.y - command.at.y);
      if (!Number.isFinite(w + h) || w < 1 || h < 1) throw Error('Invalid shape bounds');
      const nodes: DataValue[] = [];
      const node = (u: number, v: number, kind: 'l' | 'c' | 'o') => {
        const item = pathNode({ x: Math.round(x + w * u), y: Math.round(y + h * v) }, kind);
        if (kind !== 'c') nodes.push(item);
        else nodes.push(Array.isArray(item) ? [item[0], item[1], 'cs'] : item + ' SMOOTH');
      };
      if (command.type === 'rectangle') {
        node(0, 0, 'l');
        node(1, 0, 'l');
        node(1, 1, 'l');
        node(0, 1, 'l');
      } else {
        const d = (2 * (Math.SQRT2 - 1)) / 3;
        node(1, 0.5 + d, 'o');
        node(0.5 + d, 1, 'o');
        node(0.5, 1, 'c');
        node(0.5 - d, 1, 'o');
        node(0, 0.5 + d, 'o');
        node(0, 0.5, 'c');
        node(0, 0.5 - d, 'o');
        node(0.5 - d, 0, 'o');
        node(0.5, 0, 'c');
        node(0.5 + d, 0, 'o');
        node(1, 0.5 - d, 'o');
        node(1, 0.5, 'c');
      }
      const slot = current ? 'shapes' : 'paths';
      return set({ [slot]: [...array(layer[slot]), { closed: 1, nodes }] });
    }
    case 'translateNodes': {
      const { dx, dy } = command;
      if (!Number.isFinite(dx + dy) || !command.points.length) throw Error('Invalid translation');
      const changes = new Map<number, Set<number>>();
      for (const { shape, index } of command.points) {
        const path = view.shapes[shape];
        if (path?.kind !== 'path' || path.data.locked || !path.nodes[index]) throw Error('Invalid path selection');
        const selected = changes.get(shape) ?? new Set<number>();
        selected.add(index);
        if (!path.nodes[index].type.startsWith('o'))
          for (const i of [index - 1, index + 1]) {
            const j = path.closed ? (i + path.nodes.length) % path.nodes.length : i;
            if (path.nodes[j]?.type.startsWith('o')) selected.add(j);
          }
        changes.set(shape, selected);
      }
      const patch: Dictionary = {};
      for (const [k, indices] of changes) {
        const path = view.shapes[k];
        if (path.kind !== 'path') throw Error('Missing path');
        const nodes = array(path.data.nodes).slice();
        for (const i of indices) {
          const p = path.nodes[i],
            old = nodes[i];
          if (p.type.includes('X')) throw Error('Locked node');
          nodes[i] = Array.isArray(old)
            ? [p.x + dx, p.y + dy, ...old.slice(2)]
            : String(old).replace(/^\s*\S+\s+\S+/, () => p.x + dx + ' ' + (p.y + dy));
        }
        const key = array(layer.shapes).includes(path.data) ? 'shapes' : 'paths';
        const list = array(patch[key] ?? layer[key]).slice();
        const moved = { ...path.data, nodes };
        if (path.nodes.some(p => /^[hr]/.test(p.type))) {
          if (layer.locked) throw Error('Unlock the layer first');
          validateSplineShape(moved);
        }
        list[array(layer[key]).indexOf(path.data)] = moved;
        patch[key] = list;
      }
      return set(patch);
    }
    case 'path': {
      const slot = current ? 'shapes' : 'paths';
      return set({ [slot]: [...array(layer[slot]), { closed: 0, nodes: [pathNode(command.at, 'l')] }] });
    }
    case 'component': {
      const ref = name(command.ref);
      checkReference(font, selection.glyph, ref);
      const names = indexFont(font);
      const source = glyphAt(font, names.get(ref)!)!;
      const slot = current ? 'shapes' : 'components';
      const layers = records(glyph.layers);
      const targets = command.allMasters ? masters.map(m => layers.find(l => l.layerId === m.id)) : [layer];
      if (!targets.includes(layer) || targets.includes(undefined)) throw Error('Missing component layer');
      return setLayers(layers.map(l => {
        if (!targets.includes(l)) return l;
        const base = componentLayer(source, l);
        if (!base) throw Error('Missing component layer');
        const shapes = array(l[slot]);
        const target = command.copyWidth && !readLayer(l).shapes.length && Number.isFinite(base.width)
          ? { ...l, width: base.width } : l;
        const insert = (at: Point) => ({ ...target, [slot]: [...shapes, component(ref, at)] });
        const placed = insert(command.at);
        if (!command.align) return placed;
        const matches = anchorMatches(font, placed, names).at(-1);
        return matches?.length === 1 ? insert(matches[0].at) : placed;
      }));
    }
    case 'extractComponent': {
      const ref = name(command.name);
      if (indexFont(font).has(ref)) throw Error('Duplicate glyph: ' + ref);
      const { updated, parts } = extractContours(font, selection, command.shape, command.choices ?? {}, component(ref, { x: 0, y: 0 }));
      const base = replace(font.glyphs, selection.glyph, { ...glyph, layers: updated });
      return update({ glyphs: [...base, { glyphname: ref, layers: parts }] });
    }
  }
  const shape = view.shapes[command.shape];
  if (!shape || shape.data.locked) throw Error('Missing or locked shape');
  const slot = ['shapes', 'paths', 'components'].find((k) => array(layer[k]).includes(shape.data))!;
  const native = shape.kind === 'path' && shape.nodes.some(p => /^[hr]/.test(p.type));
  const put = (entry?: Dictionary, origins?: (number | null)[], reversed = false) => {
    if (entry && native) validateSplineShape(entry);
    const patch = { [slot]: replace(layer[slot], array(layer[slot]).indexOf(shape.data), entry) };
    if (entry && !origins) return set(patch);
    const changes = entry && origins ? [{ before: shape.data, after: entry, origins, reversed }] : [];
    return set(remapLayerHints(layer, { ...layer, ...patch }, changes));
  };
  if (command.kind === 'removeShape') {
    if (layer.locked || (shape.kind === 'path' && shape.nodes.some(p => p.type.includes('X'))))
      throw Error('Unlock the contour and layer first');
    return put();
  }
  if (command.kind === 'decompose') {
    if (shape.kind !== 'component') throw Error('Expected component');
    return set(remapLayerHints(layer, { ...layer, ...decompose(font, layer, shape) }));
  }
  if (command.kind === 'componentRef') {
    if (shape.kind !== 'component') throw Error('Expected component');
    const ref = name(command.ref);
    checkReference(font, selection.glyph, ref);
    return put({ ...shape.data, [shape.data.ref != null ? 'ref' : 'name']: ref });
  }
  if (command.kind === 'transformComponent') {
    if (shape.kind !== 'component') throw Error('Expected component');
    const { dx, dy, scaleX, scaleY, degrees } = command;
    if (![dx,dy,scaleX,scaleY,degrees].every(Number.isFinite) || !scaleX || !scaleY) throw Error('Invalid transform');
    const [a,b,c,d,x,y] = shape.matrix;
    const output = { ...shape.data, alignment: -1 } as Dictionary;
    // Scale in the component's own coordinates, then rotate around its origin.
    if (current && shape.data.transform == null) {
      const scale = array(shape.data.scale);
      output.scale = [Number(scale[0] ?? 1) * scaleX, Number(scale[1] ?? 1) * scaleY];
      output.angle = Number(shape.data.angle ?? 0) + degrees;
      output.pos = [x + dx, y + dy];
    } else {
      const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
      const matrix = [(cos*a-sin*b)*scaleX, (sin*a+cos*b)*scaleX, (cos*c-sin*d)*scaleY, (sin*c+cos*d)*scaleY, x+dx, y+dy];
      if (!matrix.every(Number.isFinite)) throw Error('Invalid component transform');
      output.transform = '{' + matrix.map(n=>Number(n.toFixed(12))).join(', ') + '}';
    }
    if (command.copy) delete output.ufComponent;
    return command.copy ? set({ [slot]: [...array(layer[slot]), output] }) : put(output);
  }
  if (command.kind === 'moveComponent') {
    if (shape.kind !== 'component') throw Error('Expected component');
    const { x, y } = command.at;
    const position: Dictionary =
      shape.data.transform == null && current
        ? { pos: [x, y] }
        : { transform: '{' + [...shape.matrix.slice(0, 4), x, y].join(', ') + '}' };
    return put({ ...shape.data, ...position, alignment: -1 });
  }
  if (shape.kind !== 'path') throw Error('Expected path');
  const nodes = array(shape.data.nodes).slice();
  const points = shape.nodes;

  if (layer.locked) throw Error('Unlock the layer first');
  if (command.kind === 'splitSegment' && /^[hr]/.test(points[command.index]?.type ?? ''))
    return { ...doc, font: editSpline(font, selection, {kind:'spline',op:'insert',shape:command.shape,index:command.index,t:.5}) };
  const wrap = (i: number) => (shape.closed ? (i + nodes.length) % nodes.length : i);
  const handle = (i: number) => points[i]?.type.startsWith('o');
  const move = (i: number, x: number, y: number) => {
    if (!points[i] || points[i].type.includes('X')) throw Error('Missing or locked node');
    const old = nodes[i];
    nodes[i] = Array.isArray(old) ? [x, y, ...old.slice(2)] : String(old).replace(/^\s*\S+\s+\S+/, () => x + ' ' + y);
  };
  if (command.kind === 'transformPath') {
    const { dx, dy, scaleX, scaleY, degrees } = command;
    if (![dx, dy, scaleX, scaleY, degrees].every(Number.isFinite) || !scaleX || !scaleY || !nodes.length)
      throw Error('Invalid transform');
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2,
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const c = Math.cos((degrees * Math.PI) / 180),
      s = Math.sin((degrees * Math.PI) / 180);
    points.forEach((p, i) => {
      const x = (p.x - cx) * scaleX,
        y = (p.y - cy) * scaleY;
      move(i, Math.round(cx + dx + x * c - y * s), Math.round(cy + dy + x * s + y * c));
      if (native) nodes[i] = transformKnot(nodes[i], c*scaleX, s*scaleX, -s*scaleY, c*scaleY);
    });
    if (command.copy) nodes.forEach((node, i) => {
      nodes[i] = withWeights(node, bind(points[i], node), true);
    });
    const output = { ...shape.data, nodes };
    if (command.copy && native) validateSplineShape(output);
    return command.copy ? set({ [slot]: [...array(layer[slot]), output] }) : put(output);
  }
  if (command.kind === 'reversePath') {
    if (points.some((p) => !['o', 'l', 'q', 'c', 'm', 'h', 'r', 'u'].includes(p.type[0]) || p.type.includes('X')))
      throw Error('Unsupported or locked path');
    const kinds: Record<string, string> = { l: 'LINE', q: 'QCURVE', c: 'CURVE', m: 'MOVE' };
    const indices = points.map((_, i) => i).filter((i) => !handle(i));
    if (!indices.length) throw Error('Missing on-curve node');
    indices.forEach((i, j) => {
      const next = indices[(j + 1) % indices.length];
      const type = !shape.closed && j === indices.length - 1 ? points[indices[0]].type[0] : points[next].type[0];
      const old = nodes[i];
      nodes[i] = Array.isArray(old)
        ? [old[0], old[1], type + points[i].type.slice(1), ...old.slice(3)]
        : String(old).replace(/\b(LINE|QCURVE|CURVE|MOVE)\b/, kinds[type]);
    });
    if (native) {
      // Direction belongs to a knot, tension belongs to the incoming edge.
      const settings = indices.map(i => knotSettings(nodes[i]));
      indices.forEach((i,j)=>{
        const tension = settings[(j+1)%settings.length].tension;
        nodes[i] = setKnot(transformKnot(nodes[i],-1,0,0,-1),{tension:tension??null});
      });
    }
    const origins = points.map((_, i) => i).reverse();
    if (shape.closed) origins.push(...origins.splice(0, nodes.length - indices[indices.length - 1]));
    return put({ ...shape.data, nodes: origins.map(i => nodes[i]) }, origins, true);
  }
  if (command.kind === 'splitSegment' || command.kind === 'curveSegment') {
    // Glyphs names an edge by its end node. Follow it backwards across the
    // seam of a closed path, leaving all existing per-node metadata in place.
    const end = command.index;
    const type = points[end]?.type[0];
    const degree = ({ l: 1, q: 2, c: 3, u: 4 } as Record<string, number>)[type];
    if (
      !degree ||
      !Number.isInteger(end) ||
      end < 0 ||
      end >= points.length ||
      points.length < degree ||
      (!shape.closed && end < degree)
    )
      throw Error('Select a segment endpoint');
    const indices = Array.from({ length: degree + 1 }, (_, i) => wrap(end - degree + i));
    if (indices.some((j, i) => handle(j) !== (i > 0 && i < degree) || points[j].type.includes('X'))) {
      throw Error('Unsupported or locked segment');
    }
    let row = indices.map((i) => bind(points[i], nodes[i]));
    if (command.kind === 'curveSegment') {
      if (degree !== 1) throw Error('Select a straight segment');
      const [a, b] = row;
      const at = (t: number) => {
        const p = interpolate(a, b, t);
        return withWeights(pathNode(p, 'o'), p);
      };
      const old = nodes[end];
      nodes[end] = Array.isArray(old)
        ? [old[0], old[1], 'c' + String(old[2]).slice(1), ...old.slice(3)]
        : String(old).replace(/^(\s*\S+\s+\S+\s+)LINE/, '$1CURVE');
      nodes.splice(end, 0, at(1 / 3), at(2 / 3));
    } else {
      // De Casteljau at t=1/2 gives two curves with precisely the same trace.
      const right: BoundPoint[] = [];
      for (let i = 1; i <= degree; i++) {
        row = row.slice(1).map((p, j) => interpolate(row[j], p, 0.5));
        if (i < degree) {
          move(indices[i], row[0].x, row[0].y);
          nodes[indices[i]] = withWeights(nodes[indices[i]], row[0]);
          right.unshift(row[row.length - 1]);
        }
      }
      const { x, y } = row[0];
      const middle = current
        ? [x, y, degree === 1 ? 'l' : type + 's']
        : x + ' ' + y + ' ' + (degree === 1 ? 'LINE' : degree === 2 ? 'QCURVE SMOOTH' : 'CURVE SMOOTH');
      nodes.splice(end, 0, withWeights(middle, row[0]), ...right.map((p) => withWeights(pathNode(p, 'o'), p)));
    }
    const origins: (number | null)[] = points.map((_, i) => i);
    origins.splice(end, 0, ...Array(nodes.length - points.length).fill(null));
    return put({ ...shape.data, nodes }, origins);
  }
  if (command.kind === 'openPath') {
    if (points[0]?.type[0] !== 'l' || handle(nodes.length - 1)) throw Error('Open the path at a straight segment');
    return put({ ...shape.data, closed: 0 }, points.map((_, i) => i));
  }
  if (command.kind === 'moveNode') {
    const i = command.index,
      { x, y } = command.at,
      node = points[i];
    move(i, x, y);
    for (const step of [-1, 1]) {
      const j = wrap(i + step),
        p = points[j];
      if (!p) continue;
      if (!handle(i) && handle(j)) {
        move(j, p.x + x - node.x, p.y + y - node.y);
      } else if (handle(i) && p.type.includes('s')) {
        const k = wrap(i + 2 * step),
          other = points[k],
          length = Math.hypot(x - p.x, y - p.y);
        if (!handle(k) || !length || k === i) continue;
        const ratio = Math.hypot(other.x - p.x, other.y - p.y) / length;
        move(k, p.x - (x - p.x) * ratio, p.y - (y - p.y) * ratio);
      }
    }
  } else if (command.kind === 'smooth') {
    const i = command.index,
      old = nodes[i],
      p = points[i];
    if (!p || p.type.includes('X') || handle(i)) throw Error('Select an unlocked on-curve node');
    const on = !p.type.includes('s');
    const a = points[wrap(i - 1)],
      b = points[wrap(i + 1)];
    if (on && a && b && handle(wrap(i - 1)) && handle(wrap(i + 1))) {
      const length = Math.hypot(a.x - p.x, a.y - p.y);
      if (length) {
        const scale = Math.hypot(b.x - p.x, b.y - p.y) / length;
        move(wrap(i + 1), p.x - (a.x - p.x) * scale, p.y - (a.y - p.y) * scale);
      }
    }
    nodes[i] = Array.isArray(old)
      ? [old[0], old[1], p.type[0] + (on ? 's' : '') + p.type.slice(1).replace(/[st]/g, ''), ...old.slice(3)]
      : String(old).replace(/^(\s*\S+\s+\S+\s+\S+)(?:\s+SMOOTH)?/, (_, start) => start + (on ? ' SMOOTH' : ''));
  } else if (command.kind === 'removeNode') {
    const i = command.index;
    if (!points[i] || handle(i)) throw Error('Select an on-curve node');
    const removed = new Set([i]);
    for (const step of [-1, 1]) {
      let j = wrap(i + step);
      while (handle(j) && !removed.has(j)) {
        removed.add(j);
        j = wrap(j + step);
      }
      if (step === 1 && points[j] && !removed.has(j)) {
        if (points[j].type.includes('X')) throw Error('Locked node');
        const old = nodes[j];
        if (native && /^[hr]/.test(points[j].type) && (shape.closed || i>0)) continue;
        nodes[j] = Array.isArray(old)
          ? [old[0], old[1], 'l' + points[j].type.slice(1), ...old.slice(3)]
          : String(old).replace(/^(\s*\S+\s+\S+\s+)\S+(?:\s+SMOOTH)?/, '$1LINE');
      }
    }
    if ([...removed].some((j) => points[j].type.includes('X'))) throw Error('Locked node');
    const origins = points.map((_, j) => j).filter(j => !removed.has(j));
    const rest = origins.map(j => nodes[j]);
    return rest.length ? put({ ...shape.data, nodes: rest, closed: Number(shape.closed && rest.length > 1) }, origins) : put();
  } else if (command.kind === 'close') {
    if (nodes.length < 2) throw Error('Incomplete path');
    return put({ ...shape.data, closed: 1 });
  } else {
    if (shape.closed) throw Error('Path is closed');
    if (command.cubic) {
      const from = shape.nodes[nodes.length - 1];
      if (!from) throw Error('Missing start point');
      nodes.push(
        pathNode({ x: (from.x + command.at.x) / 2, y: from.y }, 'o'),
        pathNode({ x: (from.x + command.at.x) / 2, y: command.at.y }, 'o'),
      );
    }
    nodes.push(pathNode(command.at, command.cubic ? 'c' : 'l'));
  }
  return put({ ...shape.data, nodes });
}
