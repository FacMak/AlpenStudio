/**
 * Telemetry ingest + queries on top of the PoC-3 parsers.
 *  - parse any supported source (GoPro MP4/GPMF, FIT, GPX, KML/KMZ, GeoJSON, Slopes)
 *  - store an immutable, lossless `.tlmy` index per source in `derived/telemetry/` (portable, reproducible)
 *  - SQLite keeps metadata only (telemetry_source / telemetry_stream rows)
 */
import fs from 'node:fs';
import path from 'node:path';
import type { TelemetrySource, Stream, SourceKind } from '../telemetry/model.ts';
import { Q, getStream } from '../telemetry/model.ts';
import { parseGoProMp4 } from '../telemetry/gpmf/decode.ts';
import { parseFit } from '../telemetry/fit/decoder.ts';
import { parseGpx } from '../telemetry/parsers/gpx.ts';
import { parseKml, parseKmz } from '../telemetry/parsers/kml.ts';
import { parseGeoJson } from '../telemetry/parsers/geojson.ts';
import { parseSlopes } from '../telemetry/parsers/slopes.ts';
import { writeTlmy, readTlmy } from '../telemetry/store.ts';
import { haversine } from '../telemetry/parsers/common.ts';

export type TelemetryFormat = 'gpmf' | 'fit' | 'gpx' | 'kml' | 'kmz' | 'geojson' | 'slopes';

export function detectTelemetryFormat(file: string): TelemetryFormat | null {
  const ext = path.extname(file).toLowerCase();
  switch (ext) {
    case '.fit': return 'fit';
    case '.gpx': return 'gpx';
    case '.kml': return 'kml';
    case '.kmz': return 'kmz';
    case '.geojson': case '.json': return ext === '.json' ? sniffGeoJson(file) : 'geojson';
    case '.slopes': return 'slopes';
    case '.mp4': case '.lrv': return 'gpmf'; // only valid when a gpmd track exists (checked by caller)
    default: return null;
  }
}

function sniffGeoJson(file: string): TelemetryFormat | null {
  try {
    const head = fs.readFileSync(file, { encoding: 'utf8' }).slice(0, 2000);
    return /"type"\s*:\s*"(FeatureCollection|Feature|LineString)"/.test(head) ? 'geojson' : null;
  } catch { return null; }
}

export function parseTelemetryFile(file: string, format: TelemetryFormat): TelemetrySource {
  const name = path.basename(file);
  switch (format) {
    case 'gpmf': return parseGoProMp4(file).source;
    case 'fit': return parseFit(fs.readFileSync(file), name);
    case 'gpx': return parseGpx(fs.readFileSync(file, 'utf8'), name);
    case 'kml': return parseKml(fs.readFileSync(file, 'utf8'), name);
    case 'kmz': return parseKmz(fs.readFileSync(file), name);
    case 'geojson': return parseGeoJson(fs.readFileSync(file, 'utf8'), name);
    case 'slopes': return parseSlopes(fs.readFileSync(file), name);
  }
}

export function saveTlmy(file: string, src: TelemetrySource): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.partial';
  fs.writeFileSync(tmp, writeTlmy(src, 'zstd'));
  fs.renameSync(tmp, file);
}

export function loadTlmy(file: string): TelemetrySource {
  return readTlmy(fs.readFileSync(file));
}

export function sourceTimeRange(src: TelemetrySource): [number, number] | null {
  let a = Infinity;
  let b = -Infinity;
  for (const s of src.streams) {
    for (let i = 0; i < s.t.length; i++) {
      const t = s.t[i]!;
      if (!Number.isFinite(t)) continue;
      if (t < a) a = t;
      if (t > b) b = t;
    }
  }
  return Number.isFinite(a) ? [a, b] : null;
}

export function deviceKindFor(kind: SourceKind): 'gopro' | 'garmin' | 'slopes' | 'other' {
  return kind === 'gopro' ? 'gopro' : kind === 'garmin' ? 'garmin' : kind === 'slopes' ? 'slopes' : 'other';
}

