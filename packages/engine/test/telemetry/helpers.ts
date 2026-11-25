import { generateSkiDay, RESORTS, type TruthDay } from '../../src/telemetry/synth/skiday.ts';

export const S_START = Date.UTC(2026, 1, 14, 8, 30, 0);
export const F_START = Date.UTC(2026, 1, 21, 8, 45, 0);

let cacheS: TruthDay | undefined;
let cacheF: TruthDay | undefined;
export function saalbach(): TruthDay {
  return (cacheS ??= generateSkiDay({ resort: RESORTS.saalbach!, startMs: S_START, runs: 6, rateHz: 10, seed: 1 }));
}
export function flachau(): TruthDay {
  return (cacheF ??= generateSkiDay({ resort: RESORTS.flachau!, startMs: F_START, runs: 5, rateHz: 10, seed: 2 }));
}

export const REAL_MP4 = 'D:/x Ski bearbeitung/GX010257.MP4';
export const REAL_GPX = 'D:/x Ski bearbeitung/GX010257_1_GPS5.gpx';
export const REAL_SMALL = 'D:/gopro_import_bench/perf/gps.mp4';
