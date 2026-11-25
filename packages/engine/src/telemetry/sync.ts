/**
 * Clock synchronisation between telemetry sources.
 *
 * Model (relative to an origin to keep numbers well-conditioned):
 *    t_ref - origin = a * (t_src - origin) + b          (ms; a = 1 + drift)
 *
 * 1. coarse offset: normalised cross-correlation of speed (or altitude) on a
 *    common grid, coarse-to-fine search + parabolic peak interpolation;
 * 2. drift: offsets measured in several windows across the overlap, robust
 *    weighted least squares of lag vs. time;
 * 3. manual anchors override/augment the automatic result.
 */
import { haversine } from './parsers/common.ts';
import { Q, component, getStream, type Stream, type SyncModel, type TelemetrySource } from './model.ts';

export interface Series {
  t: Float64Array; // ms
  v: Float64Array;
}

/** Speed series of a source: native speed stream (valid samples) or derived from positions. */
export function speedSeries(src: TelemetrySource, opts: { preferDerived?: boolean } = {}): Series | undefined {
  const sp = getStream(src, 'speed');
  if (sp && !opts.preferDerived) return validSeries(sp, 0);
  const pos = getStream(src, 'position');
  if (!pos) return undefined;
  return derivedSpeed(pos);
}

export function altitudeSeries(src: TelemetrySource): Series | undefined {
  const pos = getStream(src, 'position');
  if (pos) return validSeries(pos, 2);
  const alt = getStream(src, 'altitude');
  return alt ? validSeries(alt, 0) : undefined;
}

export function validSeries(s: Stream, comp: number): Series {
  const v = component(s, comp);
  const t: number[] = [], out: number[] = [];
  for (let i = 0; i < s.t.length; i++) {
    if (s.quality[i] === Q.INVALID || !Number.isFinite(v[i]!) || !Number.isFinite(s.t[i]!)) continue;
    t.push(s.t[i]!);
    out.push(v[i]!);
  }
  return { t: Float64Array.from(t), v: Float64Array.from(out) };
}

/** Ground speed from positions using central differences over >= minDtMs. */
export function derivedSpeed(pos: Stream, minDtMs = 900): Series {
  const lat = component(pos, 0), lon = component(pos, 1);
  const t: number[] = [], v: number[] = [];
  let j = 0;
  for (let i = 0; i < pos.t.length; i++) {
    if (pos.quality[i] === Q.INVALID) continue;
    while (j < i && pos.t[i]! - pos.t[j + 1]! >= minDtMs) j++;
    const dt = pos.t[i]! - pos.t[j]!;
    if (dt < minDtMs * 0.5 || dt <= 0) continue;
    t.push((pos.t[i]! + pos.t[j]!) / 2);
    v.push((haversine(lat[j]!, lon[j]!, lat[i]!, lon[i]!) / dt) * 1000);
  }
  return { t: Float64Array.from(t), v: Float64Array.from(v) };
}

/** Linear interpolation on a grid; NaN where the neighbouring samples are further apart than maxGapMs. */
export function resample(s: Series, t0: number, dtMs: number, n: number, maxGapMs = 3000): Float64Array {
  const out = new Float64Array(n).fill(NaN);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = t0 + k * dtMs;
    while (j < s.t.length - 2 && s.t[j + 1]! < t) j++;
    const ta = s.t[j]!, tb = s.t[j + 1]!;
    if (s.t.length < 2 || t < ta || t > tb) continue;
    if (tb - ta > maxGapMs) continue;
    const w = tb === ta ? 0 : (t - ta) / (tb - ta);
    out[k] = s.v[j]! * (1 - w) + s.v[j + 1]! * w;
  }
  return out;
}

/**
 * NaN-aware centred moving average (half width h samples). Low-pass filtering before
 * correlation suppresses aliasing of fast speed oscillations (carving turns) in 1 Hz
 * sources, which otherwise biases the lag by up to several hundred ms.
 */
export function smooth(x: Float64Array, h: number): Float64Array {
  if (h <= 0) return x;
  const n = x.length;
  const cs = new Float64Array(n + 1), cn = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = x[i]!;
    const ok = v === v;
    cs[i + 1] = cs[i]! + (ok ? v : 0);
    cn[i + 1] = cn[i]! + (ok ? 1 : 0);
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (x[i] !== x[i]) {
      out[i] = NaN;
      continue;
    }
    const a = Math.max(0, i - h), b = Math.min(n, i + h + 1);
    const c = cn[b]! - cn[a]!;
    out[i] = c > 0 ? (cs[b]! - cs[a]!) / c : NaN;
  }
  return out;
}

function pearson(a: Float64Array, b: Float64Array, aOff: number, bOff: number, n: number): { r: number; m: number } {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, m = 0;
  for (let i = 0; i < n; i++) {
    const x = a[aOff + i]!, y = b[bOff + i]!;
    if (x !== x || y !== y) continue; // NaN check
    sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; m++;
  }
  if (m < 10) return { r: NaN, m };
  const cov = sab - (sa * sb) / m;
  const va = saa - (sa * sa) / m, vb = sbb - (sb * sb) / m;
  if (va <= 1e-9 || vb <= 1e-9) return { r: NaN, m };
  return { r: cov / Math.sqrt(va * vb), m };
}

