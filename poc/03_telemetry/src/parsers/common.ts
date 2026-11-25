/** Helpers shared by the point-based parsers (GPX, KML, GeoJSON, Slopes). */
import { Q, makeStream, type Stream } from '../model.ts';

export interface PointRow {
  t: number;
  lat: number;
  lon: number;
  alt: number;
  q: number;
  /** extra canonical/native scalar values by stream key */
  vals: Record<string, number>;
}

export interface ScalarDef {
  key: string;
  nativeKey: string;
  unit: string;
  component?: string;
}

/** Build position + scalar streams from rows (scalar streams only contain rows where the value exists). */
export function rowsToStreams(rows: PointRow[], defs: Map<string, ScalarDef>, positionNative: string): Stream[] {
  const streams: Stream[] = [];
  const withPos = rows.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
  if (withPos.length) {
    const v = new Float64Array(withPos.length * 3);
    withPos.forEach((r, i) => {
      v[i * 3] = r.lat;
      v[i * 3 + 1] = r.lon;
      v[i * 3 + 2] = r.alt;
    });
    streams.push(makeStream({ key: 'position', nativeKey: positionNative, kind: 'geo', components: ['lat', 'lon', 'alt'], units: ['deg', 'deg', 'm'], t: withPos.map((r) => r.t), values: v, quality: withPos.map((r) => r.q) }));
  }
  for (const [k, d] of defs) {
    const sel = rows.filter((r) => k in r.vals);
    if (!sel.length) continue;
    streams.push(makeStream({ key: d.key, nativeKey: d.nativeKey, kind: 'scalar', components: [d.component ?? d.key], units: [d.unit], t: sel.map((r) => r.t), values: sel.map((r) => r.vals[k]!), quality: sel.map((r) => r.q) }));
  }
  return streams;
}

export function num(s: string | undefined): number {
  if (s === undefined || s.trim() === '') return NaN;
  const v = Number(s);
  return Number.isFinite(v) ? v : NaN;
}

export function parseTime(s: string | undefined): number {
  if (!s) return NaN;
  const t = Date.parse(s.trim());
  return Number.isFinite(t) ? t : NaN;
}

/** Fill missing times by linear interpolation between known ones (flag ESTIMATED). */
export function interpolateMissingTimes(rows: PointRow[], startMs: number, endMs: number): void {
  const n = rows.length;
  if (!n) return;
  if (!rows.some((r) => Number.isFinite(r.t))) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
    // distribute by cumulative distance (better than by index for variable vertex spacing)
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1]! + haversine(rows[i - 1]!.lat, rows[i - 1]!.lon, rows[i]!.lat, rows[i]!.lon));
    const total = cum[n - 1]! || 1;
    rows.forEach((r, i) => {
      r.t = startMs + ((endMs - startMs) * cum[i]!) / total;
      r.q = Q.ESTIMATED;
    });
  }
}

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371008.8;
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR;
  const dLon = (lon2 - lon1) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
