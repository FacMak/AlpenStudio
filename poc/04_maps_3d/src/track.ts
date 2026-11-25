/**
 * Build a realistic synthetic run track that follows a real OSM piste geometry,
 * with DEM elevation and a slope-driven speed model. Every sample is flagged synthetic.
 */
import { haversine, lineLength } from './osm.ts';
import type { LineFeature } from './osm.ts';
import type { Track, TrackPoint } from './camera.ts';

export const Q_SYNTHETIC = 5;

/** Resample a polyline at a fixed spacing (metres). */
export function resample(coords: [number, number][], stepM: number): [number, number][] {
  const out: [number, number][] = [coords[0]];
  let carry = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const seg = haversine(a, b);
    let pos = stepM - carry;
    while (pos <= seg) {
      const f = pos / seg;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      pos += stepM;
    }
    carry = seg - (pos - stepM);
  }
  const last = coords[coords.length - 1];
  if (haversine(out[out.length - 1], last) > stepM * 0.25) out.push(last);
  return out;
}

/** Centred moving average (odd window) for numbers. */
export function smooth(v: number[], win: number): number[] {
  const h = Math.floor(win / 2);
  return v.map((_, i) => {
    let s = 0, n = 0;
    for (let k = Math.max(0, i - h); k <= Math.min(v.length - 1, i + h); k++) { s += v[k]; n++; }
    return s / n;
  });
}

export interface RunCandidate { feature: LineFeature; lengthM: number; liftName?: string; liftDistM?: number; }

/** Pick pistes of suitable length that start near the top station of a lift. */
export function findRunCandidates(pistes: LineFeature[], lifts: LineFeature[], elevation: (lon: number, lat: number) => number, minM = 1500, maxM = 4500): RunCandidate[] {
  const out: RunCandidate[] = [];
  for (const f of pistes) {
    if (f.properties['area'] === 'yes') continue;
    const c = f.geometry.coordinates;
    const first = c[0], last = c[c.length - 1];
    if (haversine(first, last) < 300) continue; // closed/loop ways are piste areas
    const len = lineLength(c);
    if (len < minM || len > maxM) continue;
    const e0 = elevation(first[0], first[1]), e1 = elevation(last[0], last[1]);
    if (!Number.isFinite(e0) || !Number.isFinite(e1)) continue;
    const top = e0 >= e1 ? first : last;
    let best: { name: string; d: number } | undefined;
    for (const l of lifts) {
      const lc = l.geometry.coordinates;
      const la = lc[0], lb = lc[lc.length - 1];
      const ltop = elevation(la[0], la[1]) > elevation(lb[0], lb[1]) ? la : lb;
      const d = haversine(top, ltop);
      if (!best || d < best.d) best = { name: String(l.properties['name'] ?? l.properties['aerialway']), d };
    }
    out.push({ feature: f, lengthM: len, liftName: best?.name, liftDistM: best?.d });
  }
  return out.sort((a, b) => (a.liftDistM ?? 1e9) - (b.liftDistM ?? 1e9) || b.lengthM - a.lengthM);
}

/** Generate a downhill track along the piste: 5 m resampling, DEM elevation, slope-based speed. */
export function buildRunTrack(feature: LineFeature, elevation: (lon: number, lat: number) => number, startUtcMs: number): Track {
  let coords = feature.geometry.coordinates;
  const e0 = elevation(coords[0][0], coords[0][1]);
  const e1 = elevation(coords[coords.length - 1][0], coords[coords.length - 1][1]);
  if (e1 > e0) coords = [...coords].reverse();
  const pts = resample(coords, 5);
  const ele = smooth(pts.map((p) => elevation(p[0], p[1])), 9);
  // slope -> target speed; then accelerate/brake-limited along distance (deterministic)
  const vTarget: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const j = Math.min(pts.length - 1, i + 4), k = Math.max(0, i - 4);
    const d = haversine(pts[k], pts[j]) || 1;
    const grade = (ele[k] - ele[j]) / d; // positive downhill
    vTarget.push(Math.min(21, Math.max(4.5, 5 + 55 * grade)));
  }
  const vt = smooth(vTarget, 15);
  const points: TrackPoint[] = [];
  let v = 2, t = startUtcMs;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) {
      const d = haversine(pts[i - 1], pts[i]);
      const target = vt[i];
      const maxDv = target > v ? 1.6 * (d / Math.max(v, 1)) : 3.0 * (d / Math.max(v, 1)); // m/s^2 * dt
      v = target > v ? Math.min(target, v + maxDv) : Math.max(target, v - maxDv);
      t += (d / v) * 1000;
    }
    points.push({ tMs: Math.round(t), lat: pts[i][1], lon: pts[i][0], ele: Math.round(ele[i] * 10) / 10, speed: Math.round(v * 100) / 100 });
  }
  return {
    points,
    quality: points.map(() => Q_SYNTHETIC),
    meta: {
      kind: 'synthetic-run-on-real-piste',
      piste: feature.properties['name'] ?? feature.properties['piste:name'] ?? feature.properties['ref'] ?? feature.id,
      difficulty: feature.properties['difficulty'],
      osm: feature.properties['osm'],
      note: 'Geometrie: OSM-Piste (ODbL); Höhe: Terrarium DEM z13; Geschwindigkeit: Modell (synthetisch, nicht gemessen)',
    },
  };
}
