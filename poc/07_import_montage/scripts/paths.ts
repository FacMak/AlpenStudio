import path from 'node:path';

export const POC = path.resolve(import.meta.dirname, '..');
export const SAMPLE = process.env.TELEMYRA_P7_SAMPLE ?? path.resolve(POC, '..', 'sample_data', '07_import_montage');
export const RESULTS = path.join(POC, 'results');
/** READ-ONLY real camera files */
export const REAL_GX = process.env.TELEMYRA_REAL_GX ?? 'D:/x Ski bearbeitung/GX010257.MP4';
export const REAL_CLIP4K = 'D:/gopro_import_bench/perf/clip4k.MP4';
export const REAL_BASE = 'D:/gopro_import_bench/perf/base.mp4';
const T3 = path.resolve(POC, '..', 'sample_data', '03_telemetry');
export const TELEMETRY_SAMPLES: [string, string][] = [
  [path.join(T3, 'saalbach_fenix8.fit'), 'GARMIN/Activity/2026-11-25-09-30-00.fit'],
  [path.join(T3, 'saalbach.slopes'), 'slopes/saalbach.slopes'],
  [path.join(T3, 'saalbach.kmz'), 'slopes/saalbach.kmz'],
  [path.join(T3, 'saalbach.gpx'), 'slopes/saalbach.gpx'],
];
