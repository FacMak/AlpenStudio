// PoC 3 measurement script: real GoPro clip + GPX cross-check, storage benchmark, synthetic sync/fallback metrics.
// Read-only on all input files. Output: results/real_results.json (+ console).
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMp4, readTrackSamples } from '../src/mp4.ts';
import { parseGoProMp4 } from '../src/gpmf/decode.ts';
import { parseKlv } from '../src/gpmf/klv.ts';
import { parseGpx } from '../src/parsers/gpx.ts';
import { parseFit } from '../src/fit/decoder.ts';
import { parseSlopes } from '../src/parsers/slopes.ts';
import { getStream, component, type TelemetrySource } from '../src/model.ts';
import { estimateSync, speedSeries, xcorr, modelError, validSeries, derivedSpeed } from '../src/sync.ts';
import { resolveMetric } from '../src/fallback.ts';
import { writeTlmy, readTlmy, writeJson, readJson, writeNdjson, compareSources, gzipSize, type Codec } from '../src/store.ts';
import { haversine } from '../src/parsers/common.ts';
import { decodeGpmf } from '../src/gpmf/decode.ts';
import { generateSkiDay, RESORTS } from '../src/synth/skiday.ts';
import { makeFenixFit, makeSlopes, makeGpmfGps9, IDENTITY_CLOCK } from '../src/synth/generators.ts';

const here = dirname(fileURLToPath(import.meta.url));
const MP4 = process.argv[2] ?? 'D:/x Ski bearbeitung/GX010257.MP4';
const GPX = process.argv[3] ?? 'D:/x Ski bearbeitung/GX010257_1_GPS5.gpx';
const tmp = join(here, '..', '..', 'sample_data', '03_telemetry');
mkdirSync(tmp, { recursive: true });
const out: Record<string, unknown> = { node: process.version, date: new Date().toISOString() };
const ms = (t0: number) => +(performance.now() - t0).toFixed(1);
const r3 = (x: number) => +x.toFixed(3);

let gopro: TelemetrySource | undefined;
if (existsSync(MP4)) {
  // ---- A1: MP4 sample table path
  const runs: number[] = [];
  let res!: ReturnType<typeof parseGoProMp4>;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    res = parseGoProMp4(MP4);
    runs.push(ms(t0));
  }
  gopro = res.source;
  const info = parseMp4(MP4);
  const tr = info.tracks.find((t) => t.format === 'gpmd')!;
  const bufs = readTrackSamples(MP4, tr);
  const gpmfBytes = Buffer.concat(bufs);
  const fix = getStream(gopro, 'gps.fix')!, dop = getStream(gopro, 'gps.dop')!;
  const hist = (a: Float64Array) => [...a].reduce<Record<string, number>>((h, v) => ((h[String(v)] = (h[String(v)] ?? 0) + 1), h), {});
  const pos = getStream(gopro, 'position')!;
  const firstGpsu = getStream(gopro, 'native.GPSU')!;
  // timezone / camera clock check: creation_time (local wall clock) vs GNSS-derived start
  const ctime = info.creationTime!.getTime();
  const utcStart = pos.t[0]! - 0; // first GPS sample UTC (approx = recording start + ~20 ms)
  const diffMin = (ctime - utcStart) / 60000;
  const tzMin = Math.round(diffMin / 15) * 15;
  out.gopro = {
    file: MP4,
    fileSizeBytes: statSync(MP4).size,
    device: { ...gopro.device, serial: gopro.device.serial ? gopro.device.serial.slice(0, 4) + '…(masked)' : undefined },
    timing: res.timing,
    parseRunsMs: runs,
    breakdownMs: { mp4: r3(res.mp4ParseMs), read: r3(res.readMs), decode: r3(res.decodeMs) },
    gpmd: { samples: tr.samples.length, bytes: gpmfBytes.length, timescale: tr.timescale, firstDuration: tr.samples[0]!.duration },
    accounting: res.accounting,
    rawRecords: gopro.raw.length,
    streams: gopro.streams.map((s) => ({ key: s.key, native: s.nativeKey, n: s.t.length, hz: r3(s.sampleRate), comps: s.components.join(','), units: s.units.join(','), stnm: (s.meta as { stnm?: string } | undefined)?.stnm })),
    gps: {
      fixHistogram: hist(fix.values),
      dopMinMax: [Math.min(...dop.values), Math.max(...dop.values)],
      firstSampleUtc: new Date(pos.t[0]!).toISOString(),
      lastSampleUtc: new Date(pos.t[pos.t.length - 1]!).toISOString(),
      utcOffsetSpreadMs: res.timing.utcOffsetSpreadMs,
      firstPayloadGpsuMinusDerivedMs: firstGpsu.values[0]! - pos.t[0]!,
      latRange: [Math.min(...component(pos, 0)), Math.max(...component(pos, 0))],
      altRange: [Math.min(...component(pos, 2)), Math.max(...component(pos, 2))],
      maxSpeed2d: Math.max(...component(getStream(gopro, 'speed')!, 0)),
    },
    clockCheck: {
      mp4CreationTimeRaw: info.creationTime!.toISOString(),
      creationMinusGnssStartMin: r3(diffMin),
      inferredTimezoneMin: tzMin,
      cameraClockErrorS: r3((ctime - utcStart) / 1000 - tzMin * 60),
    },
  };
  // ---- A2: ffmpeg extraction path (compare bytes + speed)
  const binPath = join(tmp, 'GX010257_gpmd_ffmpeg.bin');
  try {
    const t0 = performance.now();
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', MP4, '-map', '0:3', '-c', 'copy', '-f', 'rawvideo', binPath]);
    const ffMs = ms(t0);
    const ff = readFileSync(binPath);
    const t1 = performance.now();
    const pk = execFileSync('ffprobe', ['-v', 'error', '-select_streams', '3', '-show_entries', 'packet=pts_time,duration_time,size', '-of', 'csv=p=0', MP4]).toString().trim().split(/\r?\n/);
    const probeMs = ms(t1);
    // parse the ffmpeg blob (no timing) to ensure it decodes identically
    const devc = parseKlv(ff).filter((k) => k.key === 'DEVC').length;
    out.ffmpegPath = { extractMs: ffMs, ffprobePacketsMs: probeMs, bytes: ff.length, identicalToSampleTable: ff.equals(gpmfBytes), devcCount: devc, ffprobePackets: pk.length, ffprobeFirst: pk[0] };
    rmSync(binPath);
  } catch (e) {
    out.ffmpegPath = { error: String(e) };
  }
}

