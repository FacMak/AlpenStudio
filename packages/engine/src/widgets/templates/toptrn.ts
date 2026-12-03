/**
 * Telemetry Overlay pattern (.toptrn, plain JSON, seen with app version 1.11.7) -> AlpenStudio widgets.
 * Read-only. Telemetry Overlay's file format is undocumented/proprietary: mapping is best-effort and every
 * gauge/field gets a fidelity note. Its .toproj project files and the app's encrypted config were NOT used.
 */
import type { TemplateWidget as WidgetInput } from './types.ts';
import type { ImportReport } from './aep.ts';

type RGB = number[];
interface ToGauge {
  id: string; type: string;
  interpretation?: { values?: string[]; smoothing?: number; interpolate?: boolean; type?: string | null };
  visual?: {
    name?: string; position?: [number, number]; size?: number; hidden?: boolean;
    colors?: Record<string, RGB>; units?: { key?: string; unit?: string };
    shape?: { angle?: number; coverage?: number; reverse?: boolean; shape?: string; rotate?: number };
    text?: { decimals?: number; size?: number }; labels?: { number?: number };
    max?: { set?: boolean; value?: number }; path?: { width?: number };
  };
}
interface ToPattern { version?: string; project?: { colors?: Record<string, RGB>; drawers?: { color?: number[] }; shadow?: number }; gauges?: ToGauge[]; sync?: unknown }

const hex = (c: RGB | undefined, alpha?: number): string | undefined => {
  if (!c || c.length < 3) return undefined;
  const h = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
  const a = alpha ?? (c.length >= 4 ? c[3]! : 1);
  return `#${h(c[0]!)}${h(c[1]!)}${h(c[2]!)}${a < 1 ? h(a * 255) : ''}`;
};

const VALUE_MAP: Record<string, { stream: string; component?: number }> = {
  '2D Speed': { stream: 'speed' }, '3D Speed': { stream: 'speed3d' }, Speed: { stream: 'speed' },
  Altitude: { stream: 'altitude' }, Elevation: { stream: 'altitude' }, 'Heart Rate': { stream: 'heart_rate' }, Cadence: { stream: 'cadence' },
  Latitude: { stream: 'position', component: 0 }, Longitude: { stream: 'position', component: 1 }, Distance: { stream: 'distance' },
  'Acceleration X': { stream: 'accl', component: 0 }, 'Acceleration Y': { stream: 'accl', component: 1 }, Temperature: { stream: 'temperature' },
};
const UNIT_MAP: Record<string, string> = { 'km/h': 'km/h', mph: 'mph', kn: 'kn', knots: 'kn', 'm/s': 'm/s', m: 'm', ft: 'ft', bpm: 'bpm', G: 'g', g: 'g' };

/** Telemetry Overlay gauge type -> AlpenStudio type (best effort) */
const TYPE_MAP: Record<string, WidgetInput['type']> = {
  Speedometer: 'speed_gauge', 'GPS Path': 'minimap', Map: 'minimap', Graph: 'altitude_graph', 'Line Graph': 'altitude_graph',
  Value: 'digital', Text: 'digital', 'Big Number': 'digital', 'Heart Rate': 'heart_rate', 'G-Force': 'gforce', 'Bar': 'progress',
};

