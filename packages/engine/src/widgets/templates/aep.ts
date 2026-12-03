/**
 * Read-only After Effects (.aep) template inspector -> AlpenStudio widget proposals.
 *
 * What we can reliably read from the undocumented RIFX structure (verified on AE 26.x project):
 *  - folder/comp names, comp size + fps (cdta), layer names, effect-control names + static values (cdat),
 *    expression source text (Utf8 inside tdbs), layer position/scale (static values only).
 * What we CANNOT import (by design, spec rule 8): shape-layer geometry, keyframed/animated values,
 * expression *behaviour* (we only pattern-match it), fonts/text styling, blend modes, effects rendering,
 * pre-comp nesting semantics. The result is a *proposal* with an explicit fidelity report.
 */
import { parseRifx, type RifxChunk } from './rifx.ts';
import type { TemplateWidget as WidgetInput } from './types.ts';

export interface AepEffect { layer: string; comp: string; name: string; matchName: string; values: number[]; expression?: string }
export interface AepLayer { comp: string; name: string; position?: number[]; scale?: number[]; anchor?: number[]; expressions: string[] }
export interface AepComp { name: string; width: number; height: number; fps: number }
export interface AepInspection {
  comps: AepComp[];
  folders: string[];
  layers: AepLayer[];
  effects: AepEffect[];
  expressions: number;
  dataSources: string[]; // e.g. mgJSON footage referenced by expressions
  streamHints: string[];
}

const textOfNamed = (buf: Buffer, c: RifxChunk): string | undefined => {
  // tdsn / fnam chunks wrap a nested Utf8 chunk
  if (c.size < 8) return undefined;
  const id = buf.toString('latin1', c.offset + 8, c.offset + 12);
  if (id !== 'Utf8') return undefined;
  const n = buf.readUInt32BE(c.offset + 12);
  return buf.toString('utf8', c.offset + 16, c.offset + 16 + n);
};
const tdmn = (buf: Buffer, c: RifxChunk) => buf.toString('latin1', c.offset + 8, c.offset + 8 + c.size).replace(/\0.*$/s, '');
const cdat = (buf: Buffer, c: RifxChunk) => Array.from({ length: Math.floor(c.size / 8) }, (_, i) => buf.readDoubleBE(c.offset + 8 + i * 8));

/** property value (first cdat) + expression of a tdbs list */
function propOf(buf: Buffer, list: RifxChunk | undefined): { values: number[]; expression?: string } {
  if (!list?.children) return { values: [] };
  const cd = list.children.find((x) => x.id === 'cdat');
  const ex = list.children.find((x) => x.id === 'Utf8')?.text;
  return { values: cd ? cdat(buf, cd) : [], expression: ex };
}

/** children pairs: tdmn(matchName) followed by its LIST */
function namedProps(buf: Buffer, list: RifxChunk): { match: string; list?: RifxChunk }[] {
  const out: { match: string; list?: RifxChunk }[] = [];
  const ch = list.children ?? [];
  for (let i = 0; i < ch.length; i++) {
    if (ch[i]!.id !== 'tdmn') continue;
    const nxt = ch[i + 1];
    out.push({ match: tdmn(buf, ch[i]!), list: nxt?.id === 'LIST' ? nxt : undefined });
  }
  return out;
}