// ---- B: GPX cross-check
if (gopro && existsSync(GPX)) {
  const gpx = parseGpx(readFileSync(GPX, 'utf8'), 'GX010257_1_GPS5.gpx');
  const gp = getStream(gpx, 'position')!;
  const mp = getStream(gopro, 'position')!;
  // exact coordinate matching (GPX rounded to 7 decimals) -> time differences
  const key = (lat: number, lon: number, alt: number) => `${lat.toFixed(7)},${lon.toFixed(7)},${alt.toFixed(3)}`;
  const idx = new Map<string, number[]>();
  for (let i = 0; i < mp.t.length; i++) {
    const k = key(mp.values[i * 3]!, mp.values[i * 3 + 1]!, mp.values[i * 3 + 2]!);
    (idx.get(k) ?? idx.set(k, []).get(k)!).push(i);
  }
  const dts: number[] = [];
  let matched = 0, maxPosErr = 0;
  for (let i = 0; i < gp.t.length; i++) {
    const c = idx.get(key(gp.values[i * 3]!, gp.values[i * 3 + 1]!, gp.values[i * 3 + 2]!));
    if (!c) continue;
    matched++;
    // choose the candidate closest in time
    let best = c[0]!;
    for (const j of c) if (Math.abs(mp.t[j]! - gp.t[i]!) < Math.abs(mp.t[best]! - gp.t[i]!)) best = j;
    dts.push(gp.t[i]! - mp.t[best]!);
    maxPosErr = Math.max(maxPosErr, haversine(gp.values[i * 3]!, gp.values[i * 3 + 1]!, mp.values[best * 3]!, mp.values[best * 3 + 1]!));
  }
  dts.sort((a, b) => a - b);
  const q = (p: number) => r3(dts[Math.floor(p * (dts.length - 1))]!);
  // dedupe check: consecutive identical GPS5 positions
  let dup = 0;
  for (let i = 1; i < mp.t.length; i++) if (mp.values[i * 3] === mp.values[(i - 1) * 3] && mp.values[i * 3 + 1] === mp.values[(i - 1) * 3 + 1] && mp.values[i * 3 + 2] === mp.values[(i - 1) * 3 + 2]) dup++;
  // xcorr: GPX-derived speed vs GPMF GPS5 2D speed, and GPMF derived speed (same method) for a fair comparison
  const gpxSpeed = derivedSpeed(gp);
  const gpmfSpeedNative = validSeries(getStream(gopro, 'speed')!, 0);
  // GoPro GPS5 samples all flagged INVALID (GPSF=0) -> use raw values for cross-check
  const allSpeed = { t: getStream(gopro, 'speed')!.t, v: component(getStream(gopro, 'speed')!, 0) };
  const posAll = { ...mp, quality: new Uint8Array(mp.t.length) };
  const gpmfDerived = derivedSpeed(posAll);
  const x1 = xcorr(allSpeed, gpxSpeed, { lagMinMs: -5000, lagMaxMs: 5000, dtMs: 50, smoothMs: 1000 });
  const x2 = xcorr(gpmfDerived, gpxSpeed, { lagMinMs: -5000, lagMaxMs: 5000, dtMs: 50, smoothMs: 1000 });
  out.gpxCrossCheck = {
    gpxPoints: gp.t.length,
    gpmfGps5Samples: mp.t.length,
    gpmfConsecutiveDuplicatePositions: dup,
    exactCoordinateMatches: matched,
    maxPosErrOfMatchesM: r3(maxPosErr),
    timeDiffGpxMinusOwnMs: { min: q(0), p05: q(0.05), median: q(0.5), p95: q(0.95), max: q(1) },
    gpxFirst: new Date(gp.t[0]!).toISOString(),
    ownFirst: new Date(mp.t[0]!).toISOString(),
    gpmfNativeSpeedValidSamples: gpmfSpeedNative.t.length,
    xcorrGpxDerivedVsGpmfSpeed2d: { lagMs: r3(x1.lagMs), corr: r3(x1.corr) },
    xcorrGpxDerivedVsGpmfDerived: { lagMs: r3(x2.lagMs), corr: r3(x2.corr) },
    gpxRawExtensions: gpx.raw.length,
  };
}