export function toptrnToWidgets(json: string, sourceName: string): ImportReport {
  const rep: ImportReport = { source: sourceName, widgets: [], mapped: [], approximated: [], notImported: [] };
  let p: ToPattern;
  try { p = JSON.parse(json) as ToPattern; } catch (e) { rep.notImported.push(`not JSON: ${(e as Error).message}`); return rep; }
  rep.mapped.push(`Telemetry Overlay pattern version ${p.version ?? '?'}`);
  const pc = p.project?.colors ?? {};
  const drawerAlpha = p.project?.drawers?.color?.[3] ?? 0.5;
  for (const g of p.gauges ?? []) {
    const v = g.visual ?? {};
    const type = TYPE_MAP[g.type];
    const label = `${g.type} "${v.name ?? g.id}"`;
    if (!type) { rep.notImported.push(`${label}: unknown gauge type (kept only in report)`); continue; }
    if (v.hidden) { rep.notImported.push(`${label}: hidden in source -> skipped`); continue; }
    const colors = { ...pc, ...(v.colors ?? {}) };
    const vals = g.interpretation?.values ?? [];
    const vm = VALUE_MAP[vals[0] ?? ''];
    const unit = UNIT_MAP[v.units?.unit ?? ''];
    // position: TO stores normalized [x,y] of the gauge (we assume centre); size is a relative scale factor
    const pos = v.position ?? [0.5, 0.5];
    const size = Math.min(1, Math.max(0.03, (v.size ?? 2) * 0.1));
    rep.approximated.push(`${label}: position [${pos.map((n) => n.toFixed(3))}] taken as gauge centre; size ${v.size} x 0.1 -> ${size.toFixed(2)} of short edge (TO size unit undocumented)`);
    const style = { color: hex(colors.text) ?? '#ffffff', accent: hex(colors.gauge) ?? '#e63c2e', background: hex(colors.back, drawerAlpha) ?? '#00000080', shadow: p.project?.shadow ?? 0.5 };
    const smoothing = g.interpretation?.smoothing ?? 0;
    if (smoothing) rep.approximated.push(`${label}: smoothing ${smoothing} (TO unit unknown) -> ${smoothing} s`);
    const binding = vm ? { stream: vm.stream, component: vm.component ?? 0, unit: unit as never, smoothingS: Math.min(30, smoothing), decimals: Math.min(4, v.text?.decimals ?? 0) } : undefined;
    if (vals.length && !vm && type !== 'minimap') rep.notImported.push(`${label}: value "${vals.join(',')}" has no AlpenStudio stream mapping`);
    const layout = { anchor: 'center' as const, x: pos[0], y: pos[1], size, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } };
    const base = { schemaVersion: 1 as const, id: `to_${g.id.replace(/\W+/g, '_').toLowerCase()}`, name: v.name ?? g.id, style, layout };
    if (type === 'speed_gauge') {
      const cov = Math.min(360, Math.max(10, v.shape?.coverage ?? 270));
      const angle = v.shape?.angle ?? 0;
      const max = v.max?.set ? v.max.value ?? 100 : 100;
      if (!v.max?.set) rep.approximated.push(`${label}: TO auto-max (from data) not supported -> max=100 ${unit ?? ''} (adjust)`);
      if (v.shape?.reverse) rep.notImported.push(`${label}: reversed gauge direction not supported`);
      rep.widgets.push({ ...base, type, binding, props: { min: 0, max, sweepDeg: cov, startDeg: -90 + angle - cov / 2, majorTicks: Math.max(1, (v.labels?.number ?? 6) - 1), minorTicks: 1 } });
      rep.mapped.push(`${label} -> speed_gauge (coverage ${cov}°, angle ${angle}°, unit ${unit}, labels ${v.labels?.number})`);
    } else if (type === 'minimap') {
      const sh = v.shape?.shape === 'square' ? 'square' : 'round';
      if (v.shape && (v.shape as { map?: string }).map && (v.shape as { map?: string }).map !== 'none') rep.notImported.push(`${label}: background map tiles not imported`);
      rep.widgets.push({ ...base, type, props: { shape: sh, trackWidthRel: Math.min(0.1, Math.max(0.002, (v.path?.width ?? 3) * 0.006)) } });
      rep.mapped.push(`${label} -> minimap (${sh}, completed/remaining path, marker)`);
    } else {
      rep.widgets.push({ ...base, type, binding } as WidgetInput);
      rep.mapped.push(`${label} -> ${type}`);
    }
    rep.notImported.push(`${label}: ticks/labels/fonts/drawer styling are approximated by AlpenStudio's own renderer, not pixel-identical`);
  }
  if (p.sync) rep.notImported.push('sync block (video<->data offsets) ignored – AlpenStudio uses its own sync model (PoC 3)');
  return rep;
}
