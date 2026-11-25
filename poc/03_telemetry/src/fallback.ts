/**
 * Source priority & fallback ("GoPro verwenden").
 *
 * Given clock-aligned sources and a per-metric preference list, build a merged
 * stream on a regular grid. Where the preferred source is unusable (no GPS fix,
 * gap, high DOP, missing) the next source is used, samples are flagged
 * FALLBACK with their origin, a notification is emitted and a comparison
 * dataset (side-by-side values, deltas, coverage) is produced for the UI.
 * The user can override any interval with an explicit source choice.
 */
import { haversine } from './parsers/common.ts';
import { Q, getStream, type SourceKind, type Stream, type TelemetrySource } from './model.ts';

export type Metric = 'position' | 'speed' | 'altitude' | 'heart_rate';

export interface FallbackOptions {
  gridHz?: number;
  /** a sample is usable only if a neighbour exists within this distance */
  maxGapMs?: number;
  maxDop?: number;
  minFix?: number;
  range?: [number, number];
  /** user choices per interval (override the automatic order) */
  overrides?: { startMs: number; endMs: number; sourceId: string }[];
  /** ignore fallback intervals shorter than this (ms) for notifications (still flagged per sample) */
  minNotifyMs?: number;
}

export type FallbackReason = 'no-fix' | 'high-dop' | 'gap' | 'missing' | 'not-covered' | 'user-override';

export interface FallbackNotification {
  id: string;
  level: 'info' | 'warning';
  metric: Metric;
  startMs: number;
  endMs: number;
  durationMs: number;
  preferredSourceId: string;
  preferredKind: SourceKind;
  usedSourceId: string | null;
  usedKind: SourceKind | null;
  reason: FallbackReason;
  message: string;
}

export interface ComparisonSeries {
  sourceId: string;
  kind: SourceKind;
  values: Float64Array; // grid * components (NaN = no data)
  valid: Uint8Array;
  coverage: number; // fraction of grid points with valid data
}

export interface PairStats {
  a: string;
  b: string;
  n: number;
  bias: number;
  meanAbs: number;
  rms: number;
  max: number;
  unit: string;
}

export interface ComparisonDataset {
  metric: Metric;
  components: string[];
  grid: Float64Array;
  series: ComparisonSeries[];
  pairs: PairStats[];
  /** per fallback interval: stats restricted to that interval (+-10 s context) */
  intervals: { notificationId: string; startMs: number; endMs: number; pairs: PairStats[]; coverage: Record<string, number> }[];
}

export interface FallbackResult {
  merged: Stream;
  notifications: FallbackNotification[];
  comparison: ComparisonDataset;
  /** fraction of grid points per origin */
  usage: Record<string, number>;
}

interface Candidate {
  src: TelemetrySource;
  stream: Stream;
  comps: number;
  fix?: Stream;
  dop?: Stream;
  rateMs: number;
}

function streamFor(src: TelemetrySource, metric: Metric): Stream | undefined {
  if (metric === 'altitude') return getStream(src, 'position') ?? getStream(src, 'altitude');
  return getStream(src, metric);
}

/** index of last sample with t <= x (binary search), -1 if none */
function lowerIdx(t: Float64Array, x: number): number {
  let lo = 0, hi = t.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid]! <= x) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function nearestValue(s: Stream | undefined, x: number, maxMs: number): number {
  if (!s || !s.t.length) return NaN;
  const i = lowerIdx(s.t, x);
  const cands = [i, i + 1].filter((k) => k >= 0 && k < s.t.length);
  let best = NaN, bd = Infinity;
  for (const k of cands) {
    const d = Math.abs(s.t[k]! - x);
    if (d < bd) {
      bd = d;
      best = s.values[k * s.components.length]!;
    }
  }
  return bd <= maxMs ? best : NaN;
}