// ---------------------------------------------------------------- track view

export interface TrackPoint {
  t: number; lat: number; lon: number; ele: number | null; speed: number | null;
  /** 0 measured · 1 interpolated · 2 estimated · 3 fallback · 4 invalid */
  q: number;
}

/** Downsampled geo track (for UI, maps, widgets). Invalid samples are kept but flagged. */
export function trackOf(src: TelemetrySource, maxPoints = 4000, includeInvalid = false): TrackPoint[] {
  const pos = getStream(src, 'position');
  if (!pos) return [];
  const sp = getStream(src, 'speed');
  const n = pos.t.length;
  const nc = pos.components.length;
  const step = Math.max(1, Math.ceil(n / maxPoints));
  const out: TrackPoint[] = [];
  let si = 0;
  for (let i = 0; i < n; i += step) {
    const q = pos.quality[i]!;
    if (!includeInvalid && q === Q.INVALID) continue;
    const lat = pos.values[i * nc]!;
    const lon = pos.values[i * nc + 1]!;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const ele = nc > 2 ? pos.values[i * nc + 2]! : NaN;
    let speed: number | null = null;
    if (sp) {
      while (si + 1 < sp.t.length && sp.t[si + 1]! <= pos.t[i]!) si++;
      const v = sp.values[si * sp.components.length]!;
      speed = Number.isFinite(v) && Math.abs(sp.t[si]! - pos.t[i]!) < 2000 ? v : null;
    }
    out.push({ t: pos.t[i]!, lat, lon, ele: Number.isFinite(ele) ? ele : null, speed, q });
  }
  if (out.length > 1 && out.every((p) => p.speed === null)) {
    for (let i = 1; i < out.length; i++) {
      const a = out[i - 1]!;
      const b = out[i]!;
      const dt = (b.t - a.t) / 1000;
      b.speed = dt > 0 ? haversine(a.lat, a.lon, b.lat, b.lon) / dt : null;
    }
    out[0]!.speed = out[1]!.speed;
  }
  return out;
}

/** Value of a scalar stream at time t (linear interpolation; null if outside / gap > maxGapMs). */
export function sampleAt(s: Stream, t: number, comp = 0, maxGapMs = 3000): { v: number; q: number } | null {
  const ts = s.t;
  const n = ts.length;
  if (n === 0 || t < ts[0]! - maxGapMs || t > ts[n - 1]! + maxGapMs) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid]! <= t) lo = mid; else hi = mid;
  }
  const nc = s.components.length;
  const a = s.values[lo * nc + comp]!;
  const b = s.values[hi * nc + comp]!;
  const ta = ts[lo]!;
  const tb = ts[hi]!;
  if (t <= ta) return Number.isFinite(a) ? { v: a, q: s.quality[lo]! } : null;
  if (t >= tb) return Number.isFinite(b) ? { v: b, q: s.quality[hi]! } : null;
  if (tb - ta > maxGapMs || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  const f = (t - ta) / (tb - ta);
  // Regular resampling between neighbouring samples is not flagged; bridging a gap is (rule 9).
  const nominal = Number.isFinite(s.sampleRate) && s.sampleRate > 0 ? 1000 / s.sampleRate : 1000;
  const bridged = tb - ta > nominal * 1.5 + 50;
  const q = Math.max(s.quality[lo]!, s.quality[hi]!, bridged ? Q.INTERPOLATED : Q.MEASURED);
  return { v: a + (b - a) * f, q };
}

// ---------------------------------------------------------------- run detection

export interface DetectedRun {
  kind: 'run' | 'lift' | 'pause';
  startMs: number;
  endMs: number;
  name?: string;
  origin: 'auto' | 'slopes';
  stats: { distanceM: number; verticalM: number; maxSpeedMs: number; avgSpeedMs: number; durationS: number };
}

