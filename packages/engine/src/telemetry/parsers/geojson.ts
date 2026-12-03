/**
 * GeoJSON parser. Time sources (in order): properties.coordTimes (togeojson),
 * properties.coordinateProperties.times, 4th coordinate (epoch s/ms), Point
 * properties.time/timestamp. Per-coordinate arrays in coordinateProperties
 * (heart, cad, ...) become streams. Everything else is kept as raw JSON.
 */
import { Q, newId, type RawRecord, type TelemetryEvent, type TelemetrySource } from '../model.ts';
import { interpolateMissingTimes, parseTime, rowsToStreams, type PointRow, type ScalarDef } from './common.ts';
import { classify } from './kml.ts';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const COORD_PROP_MAP: Record<string, ScalarDef> = {
  heart: { key: 'heart_rate', nativeKey: 'coordinateProperties.heart', unit: 'bpm' },
  heartRates: { key: 'heart_rate', nativeKey: 'coordinateProperties.heartRates', unit: 'bpm' },
  cad: { key: 'cadence', nativeKey: 'coordinateProperties.cad', unit: 'rpm' },
  speed: { key: 'speed', nativeKey: 'coordinateProperties.speed', unit: 'm/s' },
  atemp: { key: 'temperature', nativeKey: 'coordinateProperties.atemp', unit: '°C' },
};

function toMs(v: unknown): number {
  if (typeof v === 'number') return v > 1e11 ? v : v * 1000;
  if (typeof v === 'string') return parseTime(v);
  return NaN;
}

export function parseGeoJson(text: string, fileName = 'track.geojson'): TelemetrySource {
  const gj: Json = JSON.parse(text);
  const features: Json[] = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ type: 'Feature', properties: {}, geometry: gj }];
  const raw: RawRecord[] = [];
  const events: TelemetryEvent[] = [];
  const rows: PointRow[] = [];
  const defs = new Map<string, ScalarDef>();
  const warnings: string[] = [];
  const topExtra = Object.fromEntries(Object.entries(gj).filter(([k]) => !['type', 'features'].includes(k)));
  if (Object.keys(topExtra).length) raw.push({ path: '$', encoding: 'json', data: JSON.stringify(topExtra) });

  features.forEach((f, fi) => {
    const props = f.properties ?? {};
    const g = f.geometry;
    if (!g) return;
    const lines: number[][][] = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'Point' ? [[g.coordinates]] : g.type === 'MultiPoint' ? [g.coordinates] : [];
    if (!lines.length) {
      raw.push({ path: `features[${fi}]`, encoding: 'json', data: JSON.stringify(f) });
      return;
    }
    const cp = props.coordinateProperties ?? {};
    let times: unknown = props.coordTimes ?? cp.times ?? cp.coordTimes;
    const fRows: PointRow[] = [];
    lines.forEach((line, li) => {
      const tl: unknown[] | undefined = Array.isArray(times) ? (Array.isArray(times[0]) ? (times as unknown[][])[li] : li === 0 ? (times as unknown[]) : undefined) : undefined;
      line.forEach((c, ci) => {
        let t = tl ? toMs(tl[ci]) : NaN;
        if (!Number.isFinite(t) && c.length >= 4 && c[3]! > 1e9) t = toMs(c[3]);
        if (!Number.isFinite(t) && g.type === 'Point') t = toMs(props.time ?? props.timestamp ?? props.when);
        const r: PointRow = { t, lon: c[0]!, lat: c[1]!, alt: c[2] ?? NaN, q: Q.MEASURED, vals: {} };
        for (const [k, arr] of Object.entries(cp)) {
          if (k === 'times' || k === 'coordTimes' || !Array.isArray(arr)) continue;
          const def = COORD_PROP_MAP[k] ?? { key: `native.${k}`, nativeKey: `coordinateProperties.${k}`, unit: '' };
          const a = Array.isArray(arr[0]) ? (arr as unknown[][])[li] : li === 0 ? arr : undefined;
          const v = a?.[ci];
          if (typeof v === 'number') {
            defs.set(`${def.key}|${def.nativeKey}`, def);
            r.vals[`${def.key}|${def.nativeKey}`] = v;
          }
        }
        fRows.push(r);
      });
    });
    const begin = toMs(props.begin ?? props.start ?? props.startTime);
    const end = toMs(props.end ?? props.endTime);
    interpolateMissingTimes(fRows, begin, end);
    if (fRows.some((r) => !Number.isFinite(r.t))) warnings.push(`features[${fi}]: coordinates without time`);
    rows.push(...fRows);
    const restProps = Object.fromEntries(Object.entries(props).filter(([k]) => !['coordTimes', 'coordinateProperties'].includes(k)));
    const extraF = Object.fromEntries(Object.entries(f).filter(([k]) => !['type', 'properties', 'geometry'].includes(k)));
    if (Object.keys(extraF).length) raw.push({ path: `features[${fi}]/$`, encoding: 'json', data: JSON.stringify(extraF) });
    if (g.type !== 'Point') {
      const label = String(props.name ?? props.title ?? props.type ?? '');
      events.push({ id: newId('ev'), type: classify(`${label} ${props.kind ?? ''} ${props.activity ?? ''}`), startMs: fRows[0]?.t ?? NaN, endMs: fRows[fRows.length - 1]?.t ?? NaN, label, attrs: restProps, quality: fRows.some((r) => r.q === Q.MEASURED) ? Q.MEASURED : Q.ESTIMATED });
    } else if (Object.keys(restProps).length) raw.push({ path: `features[${fi}]/properties`, encoding: 'json', data: JSON.stringify(restProps), tMs: fRows[0]?.t });
  });
  const timed = rows.filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
  const untimed = rows.filter((r) => !Number.isFinite(r.t));
  if (untimed.length) raw.push({ path: 'untimedCoordinates', encoding: 'json', data: JSON.stringify(untimed.map((r) => [r.lon, r.lat, r.alt])) });
  return {
    id: newId('src'),
    kind: 'geojson',
    device: {},
    file: { name: fileName },
    clock: { kind: timed.length ? 'utc' : 'device-relative' },
    streams: rowsToStreams(timed, defs, 'geojson:coordinates'),
    events,
    raw,
    parser: { name: 'alpenstudio-geojson', version: '0.1.0', warnings },
    meta: { features: features.length, points: rows.length },
  };
}