/** Evaluate a candidate at time x -> values or a failure reason. */
function evaluate(c: Candidate, x: number, opts: Required<Pick<FallbackOptions, 'maxGapMs' | 'maxDop' | 'minFix'>>, metric: Metric): { ok: true; v: number[]; exact: boolean } | { ok: false; reason: FallbackReason } {
  const s = c.stream;
  const t = s.t;
  if (!t.length || x < t[0]! - opts.maxGapMs / 2 || x > t[t.length - 1]! + opts.maxGapMs / 2) return { ok: false, reason: 'not-covered' };
  if (c.fix) {
    const f = nearestValue(c.fix, x, 1500);
    if (Number.isFinite(f) && f < opts.minFix) return { ok: false, reason: 'no-fix' };
  }
  if (c.dop) {
    const d = nearestValue(c.dop, x, 1500);
    if (Number.isFinite(d) && d > opts.maxDop) return { ok: false, reason: 'high-dop' };
  }
  const i = lowerIdx(t, x);
  const a = i, b = i + 1;
  const okIdx = (k: number) => k >= 0 && k < t.length && s.quality[k] !== Q.INVALID;
  const comps = metric === 'altitude' && s.components.length === 3 ? [2] : [...Array(c.comps).keys()];
  const val = (k: number) => comps.map((ci) => s.values[k * s.components.length + ci]!);
  if (okIdx(a) && okIdx(b) && t[b]! - t[a]! <= opts.maxGapMs) {
    const w = (x - t[a]!) / (t[b]! - t[a]!);
    const va = val(a), vb = val(b);
    if (va.some((v) => !Number.isFinite(v)) || vb.some((v) => !Number.isFinite(v))) return { ok: false, reason: 'missing' };
    return { ok: true, v: va.map((v, k) => v * (1 - w) + vb[k]! * w), exact: Math.min(x - t[a]!, t[b]! - x) <= c.rateMs / 2 };
  }
  // at the edges accept a single close sample
  for (const k of [a, b]) {
    if (okIdx(k) && Math.abs(t[k]! - x) <= Math.min(opts.maxGapMs / 2, c.rateMs)) {
      const v = val(k);
      if (v.every(Number.isFinite)) return { ok: true, v, exact: true };
    }
  }
  if ((okIdx(a) || okIdx(b)) && !(okIdx(a) && okIdx(b))) return { ok: false, reason: s.quality[Math.max(0, a)] === Q.INVALID ? 'no-fix' : 'gap' };
  return { ok: false, reason: 'gap' };
}

const REASON_DE: Record<FallbackReason, string> = {
  'no-fix': 'kein GPS-Fix',
  'high-dop': 'zu ungenaue GPS-Position (DOP zu hoch)',
  gap: 'Datenlücke',
  missing: 'fehlende Werte',
  'not-covered': 'Zeitraum nicht abgedeckt',
  'user-override': 'manuelle Auswahl',
};
const KIND_DE: Record<SourceKind, string> = { gopro: 'GoPro', garmin: 'Garmin', slopes: 'Slopes', gpx: 'GPX', kml: 'KML', geojson: 'GeoJSON' };

