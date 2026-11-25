/**
 * Demo telemetry for PoC 8 renders/tests, built from the PoC-3 synthetic ski day (engine synth) and
 * converted into engine `Stream`s with deliberate data-quality cases:
 *   speed    : measured, with an interpolated span and a hard gap (missing)
 *   heart_rate: GoPro has none -> fallback samples from 'garmin' (origin)
 *   altitude : measured, one estimated span
 *   accl     : synthetic 200 Hz-ish (here 50 Hz) accelerometer with turns
 */
import { generateSkiDay, RESORTS } from '../../../../packages/engine/src/telemetry/synth/skiday.ts';
import { makeStream, Q, type Stream } from '../../../../packages/engine/src/telemetry/model.ts';
import { makeView, type TelemetryView } from './data.ts';

export interface DemoTelemetry { view: TelemetryView; streams: Stream[]; durationS: number }

export function demoTelemetry(opts: { durationS?: number; seed?: number } = {}): DemoTelemetry {
  const startMs = Date.UTC(2026, 0, 15, 9, 0, 0);
  const day = generateSkiDay({ resort: RESORTS.saalbach!, startMs, runs: 2, rateHz: 10, seed: opts.seed ?? 42 });
  const run = day.actions.find((a) => a.type === 'Run')!;
  const durationS = opts.durationS ?? 60;
  const t0 = run.start + 5000;
  const i0 = day.t.findIndex((t) => t >= t0);
  const n = Math.min(day.t.length - i0, Math.round(durationS * day.rateHz) + 20);
  const idx = Array.from({ length: n }, (_, k) => i0 + k);
  const T = idx.map((i) => day.t[i]!);
  const rel = (i: number) => (T[i]! - t0) / 1000;

  // speed: interpolated 10..14 s, gap (removed samples) 30..33 s
  const sT: number[] = [], sV: number[] = [], sQ: number[] = [];
  idx.forEach((i, k) => {
    const r = rel(k);
    if (r > 30 && r < 33) return;
    sT.push(T[k]!); sV.push(day.speed[i]!); sQ.push(r >= 10 && r <= 14 ? Q.INTERPOLATED : Q.MEASURED);
  });
  const speed = makeStream({ key: 'speed', nativeKey: 'GPS9[speed2d]', kind: 'scalar', components: ['speed'], units: ['m/s'], t: sT, values: sV, quality: sQ });

  const altitude = makeStream({
    key: 'altitude', nativeKey: 'GPS9[alt]', kind: 'scalar', components: ['alt'], units: ['m'], t: T,
    values: idx.map((i) => day.alt[i]!), quality: idx.map((_, k) => (rel(k) >= 40 && rel(k) <= 45 ? Q.ESTIMATED : Q.MEASURED)),
  });

  // HR: 1 Hz from garmin (fallback, GoPro has no HR); first 20 s measured by a (hypothetical) chest strap
  const hT: number[] = [], hV: number[] = [], hQ: number[] = [], hO: number[] = [];
  for (let k = 0; k < n; k += 10) { const r = rel(k); hT.push(T[k]!); hV.push(Math.round(day.hr[idx[k]!]! + 15)); hQ.push(r < 20 ? Q.MEASURED : Q.FALLBACK); hO.push(r < 20 ? 0 : 1); }
  const heart = makeStream({ key: 'heart_rate', nativeKey: 'record.heart_rate', kind: 'scalar', components: ['hr'], units: ['bpm'], t: hT, values: hV, quality: hQ, origin: Uint16Array.from(hO), origins: ['hrm', 'garmin'] });

  const position = makeStream({
    key: 'position', nativeKey: 'GPS9[lat,lon,alt]', kind: 'geo', components: ['lat', 'lon', 'alt'], units: ['deg', 'deg', 'm'], t: T,
    values: idx.flatMap((i) => [day.lat[i]!, day.lon[i]!, day.alt[i]!]),
    quality: idx.map((_, k) => (rel(k) > 30 && rel(k) < 33 ? Q.INTERPOLATED : Q.MEASURED)),
  });

  // accelerometer 50 Hz: carving turns ~0.5 Hz, lateral +-1.2 g, longitudinal small, gravity on z
  const aT: number[] = [], aV: number[] = [];
  for (let ms = 0; ms <= durationS * 1000 + 2000; ms += 20) {
    const s = ms / 1000;
    aT.push(t0 + ms);
    aV.push(1.2 * 9.80665 * Math.sin(2 * Math.PI * 0.5 * s), 0.3 * 9.80665 * Math.sin(2 * Math.PI * 0.23 * s + 1), 9.80665);
  }
  const accl = makeStream({ key: 'accl', nativeKey: 'ACCL', kind: 'vector', components: ['x', 'y', 'z'], units: ['m/s2', 'm/s2', 'm/s2'], t: aT, values: aV });

  const streams = [speed, altitude, heart, position, accl];
  return { view: makeView(t0, streams), streams, durationS };
}