export interface XcorrResult {
  lagMs: number; // t_ref = t_src + lag
  corr: number;
  overlap: number;
  curve?: { lagMs: number; r: number }[];
}

/**
 * Find lag L maximising corr(ref(t), tgt(t - L)), i.e. t_ref = t_src + L.
 * Search range [lagMin, lagMax] on a grid with step dtMs, then parabolic refinement.
 */
export function xcorr(ref: Series, tgt: Series, opts: { lagMinMs: number; lagMaxMs: number; dtMs: number; window?: [number, number]; keepCurve?: boolean; minOverlap?: number; smoothMs?: number }): XcorrResult {
  const dt = opts.dtMs;
  const w0 = opts.window?.[0] ?? Math.max(ref.t[0]!, tgt.t[0]! + opts.lagMinMs);
  const w1 = opts.window?.[1] ?? Math.min(ref.t[ref.t.length - 1]!, tgt.t[tgt.t.length - 1]! + opts.lagMaxMs);
  const n = Math.floor((w1 - w0) / dt);
  if (n < 20) return { lagMs: NaN, corr: NaN, overlap: 0 };
  const sm = Math.round((opts.smoothMs ?? 2000) / dt / 2);
  const r = smooth(resample(ref, w0, dt, n), sm);
  const kMin = Math.floor(opts.lagMinMs / dt), kMax = Math.ceil(opts.lagMaxMs / dt);
  // target resampled once on extended grid: tgt at (w0 - L) for L in [kMin..kMax]*dt
  const ext = n + (kMax - kMin);
  const tg = smooth(resample(tgt, w0 - kMax * dt, dt, ext), sm);
  let best = -Infinity, bestK = 0;
  const curve: { lagMs: number; r: number }[] = [];
  const rs = new Map<number, number>();
  for (let k = kMin; k <= kMax; k++) {
    // tgt sample at time (w0 + i*dt - k*dt) -> index i + (kMax - k)
    const { r: c, m } = pearson(r, tg, 0, kMax - k, n);
    if (m < (opts.minOverlap ?? n * 0.3)) continue;
    rs.set(k, c);
    if (opts.keepCurve) curve.push({ lagMs: k * dt, r: c });
    if (c > best) {
      best = c;
      bestK = k;
    }
  }
  if (!Number.isFinite(best)) return { lagMs: NaN, corr: NaN, overlap: 0 };
  // parabolic interpolation of the peak
  let frac = 0;
  const cm = rs.get(bestK - 1), cp = rs.get(bestK + 1);
  if (cm !== undefined && cp !== undefined && Number.isFinite(cm) && Number.isFinite(cp)) {
    const den = cm - 2 * best + cp;
    if (den < 0) frac = (0.5 * (cm - cp)) / den;
  }
  return { lagMs: (bestK + frac) * dt, corr: best, overlap: n, curve: opts.keepCurve ? curve : undefined };
}

export interface Anchor {
  tSrcMs: number;
  tRefMs: number;
  /** manual anchors have priority over automatic ones */
  manual?: boolean;
  weight?: number;
}

export interface SyncResult {
  model: SyncModel;
  coarse: XcorrResult;
  windows: { centerSrcMs: number; lagMs: number; corr: number; used: boolean }[];
  /** RMS of window lag residuals vs. fitted model (ms) */
  residualRmsMs: number;
  driftPpm: number;
}

/** Robust (iteratively reweighted, MAD rejection) weighted line fit y = s*x + c. */
export function fitLine(x: number[], y: number[], w: number[]): { s: number; c: number; used: boolean[] } {
  let used = x.map(() => true);
  let s = 0, c = 0;
  for (let it = 0; it < 4; it++) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    x.forEach((xi, i) => {
      if (!used[i]) return;
      const wi = w[i]!;
      sw += wi; sx += wi * xi; sy += wi * y[i]!; sxx += wi * xi * xi; sxy += wi * xi * y[i]!;
    });
    const den = sw * sxx - sx * sx;
    if (sw === 0) break;
    if (Math.abs(den) < 1e-12) {
      s = 0;
      c = sy / sw;
    } else {
      s = (sw * sxy - sx * sy) / den;
      c = (sy - s * sx) / sw;
    }
    const res = x.map((xi, i) => Math.abs(y[i]! - (s * xi + c)));
    const sorted = res.filter((_, i) => used[i]).sort((a, b) => a - b);
    const mad = sorted[sorted.length >> 1]! * 1.4826;
    const thr = Math.max(3 * mad, 20); // never reject below 20 ms (grid/interp noise)
    const next = res.map((r) => r <= thr);
    if (next.every((u, i) => u === used[i])) break;
    used = next;
  }
  return { s, c, used };
}