export function resolveMetric(sources: TelemetrySource[], metric: Metric, preference: SourceKind[], opts: FallbackOptions = {}): FallbackResult {
  const o = { maxGapMs: opts.maxGapMs ?? 2500, maxDop: opts.maxDop ?? 5, minFix: opts.minFix ?? 2 };
  const ordered = [...sources].sort((x, y) => rank(preference, x.kind) - rank(preference, y.kind));
  const cands: Candidate[] = [];
  for (const src of ordered) {
    const s = streamFor(src, metric);
    if (!s) continue;
    const comps = metric === 'position' ? 3 : 1;
    cands.push({ src, stream: s, comps, fix: getStream(src, 'gps.fix'), dop: getStream(src, 'gps.dop'), rateMs: Number.isFinite(s.sampleRate) ? 1000 / s.sampleRate : 1000 });
  }
  if (!cands.length) throw new Error(`no source provides ${metric}`);
  const primary = cands[0]!;
  const hz = opts.gridHz ?? 10;
  const dt = 1000 / hz;
  const [r0, r1] = opts.range ?? [primary.stream.t[0]!, primary.stream.t[primary.stream.t.length - 1]!];
  const n = Math.max(0, Math.floor((r1 - r0) / dt) + 1);
  const comps = metric === 'position' ? 3 : 1;
  const grid = new Float64Array(n);
  const values = new Float64Array(n * comps).fill(NaN);
  const quality = new Uint8Array(n).fill(Q.INVALID);
  const origin = new Uint16Array(n);
  const origins = cands.map((c) => c.src.id);
  const reasons: (FallbackReason | null)[] = new Array(n).fill(null);
  const series: ComparisonSeries[] = cands.map((c) => ({ sourceId: c.src.id, kind: c.src.kind, values: new Float64Array(n * comps).fill(NaN), valid: new Uint8Array(n), coverage: 0 }));

  for (let k = 0; k < n; k++) {
    const x = r0 + k * dt;
    grid[k] = x;
    const evals = cands.map((c) => evaluate(c, x, o, metric));
    evals.forEach((e, ci) => {
      if (e.ok) {
        series[ci]!.values.set(e.v, k * comps);
        series[ci]!.valid[k] = 1;
      }
    });
    const ov = opts.overrides?.find((v) => x >= v.startMs && x < v.endMs);
    let order = cands.map((_, i) => i);
    if (ov) {
      const oi = cands.findIndex((c) => c.src.id === ov.sourceId);
      if (oi >= 0) order = [oi, ...order.filter((i) => i !== oi)];
    }
    const first = evals[0]!;
    if (!first.ok) reasons[k] = first.reason;
    for (const ci of order) {
      const e = evals[ci]!;
      if (!e.ok) continue;
      values.set(e.v, k * comps);
      origin[k] = ci;
      if (ci === 0) quality[k] = e.exact ? Q.MEASURED : Q.INTERPOLATED;
      else quality[k] = Q.FALLBACK;
      if (ov && ci !== 0) reasons[k] = 'user-override';
      break;
    }
  }
  series.forEach((s) => (s.coverage = n ? s.valid.reduce((a, b) => a + b, 0) / n : 0));

  // ---- notifications: contiguous runs where primary unusable
  const notifications: FallbackNotification[] = [];
  let k = 0;
  while (k < n) {
    if (quality[k] !== Q.FALLBACK && !(quality[k] === Q.INVALID && reasons[k])) {
      k++;
      continue;
    }
    const s = k;
    const used = quality[k] === Q.FALLBACK ? origin[k]! : -1;
    while (k < n && (quality[k] === Q.FALLBACK ? origin[k]! : quality[k] === Q.INVALID && reasons[k] ? -1 : -2) === used) k++;
    const e = k - 1;
    const durationMs = grid[e]! - grid[s]! + dt;
    if (durationMs < (opts.minNotifyMs ?? 0)) continue;
    const reasonCounts = new Map<FallbackReason, number>();
    for (let i = s; i <= e; i++) if (reasons[i]) reasonCounts.set(reasons[i]!, (reasonCounts.get(reasons[i]!) ?? 0) + 1);
    const reason = [...reasonCounts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'missing';
    const usedC = used >= 0 ? cands[used]! : null;
    const from = new Date(grid[s]!).toISOString().slice(11, 19);
    const to = new Date(grid[e]! + dt).toISOString().slice(11, 19);
    notifications.push({
      id: `fb_${metric}_${s}`,
      level: 'warning',
      metric,
      startMs: grid[s]!,
      endMs: grid[e]! + dt,
      durationMs,
      preferredSourceId: primary.src.id,
      preferredKind: primary.src.kind,
      usedSourceId: usedC?.src.id ?? null,
      usedKind: usedC?.src.kind ?? null,
      reason,
      message: usedC
        ? `${KIND_DE[primary.src.kind]}-Daten (${metric}) ${from}–${to} UTC nicht nutzbar (${REASON_DE[reason]}). Ersatzweise ${KIND_DE[usedC.src.kind]} verwendet – bitte Vergleich prüfen und Quelle bestätigen.`
        : `${KIND_DE[primary.src.kind]}-Daten (${metric}) ${from}–${to} UTC nicht nutzbar (${REASON_DE[reason]}). Keine Ersatzquelle verfügbar – Werte fehlen.`,
    });
  }

  const unit = metric === 'position' ? 'm (horizontal distance)' : primary.stream.units[metric === 'altitude' ? Math.min(2, primary.stream.units.length - 1) : 0] ?? '';
  const pairStats = (i0: number, i1: number): PairStats[] => {
    const out: PairStats[] = [];
    for (let a = 0; a < series.length; a++) {
      for (let b = a + 1; b < series.length; b++) {
        const A = series[a]!, B = series[b]!;
        let m = 0, sum = 0, sumAbs = 0, sq = 0, mx = 0;
        for (let i = i0; i <= i1; i++) {
          if (!A.valid[i] || !B.valid[i]) continue;
          const d = metric === 'position'
            ? haversine(A.values[i * 3]!, A.values[i * 3 + 1]!, B.values[i * 3]!, B.values[i * 3 + 1]!)
            : A.values[i]! - B.values[i]!;
          m++; sum += d; sumAbs += Math.abs(d); sq += d * d; mx = Math.max(mx, Math.abs(d));
        }
        out.push({ a: A.sourceId, b: B.sourceId, n: m, bias: m ? sum / m : NaN, meanAbs: m ? sumAbs / m : NaN, rms: m ? Math.sqrt(sq / m) : NaN, max: m ? mx : NaN, unit });
      }
    }
    return out;
  };
  const comparison: ComparisonDataset = {
    metric,
    components: metric === 'position' ? ['lat', 'lon', 'alt'] : [metric],
    grid,
    series,
    pairs: pairStats(0, n - 1),
    intervals: notifications.map((nt) => {
      const i0 = Math.max(0, Math.floor((nt.startMs - 10000 - r0) / dt));
      const i1 = Math.min(n - 1, Math.ceil((nt.endMs + 10000 - r0) / dt));
      const cov: Record<string, number> = {};
      const j0 = Math.max(0, Math.round((nt.startMs - r0) / dt)), j1 = Math.min(n - 1, Math.round((nt.endMs - r0) / dt) - 1);
      series.forEach((s) => {
        let c = 0;
        for (let i = j0; i <= j1; i++) c += s.valid[i]!;
        cov[s.sourceId] = (c / Math.max(1, j1 - j0 + 1));
      });
      return { notificationId: nt.id, startMs: nt.startMs, endMs: nt.endMs, pairs: pairStats(i0, i1), coverage: cov };
    }),
  };
  const usage: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const key = quality[i] === Q.INVALID ? 'none' : origins[origin[i]!]!;
    usage[key] = (usage[key] ?? 0) + 1 / n;
  }
  const merged: Stream = {
    key: metric,
    nativeKey: `merged(${cands.map((c) => c.src.kind).join('>')})`,
    kind: metric === 'position' ? 'geo' : 'scalar',
    components: comparison.components,
    units: metric === 'position' ? ['deg', 'deg', 'm'] : [unit],
    sampleRate: hz,
    t: grid,
    values,
    quality,
    origin,
    origins,
    meta: { preference, options: o },
  };
  return { merged, notifications, comparison, usage };
}

function rank(pref: SourceKind[], k: SourceKind): number {
  const i = pref.indexOf(k);
  return i < 0 ? 99 : i;
}
