/**
 * Telemetry -> widget data binding.
 *  - Samples engine `Stream`s (PoC 3 model, t in ms UTC) at a widget time in seconds.
 *  - Linear interpolation between samples; quality = worst of the samples involved.
 *  - Gap > maxGapS or outside the stream -> 'missing' (never invent values).
 *  - Smoothing is a centered window in SECONDS over source samples (FPS-independent).
 *  - Unit conversion to the display unit.
 */
import { Q, type Stream } from '../../../../packages/engine/src/telemetry/model.ts';
import type { BindingDef, Unit } from './schema.ts';

export type Quality = 'measured' | 'interpolated' | 'estimated' | 'fallback' | 'missing';
const QNAME: Quality[] = ['measured', 'interpolated', 'estimated', 'fallback', 'missing'];

export interface Sample {
  value: number | null;
  quality: Quality;
  /** origin label for fallback samples (e.g. 'garmin') */
  origin?: string;
  unit: string;
}

export interface TelemetryView {
  /** UTC ms that corresponds to widget/sequence time 0 */
  originMs: number;
  streams: Map<string, Stream>;
}

export function makeView(originMs: number, streams: Stream[]): TelemetryView {
  return { originMs, streams: new Map(streams.map((s) => [s.key, s])) };
}

/** index of last sample with t <= tq, or -1 */
export function lowerIndex(t: Float64Array, tq: number): number {
  let lo = 0, hi = t.length - 1;
  if (t.length === 0 || tq < t[0]!) return -1;
  if (tq >= t[hi]!) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t[mid]! <= tq) lo = mid; else hi = mid - 1;
  }
  return lo;
}

const qOf = (s: Stream, i: number) => (s.quality[i]! >= Q.INVALID ? 4 : s.quality[i]!);

function rawAt(s: Stream, comp: number, tq: number, maxGapMs: number): { v: number | null; q: number; o?: number } {
  const n = s.t.length;
  const i = lowerIndex(s.t, tq);
  const nc = s.components.length;
  if (i < 0) return { v: null, q: 4 };
  if (i === n - 1) {
    if (tq - s.t[i]! > maxGapMs / 2) return { v: null, q: 4 };
    return { v: s.values[i * nc + comp]!, q: qOf(s, i), o: s.origin?.[i] };
  }
  const t0 = s.t[i]!, t1 = s.t[i + 1]!;
  if (t1 - t0 > maxGapMs) {
    // inside a gap: only accept if (nearly) on a sample
    if (tq - t0 <= 1) return { v: s.values[i * nc + comp]!, q: qOf(s, i), o: s.origin?.[i] };
    return { v: null, q: 4 };
  }
  const q = Math.max(qOf(s, i), qOf(s, i + 1));
  if (q >= 4) return { v: null, q: 4 };
  const w = t1 > t0 ? (tq - t0) / (t1 - t0) : 0;
  const v = s.values[i * nc + comp]! * (1 - w) + s.values[(i + 1) * nc + comp]! * w;
  const o = s.origin ? (w < 0.5 ? s.origin[i] : s.origin[i + 1]) : undefined;
  return { v, q, o };
}

export function sampleStream(s: Stream, comp: number, tq: number, smoothingS: number, maxGapS: number): { value: number | null; quality: Quality; origin?: string } {
  const maxGapMs = maxGapS * 1000;
  if (smoothingS <= 0) {
    const r = rawAt(s, comp, tq, maxGapMs);
    return { value: r.v, quality: QNAME[r.q]!, origin: r.o !== undefined ? s.origins?.[r.o] : undefined };
  }
  // centered window over source samples + the interpolated value at tq (so the window is never empty)
  const center = rawAt(s, comp, tq, maxGapMs);
  if (center.v === null) return { value: null, quality: 'missing' };
  const half = (smoothingS * 1000) / 2;
  const nc = s.components.length;
  let i = lowerIndex(s.t, tq - half) + 1;
  let sum = center.v, cnt = 1, worst = center.q;
  for (; i < s.t.length && s.t[i]! <= tq + half; i++) {
    const q = qOf(s, i);
    if (q >= 4) continue;
    sum += s.values[i * nc + comp]!; cnt++;
    if (q > worst) worst = q;
  }
  return { value: sum / cnt, quality: QNAME[worst]!, origin: center.o !== undefined ? s.origins?.[center.o] : undefined };
}

// ---------------------------------------------------------------- units
const CONV: Record<string, Record<string, (v: number) => number>> = {
  'm/s': { 'km/h': (v) => v * 3.6, mph: (v) => v * 2.2369362921, kn: (v) => v * 1.9438444924, 'm/s': (v) => v },
  m: { ft: (v) => v * 3.280839895, km: (v) => v / 1000, mi: (v) => v / 1609.344, m: (v) => v },
  'm/s2': { g: (v) => v / 9.80665, 'm/s2': (v) => v },
  g: { 'm/s2': (v) => v * 9.80665, g: (v) => v },
  C: { F: (v) => v * 1.8 + 32, C: (v) => v },
  bpm: { bpm: (v) => v },
};

export function convertUnit(v: number, from: string, to: Unit | undefined): number {
  if (!to || to === 'none' || from === to) return v;
  const f = CONV[normUnit(from)]?.[to];
  if (!f) throw new Error(`no unit conversion ${from} -> ${to}`);
  return f(v);
}

function normUnit(u: string): string {
  if (u === 'm/s²' || u === 'm/s^2') return 'm/s2';
  if (u === '°C' || u === 'degC') return 'C';
  return u;
}

/** Evaluate a binding at widget time tS (seconds since sequence start). */
export function sampleBinding(view: TelemetryView, b: BindingDef, tS: number): Sample {
  const tq = view.originMs + tS * 1000;
  if (b.stream === 'gforce') {
    const acc = view.streams.get('accl');
    if (!acc) return { value: null, quality: 'missing', unit: b.unit ?? 'g' };
    const xs = [0, 1, 2].map((c) => sampleStream(acc, c, tq, b.smoothingS, b.maxGapS));
    if (xs.some((x) => x.value === null)) return { value: null, quality: 'missing', unit: 'g' };
    // lateral/longitudinal g (gravity on the 3rd axis removed by using x,y only)
    const comp = b.component === 1 ? xs[1]!.value! : b.component === 2 ? Math.hypot(xs[0]!.value!, xs[1]!.value!) : xs[0]!.value!;
    const worst = xs.map((x) => QNAME.indexOf(x.quality)).reduce((a, c) => Math.max(a, c), 0);
    return { value: comp / 9.80665, quality: QNAME[worst]!, unit: 'g' };
  }
  const s = view.streams.get(b.stream);
  if (!s) return { value: null, quality: 'missing', unit: b.unit ?? '' };
  const r = sampleStream(s, b.component, tq, b.smoothingS, b.maxGapS);
  const srcUnit = s.units[b.component] ?? s.units[0] ?? '';
  const value = r.value === null ? null : convertUnit(r.value, srcUnit, b.unit);
  return { value, quality: r.quality, origin: r.origin, unit: b.unit && b.unit !== 'none' ? b.unit : srcUnit };
}

export function formatSample(s: Sample, b: Pick<BindingDef, 'decimals' | 'prefix' | 'suffix'>, q: { interpolatedPrefix: string; estimatedPrefix: string; missingText: string }): string {
  if (s.value === null || s.quality === 'missing') return q.missingText;
  const p = s.quality === 'interpolated' ? q.interpolatedPrefix : s.quality === 'estimated' ? q.estimatedPrefix : '';
  return `${p}${b.prefix}${s.value.toFixed(b.decimals)}${b.suffix}`;
}