/** Use source events (Slopes/FIT laps) if present, else segment by vertical speed. */
export function detectRuns(src: TelemetrySource): DetectedRun[] {
  const pts = trackOf(src, 20000);
  const ev = src.events.filter((e) => e.type === 'run' || e.type === 'lift');
  if (ev.length) {
    return ev.map((e) => ({
      kind: e.type as 'run' | 'lift', startMs: e.startMs, endMs: e.endMs, name: e.label,
      origin: src.kind === 'slopes' ? 'slopes' : 'auto', stats: statsFor(pts, e.startMs, e.endMs),
    }));
  }
  if (pts.length < 10) return [];
  // vertical speed over a 20 s window
  const runs: DetectedRun[] = [];
  const W = 20_000;
  type K = 'run' | 'lift' | 'pause';
  const kindAt: K[] = [];
  let j = 0;
  for (let i = 0; i < pts.length; i++) {
    while (j < pts.length - 1 && pts[j]!.t < pts[i]!.t + W) j++;
    const a = pts[i]!;
    const b = pts[j]!;
    const dt = (b.t - a.t) / 1000;
    const vz = dt > 0 && a.ele !== null && b.ele !== null ? (b.ele - a.ele) / dt : 0;
    const v = a.speed ?? 0;
    kindAt.push(vz < -0.6 && v > 2 ? 'run' : vz > 0.8 ? 'lift' : 'pause');
  }
  let s = 0;
  for (let i = 1; i <= pts.length; i++) {
    if (i === pts.length || kindAt[i] !== kindAt[s]) {
      const startMs = pts[s]!.t;
      const endMs = pts[i - 1]!.t;
      if (endMs - startMs > 45_000 || kindAt[s] === 'pause') {
        const last = runs[runs.length - 1];
        if (last && last.kind === kindAt[s]) last.endMs = endMs;
        else runs.push({ kind: kindAt[s]!, startMs, endMs, origin: 'auto', stats: statsFor(pts, startMs, endMs) });
      } else if (runs.length) {
        runs[runs.length - 1]!.endMs = endMs; // absorb short flicker
      }
      s = i;
    }
  }
  const merged = runs.filter((r) => r.kind !== 'pause' || r.endMs - r.startMs > 60_000);
  for (const r of merged) r.stats = statsFor(pts, r.startMs, r.endMs);
  let rn = 0;
  let ln = 0;
  for (const r of merged) r.name = r.kind === 'run' ? `Abfahrt ${++rn}` : r.kind === 'lift' ? `Lift ${++ln}` : 'Pause';
  return merged;
}

export function statsFor(pts: TrackPoint[], startMs: number, endMs: number): DetectedRun['stats'] {
  let dist = 0;
  let maxV = 0;
  let eMin = Infinity;
  let eMax = -Infinity;
  let eFirst: number | null = null;
  let eLast: number | null = null;
  let prev: TrackPoint | null = null;
  for (const p of pts) {
    if (p.t < startMs || p.t > endMs) continue;
    if (prev) dist += haversine(prev.lat, prev.lon, p.lat, p.lon);
    if (p.speed !== null && p.speed > maxV && p.speed < 60) maxV = p.speed;
    if (p.ele !== null) {
      eMin = Math.min(eMin, p.ele);
      eMax = Math.max(eMax, p.ele);
      if (eFirst === null) eFirst = p.ele;
      eLast = p.ele;
    }
    prev = p;
  }
  const durationS = (endMs - startMs) / 1000;
  return {
    distanceM: Math.round(dist),
    verticalM: eFirst !== null && eLast !== null ? Math.round(eLast - eFirst) : 0,
    maxSpeedMs: Math.round(maxV * 100) / 100,
    avgSpeedMs: durationS > 0 ? Math.round((dist / durationS) * 100) / 100 : 0,
    durationS: Math.round(durationS),
  };
}
