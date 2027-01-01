import { array, object, records, type Dictionary, type DataValue } from './plist.js';
import { indexFont, readLayer, modern } from './document.js';
import { enabled, localAxes } from './smart.js';
import { editProduction, fontProduction } from './production.js';
import { decompose } from './geometry.js';
import { inkOf, expandInk } from './ink.js';
import { cubicPathChange } from './splines.js';
import { referencedContours, remapLayerHints, type PathChange } from './hintBindings.js';
import { contextPairs } from './studio.js';

const dict = (v: unknown): Dictionary => (object(v) ? v : {});
export function normalizedColor(value: DataValue) {
  const v = array(value).map(Number);
  if (v.length === 2) v.splice(0, 1, v[0], v[0], v[0]);
  if (v.length !== 4 || v.some((x) => x < 0 || x > 1 || !Number.isFinite(x)))
    throw Error('Use normalized RGB or gray with alpha');
  return (
    '#' +
    v
      .map((x) =>
        Math.round(x * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
export class SourceProblem extends Error {
  constructor(
    message: string,
    readonly glyph?: number,
    readonly layer?: number,
  ) {
    super(message);
  }
}

function contextFeature(font: Dictionary, master?: string) {
  const keys = Object.keys(dict(font.kerningContext));
  if (!keys.length) return font;
  const ids = master ? [master] : records(font.fontMaster).map((m) => String(m.id));
  const names = indexFont(font);
  const rules = ids.map((id) =>
    contextPairs(font, id)
      .map(({ context, value }) => {
        const words = context.split(/\s+/);
        if (
          words.length < 2 ||
          words.filter((w) => w.endsWith("'")).length !== 1 ||
          !Number.isInteger(value) ||
          Math.abs(value) > 32767 ||
          !words.every((w) => /^[\w.]+'?$/.test(w) && names.has(w.replace("'", '')))
        )
          throw Error('Unsupported kerning context · ' + context);
        return 'pos ' + words.map((w) => '\\' + w + (w.endsWith("'") ? ' ' + value : '')).join(' ') + ';';
      })
      .join('\n'),
  );
  if (rules.some((s) => s !== rules[0]))
    throw Error('Variable contextual kerning requires matching values. Export a single master.');
  if (!rules[0]) return font;
  const features = records(font.features).slice();
  // A separate lookup avoids mixing contextual and pair positioning in one lookup.
  const code = 'lookup UFContext {\n' + rules[0] + '\n} UFContext;';
  const i = features.findIndex((f) => f.tag === 'kern' && !f.disabled);
  if (i >= 0) features[i] = { ...features[i], code: String(features[i].code ?? '') + '\n' + code };
  else features.push({ tag: 'kern', code: '# Automatic Code\n' + code });
  return { ...font, features };
}

// Project only at the build boundary. A source save always serializes
// the editable native tree, including disabled layers and construction data.
export function projectFont(font: Dictionary, master?: string): Dictionary {
  if (!modern(font)) return font;
  const v4 = Number(font['.formatVersion']) === 4;
  const masters = records(font.fontMaster).filter(enabled),
    ids = new Set(masters.map((m) => m.id));
  const names = indexFont(font),
    original = records(font.glyphs);
  const smart = new Set(original.filter((g) => localAxes(g).length).map((g) => g.glyphname));
  const palette = records(font.customParameters).find((p) => p.name === 'Color Palettes');
  const palettes = records(dict(palette?.value).palettes).map((p) => array(p.colors).map(normalizedColor));
  if (
    !v4 &&
    !palette &&
    !font.kerningContext &&
    !smart.size &&
    masters.length === records(font.fontMaster).length &&
    !original.some((g) =>
      records(g.layers).some(
        (l) => !enabled(l) || records(l.shapes).some((s) => s.ufInk || s.piece || s.smartComponentValues),
      ),
    )
  )
    return font;
  const generated: Dictionary[] = [],
    colors = fontProduction(font).colors.slice();
  const glyphs = original.map((g, gi) => {
    const group = records(g.layers),
      local = smart.has(g.glyphname);
    const paints = new Map<DataValue, { index: number; l: Dictionary }[]>();
    const layers: Dictionary[] = [];
    group.forEach((l, li) => {
      const id = l.associatedMasterId ?? l.layerId,
        attr = dict(l.attr);
      if (!enabled(l) || !ids.has(id)) return;
      if (
        master &&
        master !== id &&
        attr.colorPalette == null &&
        !local &&
        !records(l.shapes).some((s) => array(s.nodes).some((row) => /^[hr]/.test(String(array(row)[2]))))
      ) {
        layers.push(l);
        return;
      }
      if (
        local &&
        l.associatedMasterId &&
        l.associatedMasterId !== l.layerId &&
        (l.partSelection || array(attr.coordinates).length)
      )
        return;
      const fail = (msg: string): never => {
        throw new SourceProblem(g.glyphname + ' · ' + l.layerId + ' · ' + msg, gi, li);
      };
      let output = { ...l };
      const changes: PathChange[] = [];
      if (local) {
        delete output.partSelection;
        const next = { ...attr };
        delete next.coordinates;
        output.attr = next;
      }
      if (Array.isArray(l.shapes)) {
        output.shapes = readLayer(l).shapes.flatMap((s, si): Dictionary[] => {
          const a = dict(s.data.attr);
          try {
            if (
              s.kind === 'other' ||
              (v4 &&
                (a.mask ||
                  a.clip ||
                  a.gradient ||
                  a.fillGradient ||
                  a.fillColor ||
                  a.strokeColor ||
                  a.strokeWidth ||
                  a.strokeGradient ||
                  a.compositing ||
                  a.reversePaths ||
                  a.shadow ||
                  a.shadowIn ||
                  Number(a.opacity ?? 1) !== 1 ||
                  s.data.shapes))
            )
              throw Error('Unsupported group, mask or paint. Save source to preserve it.');
            if (
              s.kind === 'component' &&
              (smart.has(s.ref) ||
                s.data.piece ||
                s.data.smartComponentValues ||
                s.data.masterId ||
                Number(s.data.traverseAnchors ?? 1) === 0)
            ) {
              return records(decompose(font, { ...l, shapes: [s.data] }, s).shapes);
            }
            if (s.kind === 'path') {
              if (s.nodes.some((n) => /^u/.test(n.type))) throw Error('Convert quartic splines before building');
              if (array(s.data.nodes).some((n) => dict(array(n)[3]).hoi))
                throw Error('Higher-order interpolation requires source export');
              const ink = inkOf(s.data);
              if (ink) {
                if (referencedContours(l).has(s.data)) throw Error('Contour has indexed hints');
                return expandInk(s, ink);
              }
              if (s.nodes.some((n) => /^[hr]/.test(n.type))) {
                // Pinning a tangent in just one master must not change point counts.
                const change = cubicPathChange(s, !master && masters.length > 1);
                changes.push(change);
                return [change.after];
              }
            }
            return [s.data];
          } catch (e) {
            return fail('Shape ' + (si + 1) + ' · ' + String(e));
          }
        });
        try {
          output = remapLayerHints(l, output, changes);
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
      }
      if (v4 && attr.colorPalette != null) {
        const index = Number(attr.colorPalette);
        if (!Number.isInteger(index) || index < 0 || !palettes.length) fail('Missing color palette');
        const list = paints.get(id) ?? [];
        list.push({ index, l: output });
        paints.set(id, list);
      } else layers.push(output);
    });
    if (paints.size) {
      const first = paints.get(masters[0].id);
      if (!first || masters.some((m) => paints.get(m.id)?.length !== first.length))
        throw new SourceProblem('Color layers must match across masters', gi);
      colors.push({
        glyph: String(g.glyphname),
        layers: first.map(({ index }, i) => {
          const glyph = g.glyphname + '.ufColor' + i;
          if (names.has(glyph)) throw new SourceProblem('Color glyph already exists · ' + glyph, gi);
          generated.push({
            glyphname: glyph,
            layers: masters.map((m) => {
              const p = paints.get(m.id)![i];
              if (p.index !== index) throw new SourceProblem('Color indices must match', gi);
              return {
                layerId: m.id,
                shapes: array(p.l.shapes),
                ...(p.l.hints != null ? { hints: p.l.hints } : {}),
                width: p.l.width ?? layers.find((t) => t.layerId === m.id)?.width ?? 0,
              };
            }),
          });
          return { index, glyph };
        }),
      });
    }
    const next: Dictionary = { ...g, layers };
    if (local) {
      delete next.partsSettings;
      delete next.axes;
    }
    return next;
  });
  let result: Dictionary = { ...font, fontMaster: masters, glyphs: glyphs.concat(generated) };
  if (v4) result['.formatVersion'] = 3;
  if (palettes.length) {
    if (fontProduction(font).palettes.length) throw Error('Two sets of color palettes');
    result.customParameters = records(font.customParameters).filter((p) => p !== palette);
    result = editProduction(result, { palettes, colors });
  }
  result = contextFeature(result, master);
  delete result.kerningContext;
  return result;
}
