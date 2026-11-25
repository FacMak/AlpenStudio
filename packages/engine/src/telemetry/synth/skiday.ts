/**
 * Deterministic synthetic ski-day "ground truth" (lifts, queues, runs with turns
 * and stops, heart rate). Used to generate Garmin FIT / Slopes / GoPro test data
 * with KNOWN clock offsets/drift. Synthetic ≠ real device data.
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Resort {
  name: string;
  lat0: number;
  lon0: number;
  valleyAlt: number;
  topAlt: number;
  /** top station offset from valley in metres (east, north) */
  topEN: [number, number];
}

export const RESORTS: Record<string, Resort> = {
  saalbach: { name: 'Saalbach Hinterglemm Leogang Fieberbrunn', lat0: 47.3913, lon0: 12.6364, valleyAlt: 1003, topAlt: 1984, topEN: [-1800, 2300] },
  flachau: { name: 'Snow Space Salzburg – Flachau (Salzburger Sportwelt)', lat0: 47.3434, lon0: 13.3922, valleyAlt: 925, topAlt: 1980, topEN: [2600, -1900] },
};

export interface TruthDay {
  resort: Resort;
  rateHz: number;
  t: Float64Array; // ms UTC
  lat: Float64Array;
  lon: Float64Array;
  alt: Float64Array;
  speed: Float64Array; // 2D m/s
  hr: Float64Array;
  phase: Uint8Array; // 0 queue/pause, 1 lift, 2 run
  actions: { type: 'Lift' | 'Run'; start: number; end: number; n: number; vertical: number; distance: number; maxSpeed: number }[];
}

const M_PER_DEG_LAT = 111320;

export function generateSkiDay(opts: { resort: Resort; startMs: number; runs: number; rateHz?: number; seed?: number }): TruthDay {
  const rate = opts.rateHz ?? 10;
  const dt = 1 / rate;
  const rnd = mulberry32(opts.seed ?? 42);
  const R = opts.resort;
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((R.lat0 * Math.PI) / 180);
  const T: number[] = [], E: number[] = [], N: number[] = [], A: number[] = [], S: number[] = [], H: number[] = [], P: number[] = [];
  let e = 0, n = 0, alt = R.valleyAlt, hr = 80;
  let time = 0; // s
  const actions: TruthDay['actions'] = [];
  const emit = (spd: number, phase: number, hrTarget: number) => {
    hr += (hrTarget - hr) * 0.02 / (rate / 10) + (rnd() - 0.5) * 0.3;
    T.push(opts.startMs + time * 1000);
    E.push(e); N.push(n); A.push(alt); S.push(spd); H.push(hr); P.push(phase);
    time += dt;
  };
  for (let r = 0; r < opts.runs; r++) {
    // queue: 40..150 s shuffling
    const q = 40 + rnd() * 110;
    for (let k = 0; k < q * rate; k++) emit(Math.max(0, 0.25 + 0.25 * Math.sin(k / rate) + (rnd() - 0.5) * 0.1), 0, 95);
    // lift: straight to top, ~5 m/s with occasional stop
    const [te, tn] = R.topEN;
    const liftLen = Math.hypot(te - e, tn - n);
    const liftStart = time;
    let d = 0;
    const stopAt = liftLen * (0.3 + rnd() * 0.4);
    let stopped = false;
    const startE = e, startN = n, startAlt = alt;
    let vmax = 0;
    while (d < liftLen) {
      let v = 5 + 0.1 * Math.sin(time / 7);
      if (!stopped && d > stopAt) {
        const stopDur = 15 + rnd() * 30;
        for (let k = 0; k < stopDur * rate; k++) emit(0, 1, 88);
        stopped = true;
      }
      d += v * dt;
      const f = Math.min(1, d / liftLen);
      e = startE + (te - startE) * f;
      n = startN + (tn - startN) * f;
      alt = startAlt + (R.topAlt - startAlt) * f;
      vmax = Math.max(vmax, v);
      emit(v, 1, 90);
    }
    actions.push({ type: 'Lift', start: opts.startMs + liftStart * 1000, end: opts.startMs + time * 1000, n: r + 1, vertical: R.topAlt - startAlt, distance: liftLen, maxSpeed: vmax });
    // short pause at top
    for (let k = 0; k < (20 + rnd() * 60) * rate; k++) emit(Math.max(0, (rnd() - 0.5) * 0.3 + 0.2), 0, 100);
    // run: integrate with turns back to valley
    const runStart = time;
    const total = Math.hypot(e, n);
    let v = 4;
    let vTarget = 12;
    let travelled = 0;
    const turnPeriod = 5 + rnd() * 5;
    const turnAmp = 0.5 + rnd() * 0.4;
    let pauseDone = false;
    vmax = 0;
    while (Math.hypot(e, n) > 15) {
      if (rnd() < 0.02 / rate * 10) vTarget = 6 + rnd() * 16; // regime changes
      v += (vTarget - v) * 0.08 * dt * 10 / 10 + (rnd() - 0.5) * 0.15;
      v = Math.max(1.5, Math.min(24, v));
      const remaining = Math.hypot(e, n);
      if (!pauseDone && remaining < total * 0.55) {
        // decelerate + stop on the slope
        for (let s = v; s > 0; s -= 2 * dt) emit(s, 2, 130);
        for (let k = 0; k < (20 + rnd() * 40) * rate; k++) emit(0, 2, 115);
        pauseDone = true;
        v = 1.5;
      }
      const bearing = Math.atan2(-e, -n);
      const hdg = bearing + turnAmp * Math.sin((2 * Math.PI * (time - runStart)) / turnPeriod);
      e += v * Math.sin(hdg) * dt;
      n += v * Math.cos(hdg) * dt;
      travelled += v * dt;
      const frac = Math.max(0, Math.min(1, Math.hypot(e, n) / total));
      alt = R.valleyAlt + (R.topAlt - R.valleyAlt) * frac + 3 * Math.sin(travelled / 80);
      // speed oscillates with turns (slower at turn apex)
      const vInst = v * (1 - 0.15 * Math.abs(Math.sin((2 * Math.PI * (time - runStart)) / turnPeriod)));
      vmax = Math.max(vmax, vInst);
      emit(vInst, 2, 135 + vInst * 1.5);
    }
    e = 0; n = 0; alt = R.valleyAlt;
    actions.push({ type: 'Run', start: opts.startMs + runStart * 1000, end: opts.startMs + time * 1000, n: r + 1, vertical: R.topAlt - R.valleyAlt, distance: travelled, maxSpeed: vmax });
  }
  // physical plausibility: no speed discontinuities (lifts/skiers accelerate over seconds).
  // Slew-rate limit |dv/dt| <= 2.5 m/s^2 (forward + backward pass = symmetric, no time shift).
  const maxDv = 2.5 * dt;
  for (let i = 1; i < S.length; i++) if (Math.abs(S[i]! - S[i - 1]!) > maxDv) S[i] = S[i - 1]! + Math.sign(S[i]! - S[i - 1]!) * maxDv;
  for (let i = S.length - 2; i >= 0; i--) if (Math.abs(S[i]! - S[i + 1]!) > maxDv) S[i] = S[i + 1]! + Math.sign(S[i]! - S[i + 1]!) * maxDv;
  const lat = Float64Array.from(N, (x) => R.lat0 + x / M_PER_DEG_LAT);
  const lon = Float64Array.from(E, (x) => R.lon0 + x / mPerDegLon);
  return { resort: R, rateHz: rate, t: Float64Array.from(T), lat, lon, alt: Float64Array.from(A), speed: Float64Array.from(S), hr: Float64Array.from(H), phase: Uint8Array.from(P), actions };
}