export function inspectAep(buf: Buffer): AepInspection {
  const root = parseRifx(buf);
  const res: AepInspection = { comps: [], folders: [], layers: [], effects: [], expressions: 0, dataSources: [], streamHints: [] };
  const walkItems = (c: RifxChunk) => {
    for (const ch of c.children ?? []) {
      if (ch.listType === 'Item') {
        const name = ch.children?.find((x) => x.text !== undefined)?.text ?? '';
        const idta = ch.children?.find((x) => x.id === 'idta');
        const type = idta ? buf.readUInt16BE(idta.offset + 8) : -1;
        if (type === 1 && name) res.folders.push(name);
        if (type === 4) {
          const cd = ch.children!.find((x) => x.id === 'cdta');
          let width = 0, height = 0, fps = 0;
          if (cd && cd.size >= 144) {
            width = buf.readUInt16BE(cd.offset + 8 + 140); height = buf.readUInt16BE(cd.offset + 8 + 142);
            const div = buf.readUInt32BE(cd.offset + 8 + 4), base = buf.readUInt32BE(cd.offset + 8 + 8);
            fps = div ? +(base / div).toFixed(3) : 0;
          }
          res.comps.push({ name, width, height, fps });
          for (const l of ch.children!.filter((x) => x.listType === 'Layr')) readLayer(l, name);
        }
      }
      if (ch.children) walkItems(ch);
    }
  };
  const readLayer = (l: RifxChunk, comp: string) => {
    const lname = l.children?.find((x) => x.text !== undefined)?.text ?? '';
    const layer: AepLayer = { comp, name: lname, expressions: [] };
    const top = l.children?.find((x) => x.listType === 'tdgp');
    if (top) {
      for (const p of namedProps(buf, top)) {
        if (p.match === 'ADBE Transform Group' && p.list) {
          for (const tp of namedProps(buf, p.list)) {
            if (tp.match === 'ADBE Position') layer.position = propOf(buf, tp.list).values.slice(0, 3);
            if (tp.match === 'ADBE Scale') layer.scale = propOf(buf, tp.list).values.slice(0, 3); // stored as factor (1 = 100 %)
            if (tp.match === 'ADBE Anchor Point') layer.anchor = propOf(buf, tp.list).values.slice(0, 3);
          }
        }
        if (p.match === 'ADBE Effect Parade' && p.list) {
          const eff = namedProps(buf, p.list);
          for (const e of eff) {
            if (!e.list || e.list.listType !== 'sspc') continue;
            const grp = e.list.children?.find((x) => x.listType === 'tdgp');
            if (!grp) continue;
            const tdsn = grp.children?.find((x) => x.id === 'tdsn');
            const ename = tdsn ? textOfNamed(buf, tdsn) ?? '' : '';
            const params = namedProps(buf, grp).filter((x) => x.list?.listType === 'tdbs');
            // param -0001 holds the value for single-value expression controls
            const main = params.find((x) => x.match.endsWith('-0001')) ?? params[0];
            const pv = propOf(buf, main?.list);
            res.effects.push({ layer: lname, comp, name: ename, matchName: e.match, values: pv.values, expression: pv.expression });
          }
        }
      }
    }
    // all expressions anywhere in the layer
    const rec = (c: RifxChunk) => { for (const x of c.children ?? []) { if (x.id === 'Utf8' && x !== l.children?.[1] && x.text && /[;()=]/.test(x.text)) layer.expressions.push(x.text); if (x.children) rec(x); } };
    rec(l);
    res.expressions += layer.expressions.length;
    res.layers.push(layer);
  };
  walkItems(root);
  const allExpr = res.layers.flatMap((l) => l.expressions).join('\n');
  res.dataSources = [...new Set([...allExpr.matchAll(/footage\("([^"]+)"\)/g)].map((m) => m[1]!))];
  const hints: string[] = [];
  if (/speed/i.test(allExpr)) hints.push('speed');
  if (/threeDCheck|3D Speed/.test(allExpr)) hints.push('speed3d');
  if (/acceleration|accIndex/.test(allExpr)) hints.push('accl');
  if (/mgJSON/i.test(allExpr)) hints.push('mgjson');
  res.streamHints = hints;
  return res;
}

export interface ImportReport { source: string; widgets: WidgetInput[]; mapped: string[]; approximated: string[]; notImported: string[] }

/** Map a recognised GoPro-Telemetry-Extractor style speed-gauge template to an AlpenStudio speed_gauge. */
export function aepToWidgets(ins: AepInspection, sourceName: string): ImportReport {
  const rep: ImportReport = { source: sourceName, widgets: [], mapped: [], approximated: [], notImported: [] };
  const eff = (n: string) => ins.effects.find((e) => e.name === n);
  const num = (n: string, d: number) => { const e = eff(n); return e && e.values.length ? e.values[0]! : d; };
  const isGauge = !!(eff('Maximum Speed') && eff('Gauge Angle'));
  if (!isGauge) {
    rep.notImported.push('no known gauge pattern recognised (needs Control layer with "Maximum Speed"/"Gauge Angle")');
    return rep;
  }
  const gaugeComp = eff('Maximum Speed')!.comp;
  const comp = ins.comps.find((c) => c.name === gaugeComp);
  const imperial = num('Imperial', 0) >= 0.5, nautical = num('Nautical', 0) >= 0.5, threeD = num('3D Speed', 0) >= 0.5;
  const sweep = Math.min(360, Math.max(10, num('Gauge Angle', 270)));
  const base = num('Base Angle', 0);
  const labels = Math.round(num('Labels', 6));
  const smoothingFrames = num('Smoothing', 0);
  // placement: follow the nesting chain gaugeComp -> ... -> outermost comp. AE stores pre-comp layers without
  // a name (name = source); we can't resolve source ids, so per comp we take the unnamed layer with a static
  // position (heuristic, flagged). Transform: p_parent = pos + scale * (p_child - anchor).
  const chain: { comp: AepComp; layer: AepLayer }[] = [];
  let inner = gaugeComp;
  for (let guard = 0; guard < 8; guard++) {
    const parent = ins.comps.find((c) => c.name !== inner && !chain.some((x) => x.comp.name === c.name) && ins.layers.some((l) => l.comp === c.name && l.name === '' && l.position));
    if (!parent) break;
    chain.push({ comp: parent, layer: ins.layers.find((l) => l.comp === parent.name && l.name === '' && l.position)! });
    inner = parent.name;
  }
  // gauge centre in gauge comp = Control layer position (pivot of needle/ticks); radius ~ Tick Distance * Control scale
  const control = ins.layers.find((l) => l.comp === gaugeComp && l.name === 'Control');
  let px = control?.position?.[0] ?? (comp?.width ?? 0) / 2, py = control?.position?.[1] ?? (comp?.height ?? 0) / 2;
  let radius = num('Tick Distance', 400) * (control?.scale?.[0] ?? 1);
  let innerSize = comp ? [comp.width, comp.height] : [1920, 1080];
  for (const { comp: c, layer } of chain) {
    const k = layer.scale?.[0] ?? 1;
    const an = layer.anchor ?? [innerSize[0]! / 2, innerSize[1]! / 2];
    px = layer.position![0]! + k * (px - an[0]!); py = layer.position![1]! + k * (py - an[1]!); radius *= k;
    innerSize = [c.width, c.height];
  }
  const host = chain.at(-1)?.comp ?? comp;
  let x = 0, y = 1, anchor: 'center' | 'bottom-left' = 'bottom-left', sizeRel = 0.34;
  if (host && host.width > 0) {
    x = Math.min(1, Math.max(0, px / host.width)); y = Math.min(1, Math.max(0, py / host.height)); anchor = 'center';
    sizeRel = Math.min(1, Math.max(0.05, (2 * radius) / Math.min(host.width, host.height)));
    rep.approximated.push(`placement via nesting chain ${[gaugeComp, ...chain.map((c) => c.comp.name)].join(' -> ')} (pre-comp layer resolution heuristic): gauge pivot at ${px.toFixed(0)},${py.toFixed(0)} in ${host.width}x${host.height} -> x=${x.toFixed(3)} y=${y.toFixed(3)}${px < 0 || py > host.height ? ' (pivot outside frame, clamped)' : ''}`);
    rep.approximated.push(`size from Tick Distance x scale chain: radius ${radius.toFixed(0)} px -> ${sizeRel.toFixed(3)} of short edge`);
  } else rep.approximated.push('placement: no static layer position found -> bottom-left default');
  const smoothingFramesFps = comp?.fps ?? 25;
  const unit = nautical ? 'kn' : imperial ? 'mph' : 'km/h';
  const smoothingS = smoothingFrames / smoothingFramesFps;
  rep.mapped.push(`Maximum Speed=${num('Maximum Speed', 100)} -> props.max`, `Gauge Angle=${sweep} -> sweepDeg`, `Base Angle=${base} -> startDeg`, `Labels=${labels} -> majorTicks=${labels - 1}`,
    `Imperial/Nautical=${+imperial}/${+nautical} -> unit ${unit}`, `3D Speed=${+threeD} -> stream ${threeD ? 'speed3d' : 'speed'}`, `Smoothing=${smoothingFrames} (frames @${comp?.fps}) -> smoothingS=${smoothingS.toFixed(3)}`);
  rep.widgets.push({
    schemaVersion: 1, id: 'aep_speed_gauge', name: `Speed (from ${sourceName})`, type: 'speed_gauge',
    binding: { stream: threeD ? 'speed3d' : 'speed', unit, smoothingS: Math.min(30, smoothingS) },
    props: { min: 0, max: num('Maximum Speed', 100), sweepDeg: sweep, startDeg: -90 + base - sweep / 2, majorTicks: Math.max(1, labels - 1), minorTicks: 1, showNeedle: true },
    layout: { anchor, x, y, size: +sizeRel.toFixed(3), clamp: false, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } },
  });
  rep.notImported.push(
    'shape-layer geometry of needle/ticks (AlpenStudio draws its own gauge; colours/needle width not 1:1)',
    `colour controls (Gauge/Text/Tick Color) – ${ins.effects.filter((e) => /Color/.test(e.name)).length} found, values are expression-linked, not mapped`,
    `${ins.expressions} expressions are NOT executed; their meaning was pattern-matched only`,
    `data source: ${ins.dataSources.join(', ') || 'none'} (mgJSON footage) – replaced by AlpenStudio telemetry binding`,
    'fonts, blend modes, motion blur, keyframed animation',
  );
  return rep;
}