// ---- B2: "GoPro verwenden" on the real clip (GPSF=0 for the whole clip)
if (gopro) {
  const fb = resolveMetric([gopro], 'position', ['gopro', 'garmin', 'slopes'], { minNotifyMs: 1000 });
  out.realFallback = {
    notifications: fb.notifications.map((n) => ({ reason: n.reason, used: n.usedKind, durationS: n.durationMs / 1000, message: n.message })),
    usage: fb.usage,
    note: 'no Garmin/Slopes file of 2024-02-04 available -> no replacement; positions jump up to km (derived speed p95 >800 m/s), correctly rejected via GPSF=0',
  };
}

// ---- C: storage benchmark (real source)
if (gopro) {
  const bench: Record<string, unknown> = {};
  const variants: [string, TelemetrySource][] = [['unknownRaw', gopro], ['fullPayloadRaw', parseGoProMp4(MP4, { rawMode: 'full' }).source]];
  for (const [label, src] of variants) {
    const rows: Record<string, unknown> = {};
    const samples = src.streams.reduce((a, s) => a + s.t.length, 0);
    const values = src.streams.reduce((a, s) => a + s.values.length, 0);
    for (const c of ['none', 'zstd', 'shuffle+zstd'] as Codec[]) {
      let t0 = performance.now();
      const b = writeTlmy(src, c);
      const w = ms(t0);
      t0 = performance.now();
      const back = readTlmy(b);
      const rd = ms(t0);
      const cmp = compareSources(src, back);
      rows[`tlmy:${c}`] = { bytes: b.length, writeMs: w, readMs: rd, bitExact: cmp.equal, diffs: cmp.diffs };
      if (c === 'shuffle+zstd' && label === 'unknownRaw') writeFileSync(join(tmp, 'GX010257.tlmy'), b);
    }
    let t0 = performance.now();
    const j = writeJson(src);
    const jw = ms(t0);
    t0 = performance.now();
    const jb = readJson(j);
    const jr = ms(t0);
    rows.json = { bytes: Buffer.byteLength(j), gzipBytes: gzipSize(j), writeMs: jw, readMs: jr, bitExact: compareSources(src, jb).equal };
    t0 = performance.now();
    const nd = writeNdjson(src);
    rows.ndjson = { bytes: Buffer.byteLength(nd), gzipBytes: gzipSize(nd), writeMs: ms(t0) };
    bench[label] = { streams: src.streams.length, samples, values, rawRecords: src.raw.length, ...rows };
  }
  out.storage = bench;
}

