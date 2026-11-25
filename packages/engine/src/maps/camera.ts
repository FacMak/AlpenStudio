/**
 * Track sampling + camera paths. All functions are PURE functions of t (no state carried
 * from frame to frame) so any frame can be rendered in any order -> deterministic export,
 * random-access scrubbing and parallel rendering are possible.
 */

export interface TrackPoint { tMs: number; lat: number; lon: number; ele: number; speed: number; }
export interface Track {
  points: TrackPoint[];
  /** Per-sample data-quality flag (0 measured, 1 interpolated, 2 estimated, 3 fallback, 5 synthetic). */
  quality?: number[];
  meta?: Record<string, unknown>;
}

export interface CameraState { center: [number, number]; zoom: number; bearing: number; pitch: number; }

const R2D = 180 / Math.PI, D2R = Math.PI / 180;

export function bearingDeg(a: [number, number], b: [number, number]): number {
  const p1 = a[1] * D2R, p2 = b[1] * D2R, dl = (b[0] - a[0]) * D2R;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

/** Shortest signed angular difference b - a in (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

/** Binary search: index i with points[i].tMs <= t < points[i+1].tMs (clamped). */
export function findIndex(points: TrackPoint[], tMs: number): number {
  let lo = 0, hi = points.length - 1;
  if (tMs <= points[0].tMs) return 0;
  if (tMs >= points[hi].tMs) return hi - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tMs <= tMs) lo = mid; else hi = mid;
  }
  return lo;
}

/** Linear interpolation of the track at absolute time tMs. */
export function sampleTrack(track: Track, tMs: number): TrackPoint {
  const p = track.points;
  if (p.length === 1) return { ...p[0] };
  const i = findIndex(p, tMs);
  const a = p[i], b = p[i + 1];
  const f = b.tMs === a.tMs ? 0 : Math.min(1, Math.max(0, (tMs - a.tMs) / (b.tMs - a.tMs)));
  return { tMs, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, ele: a.ele + (b.ele - a.ele) * f, speed: a.speed + (b.speed - a.speed) * f };
}

/** Track prefix up to tMs as [lon,lat] coordinates (for the "travelled" line). */
export function trackPrefix(track: Track, tMs: number): [number, number][] {
  const p = track.points;
  const i = findIndex(p, tMs);
  const out: [number, number][] = [];
  for (let k = 0; k <= i; k++) out.push([p[k].lon, p[k].lat]);
  const s = sampleTrack(track, tMs);
  out.push([s.lon, s.lat]);
  return out;
}

/**
 * Smoothed heading at t: circular mean of segment bearings in a window [t-back, t+ahead],
 * weighted by segment length and a triangular kernel. Stateless => deterministic.
 */
export function smoothedHeading(track: Track, tMs: number, backMs = 4000, aheadMs = 2000, steps = 24): number {
  let sx = 0, sy = 0;
  for (let k = 0; k < steps; k++) {
    const t0 = tMs - backMs + ((backMs + aheadMs) * k) / steps;
    const t1 = t0 + (backMs + aheadMs) / steps;
    const a = sampleTrack(track, t0), b = sampleTrack(track, t1);
    const dx = (b.lon - a.lon) * Math.cos(a.lat * D2R), dy = b.lat - a.lat;
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    const mid = (t0 + t1) / 2;
    const w = 1 - Math.abs(mid - tMs) / Math.max(backMs, aheadMs);
    const brg = bearingDeg([a.lon, a.lat], [b.lon, b.lat]) * D2R;
    sx += Math.sin(brg) * len * Math.max(0.05, w);
    sy += Math.cos(brg) * len * Math.max(0.05, w);
  }
  if (sx === 0 && sy === 0) return 0;
  return (Math.atan2(sx, sy) * R2D + 360) % 360;
}

export interface FollowOptions { zoom: number; pitch: number; bearingOffset?: number; lookAheadMs?: number; centerSmoothMs?: number; }

/** Follow camera: centre = smoothed position (box filter), bearing = smoothed heading. */
export function followCamera(track: Track, tMs: number, o: FollowOptions): CameraState {
  const look = o.lookAheadMs ?? 1500;
  const sm = o.centerSmoothMs ?? 1500;
  const n = 9;
  let lon = 0, lat = 0;
  for (let k = 0; k < n; k++) {
    const s = sampleTrack(track, tMs + look * 0.3 - sm / 2 + (sm * k) / (n - 1));
    lon += s.lon; lat += s.lat;
  }
  const bearing = (smoothedHeading(track, tMs) + (o.bearingOffset ?? 0) + 360) % 360;
  return { center: [lon / n, lat / n], zoom: o.zoom, bearing, pitch: o.pitch };
}

export interface CameraKeyframe extends CameraState { tMs: number; ease?: 'linear' | 'smooth'; }

const smoothstep = (x: number) => x * x * (3 - 2 * x);

/** Keyframe camera: piecewise interpolation, shortest-path bearing, zoom linear in log space (zoom is already log2). */
export function keyframeCamera(keys: CameraKeyframe[], tMs: number): CameraState {
  if (keys.length === 0) throw new Error('no keyframes');
  const k = [...keys].sort((a, b) => a.tMs - b.tMs);
  if (tMs <= k[0].tMs) return strip(k[0]);
  if (tMs >= k[k.length - 1].tMs) return strip(k[k.length - 1]);
  let i = 0;
  while (k[i + 1].tMs < tMs) i++;
  const a = k[i], b = k[i + 1];
  let f = (tMs - a.tMs) / (b.tMs - a.tMs);
  if ((b.ease ?? 'smooth') === 'smooth') f = smoothstep(f);
  return {
    center: [a.center[0] + (b.center[0] - a.center[0]) * f, a.center[1] + (b.center[1] - a.center[1]) * f],
    zoom: a.zoom + (b.zoom - a.zoom) * f,
    bearing: (a.bearing + angleDiff(a.bearing, b.bearing) * f + 360) % 360,
    pitch: a.pitch + (b.pitch - a.pitch) * f,
  };
}

function strip(k: CameraKeyframe): CameraState {
  return { center: [k.center[0], k.center[1]], zoom: k.zoom, bearing: k.bearing, pitch: k.pitch };
}

/** Cumulative distance (m) along the track up to tMs and max speed so far – for the run info card. */
export function runStats(track: Track, tMs: number): { distanceM: number; maxSpeed: number; elapsedMs: number; dropM: number } {
  const p = track.points;
  const i = findIndex(p, tMs);
  let d = 0, vmax = 0;
  for (let k = 1; k <= i; k++) {
    d += dist(p[k - 1], p[k]);
    vmax = Math.max(vmax, p[k].speed);
  }
  const s = sampleTrack(track, tMs);
  d += dist(p[i], s);
  vmax = Math.max(vmax, s.speed, p[0].speed);
  return { distanceM: d, maxSpeed: vmax, elapsedMs: Math.max(0, tMs - p[0].tMs), dropM: p[0].ele - s.ele };
}

function dist(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const x = (b.lon - a.lon) * D2R * Math.cos(((a.lat + b.lat) / 2) * D2R);
  const y = (b.lat - a.lat) * D2R;
  return Math.hypot(x, y) * 6371008.8;
}