export interface SyncOptions {
  signal?: 'speed' | 'altitude';
  maxOffsetMs?: number; // coarse search range +-
  dtMs?: number; // fine grid
  windowMs?: number; // drift window length
  estimateDrift?: boolean;
  anchors?: Anchor[];
  originMs?: number;
}

/** Estimate the clock model mapping `tgt` time onto `ref` time. */
export function estimateSync(ref: Series, tgt: Series, opts: SyncOptions = {}): SyncResult {
  const maxOff = opts.maxOffsetMs ?? 120000;
  const dt = opts.dtMs ?? 100;
  // coarse at 1 s then fine at dt
  const coarse1 = xcorr(ref, tgt, { lagMinMs: -maxOff, lagMaxMs: maxOff, dtMs: 1000 });
  const coarse = Number.isFinite(coarse1.lagMs) ? xcorr(ref, tgt, { lagMinMs: coarse1.lagMs - 2500, lagMaxMs: coarse1.lagMs + 2500, dtMs: dt }) : coarse1;
  const origin = opts.originMs ?? tgt.t[0]!;
  const windows: SyncResult['windows'] = [];
  let a = 1, b = coarse.lagMs;
  let residualRmsMs = NaN;
  if ((opts.estimateDrift ?? true) && Number.isFinite(coarse.lagMs)) {
    const start = Math.max(ref.t[0]!, tgt.t[0]! + coarse.lagMs);
    const end = Math.min(ref.t[ref.t.length - 1]!, tgt.t[tgt.t.length - 1]! + coarse.lagMs);
    const winLen = opts.windowMs ?? Math.max(120000, (end - start) / 12);
    for (let ws = start; ws + winLen <= end + 1; ws += winLen / 2) {
      const r = xcorr(ref, tgt, { lagMinMs: coarse.lagMs - 1500, lagMaxMs: coarse.lagMs + 1500, dtMs: dt, window: [ws, ws + winLen], minOverlap: (winLen / dt) * 0.5 });
      if (!Number.isFinite(r.lagMs) || r.corr < 0.6) continue;
      windows.push({ centerSrcMs: ws + winLen / 2 - r.lagMs, lagMs: r.lagMs, corr: r.corr, used: true });
    }
    if (windows.length >= 2) {
      // lag(t_src) = drift*(t_src-origin) + b   => t_ref - origin = (1+drift)(t_src-origin) + b
      const fit = fitLine(windows.map((w) => w.centerSrcMs - origin), windows.map((w) => w.lagMs), windows.map((w) => w.corr ** 4));
      windows.forEach((w, i) => (w.used = fit.used[i]!));
      a = 1 + fit.s;
      b = fit.c;
      const res = windows.filter((w) => w.used).map((w) => w.lagMs - (fit.s * (w.centerSrcMs - origin) + fit.c));
      residualRmsMs = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / Math.max(1, res.length));
    }
  }
  let method: SyncModel['method'] = windows.length >= 2 ? 'xcorr+drift' : 'xcorr';
  // manual anchors
  const manual = (opts.anchors ?? []).filter((x) => x.manual !== false);
  if (manual.length >= 2) {
    const fit = fitLine(manual.map((m) => m.tSrcMs - origin), manual.map((m) => m.tRefMs - m.tSrcMs), manual.map((m) => m.weight ?? 1));
    a = 1 + fit.s;
    b = fit.c;
    method = 'manual';
  } else if (manual.length === 1) {
    // keep (auto) drift, move offset so the anchor is matched exactly
    const m = manual[0]!;
    b = m.tRefMs - origin - a * (m.tSrcMs - origin);
    method = 'manual';
  }
  return { model: { a, b, originMs: origin, method, residualMs: residualRmsMs }, coarse, windows, residualRmsMs, driftPpm: (a - 1) * 1e6 };
}

export function mapTime(m: SyncModel, tSrc: number): number {
  return m.a * (tSrc - m.originMs) + m.b + m.originMs;
}

/** Return a copy of the source with all timestamps mapped into the reference clock. Originals untouched. */
export function applySync(src: TelemetrySource, m: SyncModel): TelemetrySource {
  const mapArr = (t: Float64Array) => t.map((x) => mapTime(m, x));
  return {
    ...src,
    streams: src.streams.map((s) => ({ ...s, t: mapArr(s.t) })),
    events: src.events.map((e) => ({ ...e, startMs: mapTime(m, e.startMs), endMs: mapTime(m, e.endMs) })),
    raw: src.raw.map((r) => (r.tMs !== undefined ? { ...r, tMs: mapTime(m, r.tMs) } : r)),
    clock: { ...src.clock, sync: m },
  };
}

/** Max abs time error of an estimated model vs. a known true model over [t0, t1] (ms). */
export function modelError(est: SyncModel, truth: SyncModel, t0: number, t1: number): number {
  let max = 0;
  for (let i = 0; i <= 100; i++) {
    const t = t0 + ((t1 - t0) * i) / 100;
    max = Math.max(max, Math.abs(mapTime(est, t) - mapTime(truth, t)));
  }
  return max;
}