// ---- D: synthetic sync + fallback metrics (reproducible, seeds fixed)
{
  const S = Date.UTC(2026, 1, 14, 8, 30);
  const truth = generateSkiDay({ resort: RESORTS.saalbach!, startMs: S, runs: 6, rateHz: 10, seed: 1 });
  const TRUE = { a: 1 + 40e-6, b: 3400, originMs: S, method: 'manual' as const };
  const garmin = parseFit(makeFenixFit(truth, { a: TRUE.a, bMs: TRUE.b, originMs: S }));
  const slopes = parseSlopes(makeSlopes(truth, IDENTITY_CLOCK(S), 'pipe-noheader'));
  let t0 = performance.now();
  const day = estimateSync(speedSeries(slopes)!, speedSeries(garmin)!, { maxOffsetMs: 60000 });
  const dayMs = ms(t0);
  const g = speedSeries(garmin)!;
  const dayAlt = estimateSync({ t: getStream(slopes, 'position')!.t, v: component(getStream(slopes, 'position')!, 2) }, { t: getStream(garmin, 'position')!.t, v: component(getStream(garmin, 'position')!, 2) }, { maxOffsetMs: 60000 });
  const offOnly = estimateSync(speedSeries(slopes)!, speedSeries(garmin)!, { maxOffsetMs: 60000, estimateDrift: false });
  const clips = [] as unknown[];
  for (const k of [0, 2, 4]) {
    const start = truth.actions[k * 2 + 1]!.start - 20000;
    const gp = decodeGpmf(makeGpmfGps9(truth, { startMs: start, durS: 180, clock: IDENTITY_CLOCK(S) })).source;
    const r = estimateSync(speedSeries(gp)!, speedSeries(garmin)!, { maxOffsetMs: 30000, estimateDrift: false });
    const expected = TRUE.a * (start - S) + TRUE.b + S - start;
    clips.push({ clipStartMin: r3((start - S) / 60000), lagMs: r3(r.coarse.lagMs), expectedMs: r3(expected), errMs: r3(r.coarse.lagMs - expected), corr: r3(r.coarse.corr) });
  }
  // fallback
  const start = truth.actions[1]!.start - 30000;
  const gapA = truth.actions[1]!.start + 60000;
  const gpGap = decodeGpmf(makeGpmfGps9(truth, { startMs: start, durS: 240, clock: IDENTITY_CLOCK(S), gaps: [[gapA, gapA + 35000]] })).source;
  const garmin0 = parseFit(makeFenixFit(truth, IDENTITY_CLOCK(S)));
  t0 = performance.now();
  const fb = resolveMetric([gpGap, garmin0, slopes], 'speed', ['gopro', 'garmin', 'slopes'], { minNotifyMs: 1000 });
  const fbMs = ms(t0);
  const fbPos = resolveMetric([gpGap, garmin0, slopes], 'position', ['gopro', 'garmin', 'slopes'], { minNotifyMs: 1000 });
  const names: Record<string, string> = { [gpGap.id]: 'gopro', [garmin0.id]: 'garmin', [slopes.id]: 'slopes', none: 'none' };
  const nm = (p: { a: string; b: string }) => `${names[p.a]}-${names[p.b]}`;
  out.synthetic = {
    truth: { samples10Hz: truth.t.length, hours: r3((truth.t.at(-1)! - truth.t[0]!) / 3.6e6), actions: truth.actions.length },
    daySyncSpeed: { trueDriftPpm: 40, trueOffsetMs: 3400, estDriftPpm: r3(day.driftPpm), estB: r3(day.model.b), maxModelErrMs: r3(modelError(day.model, TRUE, g.t[0]!, g.t.at(-1)!)), windowResidualRmsMs: r3(day.residualRmsMs), windows: day.windows.length, ms: dayMs },
    daySyncAltitude: { estDriftPpm: r3(dayAlt.driftPpm), maxModelErrMs: r3(modelError(dayAlt.model, TRUE, g.t[0]!, g.t.at(-1)!)), windowResidualRmsMs: r3(dayAlt.residualRmsMs) },
    daySyncOffsetOnly: { lagMs: r3(offOnly.coarse.lagMs), maxModelErrMs: r3(modelError({ ...offOnly.model, a: 1 }, TRUE, g.t[0]!, g.t.at(-1)!)) },
    goproClipVsDriftingGarmin: clips,
    fallback: {
      ms: fbMs,
      notifications: fb.notifications.map((n) => ({ reason: n.reason, used: n.usedKind, durationS: n.durationMs / 1000, startErrMs: n.startMs - gapA, message: n.message })),
      coverage: Object.fromEntries(fb.comparison.series.map((s) => [s.kind, r3(s.coverage)])),
      speedPairs: fb.comparison.pairs.map((p) => ({ pair: nm(p), n: p.n, bias: r3(p.bias), rms: r3(p.rms), max: r3(p.max) })),
      positionPairsM: fbPos.comparison.pairs.map((p) => ({ pair: nm(p), meanAbs: r3(p.meanAbs), rms: r3(p.rms), max: r3(p.max) })),
      usage: Object.fromEntries(Object.entries(fb.usage).map(([k, v]) => [names[k] ?? k, r3(v)])),
    },
  };
}

mkdirSync(join(here, '..', 'results'), { recursive: true });
writeFileSync(join(here, '..', 'results', 'real_results.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
