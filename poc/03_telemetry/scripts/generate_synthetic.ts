// Generates synthetic test files into poc/sample_data/03_telemetry (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSkiDay, RESORTS } from '../src/synth/skiday.ts';
import { makeFenixFit, makeSlopes, makeGpx, makeKml, makeKmz, makeGeoJson, makeGpmfGps9, IDENTITY_CLOCK } from '../src/synth/generators.ts';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'sample_data', '03_telemetry');
mkdirSync(out, { recursive: true });

const sStart = Date.UTC(2026, 1, 14, 8, 30, 0);
const saalbach = generateSkiDay({ resort: RESORTS.saalbach!, startMs: sStart, runs: 6, rateHz: 10, seed: 1 });
const fStart = Date.UTC(2026, 1, 21, 8, 45, 0);
const flachau = generateSkiDay({ resort: RESORTS.flachau!, startMs: fStart, runs: 5, rateHz: 10, seed: 2 });

const files: [string, Buffer | string][] = [
  ['saalbach_fenix8.fit', makeFenixFit(saalbach, IDENTITY_CLOCK(sStart))],
  ['saalbach_fenix8_skew_+3400ms_40ppm.fit', makeFenixFit(saalbach, { a: 1 + 40e-6, bMs: 3400, originMs: sStart })],
  ['saalbach_fenix8_compressed_ts.fit', makeFenixFit(saalbach, IDENTITY_CLOCK(sStart), 7, 5)],
  ['saalbach.slopes', makeSlopes(saalbach, IDENTITY_CLOCK(sStart), 'pipe-noheader')],
  ['flachau.slopes', makeSlopes(flachau, IDENTITY_CLOCK(fStart), 'comma-header')],
  ['flachau_fenix8.fit', makeFenixFit(flachau, IDENTITY_CLOCK(fStart), 9)],
  ['saalbach.gpx', makeGpx(saalbach)],
  ['saalbach.kml', makeKml(saalbach)],
  ['saalbach.kmz', makeKmz(saalbach)],
  ['saalbach.geojson', makeGeoJson(saalbach)],
];
const gp = makeGpmfGps9(saalbach, { startMs: saalbach.actions[1]!.start - 30000, durS: 240, clock: IDENTITY_CLOCK(sStart), gaps: [[saalbach.actions[1]!.start + 60000, saalbach.actions[1]!.start + 95000]] });
files.push(['saalbach_hero13_gps9_gap.gpmf', Buffer.concat(gp.map((p) => p.data))]);
for (const [name, data] of files) {
  writeFileSync(join(out, name), data);
  console.log(name, typeof data === 'string' ? Buffer.byteLength(data) : data.length);
}
console.log('saalbach truth: samples', saalbach.t.length, 'duration h', ((saalbach.t.at(-1)! - saalbach.t[0]!) / 3.6e6).toFixed(2), 'actions', saalbach.actions.length);
console.log('flachau truth: samples', flachau.t.length, 'actions', flachau.actions.length);