/** Linear interpolation of a truth channel at arbitrary times (ms). */
export function sampleAt(truth: TruthDay, ch: Float64Array, tMs: number): number {
  const t0 = truth.t[0]!;
  const f = ((tMs - t0) / 1000) * truth.rateHz;
  if (f <= 0) return ch[0]!;
  const i = Math.floor(f);
  if (i >= ch.length - 1) return ch[ch.length - 1]!;
  const w = f - i;
  return ch[i]! * (1 - w) + ch[i + 1]! * w;
}

/**
 * Observe truth with a device clock: t_ref = a * (t_src - origin) + b + origin.
 * Returns device timestamps (regular grid in device clock) and the true times they correspond to.
 */
export function deviceClockGrid(truth: TruthDay, opts: { rateHz: number; a: number; bMs: number; originMs: number }): { tSrc: Float64Array; tTrue: Float64Array } {
  const startTrue = truth.t[0]!;
  const endTrue = truth.t[truth.t.length - 1]!;
  const toSrc = (tr: number) => (tr - opts.originMs - opts.bMs) / opts.a + opts.originMs;
  const s0 = Math.ceil(toSrc(startTrue) / 1000 * opts.rateHz) / opts.rateHz * 1000;
  const s1 = toSrc(endTrue);
  const n = Math.floor(((s1 - s0) / 1000) * opts.rateHz);
  const tSrc = new Float64Array(n);
  const tTrue = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    tSrc[i] = s0 + (i * 1000) / opts.rateHz;
    tTrue[i] = opts.a * (tSrc[i]! - opts.originMs) + opts.bMs + opts.originMs;
  }
  return { tSrc, tTrue };
}
