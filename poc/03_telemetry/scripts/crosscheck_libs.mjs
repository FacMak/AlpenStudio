// Cross-checks own parsers against third-party libraries (dev-only evaluation):
//  1. synthetic FIT files  -> official Garmin FIT SDK (@garmin/fitsdk) decoder
//  2. real GoPro GPMF      -> gopro-telemetry (ISC), fed with raw GPMF + MP4 sample timing
// Usage: node scripts/crosscheck_libs.mjs [gopro.mp4]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Decoder, Stream } from '@garmin/fitsdk';
import goproTelemetry from 'gopro-telemetry';
import { parseMp4, readTrackSamples } from '../src/mp4.ts';
import { parseGoProMp4 } from '../src/gpmf/decode.ts';
import { decodeFit, parseFit } from '../src/fit/decoder.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sd = join(here, '..', '..', 'sample_data', '03_telemetry');
const results = {};

// ---- 1. FIT vs Garmin SDK
for (const f of ['saalbach_fenix8.fit', 'flachau_fenix8.fit']) {
  const p = join(sd, f);
  if (!existsSync(p)) continue;
  const buf = readFileSync(p);
  const dec = new Decoder(Stream.fromBuffer(buf));
  const isFit = dec.isFIT();
  const integrity = dec.checkIntegrity();
  const { messages, errors } = new Decoder(Stream.fromBuffer(buf)).read({ includeUnknownData: true, mergeHeartRates: false });
  const rec = messages.recordMesgs ?? [];
  const own = parseFit(buf, f);
  const ownDec = decodeFit(buf);
  const ownRecords = ownDec.messages.filter((m) => m.global === 20);
  // compare first/last record lat/lon/speed/alt/hr + dev fields
  const sdkFirst = rec[0];
  const ownPos = own.streams.find((s) => s.key === 'position');
  const ownSpd = own.streams.find((s) => s.key === 'speed');
  let maxDiff = { lat: 0, lon: 0, alt: 0, speed: 0, time: 0 };
  for (let i = 0; i < rec.length; i++) {
    const r = rec[i];
    const lat = r.positionLat * (180 / 2 ** 31), lon = r.positionLong * (180 / 2 ** 31);
    maxDiff.lat = Math.max(maxDiff.lat, Math.abs(lat - ownPos.values[i * 3]));
    maxDiff.lon = Math.max(maxDiff.lon, Math.abs(lon - ownPos.values[i * 3 + 1]));
    maxDiff.alt = Math.max(maxDiff.alt, Math.abs(r.enhancedAltitude - ownPos.values[i * 3 + 2]));
    maxDiff.speed = Math.max(maxDiff.speed, Math.abs(r.enhancedSpeed - ownSpd.values[i]));
    maxDiff.time = Math.max(maxDiff.time, Math.abs(r.timestamp.getTime() - ownPos.t[i]));
  }
  results[f] = {
    sdkIsFit: isFit, sdkIntegrity: integrity, sdkErrors: errors.map(String),
    sdkRecordCount: rec.length, ownRecordCount: ownRecords.length,
    sdkLaps: messages.lapMesgs?.length, ownLaps: own.events.filter((e) => e.type === 'lap').length,
    sdkSessionSport: messages.sessionMesgs?.[0]?.sport, ownSport: own.meta.sport,
    sdkDevFieldsFirstRecord: sdkFirst?.developerFields, ownDevStreams: own.streams.filter((s) => s.key.startsWith('dev.')).map((s) => `${s.key}[${s.units[0]}]=${s.values[0]}`),
    sdkUnknownMesgKeys: Object.keys(messages).filter((k) => /^\d+$/.test(k)).map((k) => `${k}:${messages[k].length}`),
    sdkFieldDescriptions: messages.fieldDescriptionMesgs?.map((m) => m.fieldName),
    maxAbsDiffOwnVsSdk: maxDiff,
  };
}

// ---- 2. GoPro GPMF vs gopro-telemetry
const mp4 = process.argv[2] ?? 'D:/x Ski bearbeitung/GX010257.MP4';
if (existsSync(mp4)) {
  const info = parseMp4(mp4);
  const tr = info.tracks.find((t) => t.format === 'gpmd');
  const bufs = readTrackSamples(mp4, tr);
  const rawData = Buffer.concat(bufs);
  const timing = {
    frameDuration: 1001 / 120000,
    start: info.creationTime,
    samples: tr.samples.map((s) => ({ cts: (s.dts / tr.timescale) * 1000, duration: (s.duration / tr.timescale) * 1000 })),
  };
  const t0 = performance.now();
  const gt = await goproTelemetry({ rawData, timing }, { stream: ['GPS5'], repeatSticky: true, GPS5Fix: 0, GPS5Precision: 9999 });
  const gtMs = performance.now() - t0;
  const dev = Object.values(gt)[0];
  const gps = dev.streams.GPS5.samples;
  const own = parseGoProMp4(mp4);
  const pos = own.source.streams.find((s) => s.key === 'position');
  let maxPos = 0, n = Math.min(gps.length, pos.t.length);
  const dts = [];
  for (let i = 0; i < n; i++) {
    maxPos = Math.max(maxPos, Math.abs(gps[i].value[0] - pos.values[i * 3]), Math.abs(gps[i].value[1] - pos.values[i * 3 + 1]));
    dts.push(gps[i].date ? new Date(gps[i].date).getTime() - pos.t[i] : NaN);
  }
  dts.sort((a, b) => a - b);
  results.gopro = {
    file: mp4,
    goproTelemetryMs: Math.round(gtMs),
    gtDevice: dev['device name'],
    gtGps5Samples: gps.length,
    ownGps5Samples: pos.t.length,
    maxAbsLatLonDiffDeg: maxPos,
    timeDiffGtMinusOwnMs: { min: dts[0], median: dts[dts.length >> 1], max: dts[dts.length - 1] },
    gtFirstDate: gps[0]?.date, ownFirst: new Date(pos.t[0]).toISOString(),
  };
}
mkdirSync(join(here, '..', 'results'), { recursive: true });
writeFileSync(join(here, '..', 'results', 'crosscheck_libs.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
