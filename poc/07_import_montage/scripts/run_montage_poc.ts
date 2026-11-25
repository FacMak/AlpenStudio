/**
 * Montage scenario (results -> results/montage-<ts>.json):
 *  - generates flash+beep sync clips at 119.88 / 59.94 / 29.97 fps (different resolutions)
 *  - imports them + card A (incl. the REAL HERO10 4K119.88 HEVC cut) into a fresh library
 *  - builds sequences with non-frame-aligned in/out points, mute, re-used clips, reordering
 *  - renders with both strategies (filter / segments) and verifies
 *      duration == sum(segments) (±1 frame), audio length == video length,
 *      every flash has its beep within ±1 output frame, flashes at expected positions,
 *      all originals byte-identical (SHA-256 vs import hash) and still read-only.
 *   node scripts/run_montage_poc.ts [--quick]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createLibrary, openLibrary, type Library } from '../../../packages/engine/src/library/index.ts';
import { scanSource } from '../src/scanner.ts';
import { runImport, sourceLabelOf } from '../src/importer.ts';
import { makeClip, PERIOD_S } from '../src/synth.ts';
import { ensureProject, newSequence, addItem, moveItem, saveSequence, loadSequence, assetInfo, buildTimeline, frameToS, type AssetInfo, type Sequence } from '../src/sequence.ts';
import { renderMontage, type EncodeSettings } from '../src/montage.ts';
import { countStreams, measureSync, expectedFlashes, flashOnsets, frameLuma } from '../src/avsync.ts';
import { fullSha256 } from '../src/dedupe.ts';
import { SAMPLE, RESULTS } from './paths.ts';

const SYNC = path.join(SAMPLE, 'sync');
const OUT = path.join(SAMPLE, 'renders');
const PH: Record<string, number> = { 's120.mp4': 0.2002, 's60.mp4': 0.5005, 's30.mp4': 0.7007 };

if (!fs.existsSync(path.join(SYNC, '.done'))) {
  await makeClip({ out: path.join(SYNC, 's120.mp4'), fps: { num: 120000, den: 1001 }, durationS: 8, width: 1280, height: 720, pattern: 'sync', audio: 'sync', syncPhaseS: PH['s120.mp4'], label: 'S120', creationTime: '2026-11-25T12:00:00Z' });
  await makeClip({ out: path.join(SYNC, 's60.mp4'), fps: { num: 60000, den: 1001 }, durationS: 8, width: 1920, height: 1080, pattern: 'sync', audio: 'sync', syncPhaseS: PH['s60.mp4'], label: 'S60', creationTime: '2026-11-25T12:01:00Z' });
  await makeClip({ out: path.join(SYNC, 's30.mp4'), fps: { num: 30000, den: 1001 }, durationS: 8, width: 640, height: 360, pattern: 'sync', audio: 'sync', syncPhaseS: PH['s30.mp4'], label: 'S30', creationTime: '2026-11-25T12:02:00Z' });
  fs.writeFileSync(path.join(SYNC, '.done'), '');
}

const LIB = path.join(SAMPLE, 'libs', `montage-${Date.now()}`);
createLibrary(LIB, 'PoC7-montage');
const lib: Library = openLibrary(LIB, { noCache: true });
for (const src of [SYNC, path.join(SAMPLE, 'cards', 'gopro_A')]) {
  const scan = await scanSource(src);
  await runImport(lib, scan, sourceLabelOf(src));
}
const assetByName = (n: string) => (lib.db.prepare("SELECT asset_id FROM media_file WHERE source_name=? AND role='original'").get(n) as { asset_id: string }).asset_id;
const A = { s120: assetByName('s120.mp4'), s60: assetByName('s60.mp4'), s30: assetByName('s30.mp4'), real: assetByName('GX010102.MP4') };
const nameOf = (id: string) => Object.entries(A).find(([, v]) => v === id)![0];
const assets = new Map<string, AssetInfo>(Object.values(A).map((id) => [id, assetInfo(lib, id)]));

// hashes of all originals before rendering
const originals = lib.db.prepare("SELECT rel_path, sha256 FROM media_file WHERE role='original'").all() as { rel_path: string; sha256: string }[];

const project = ensureProject(lib, 'PoC7 Skitag');
const seqs: { name: string; seq: Sequence; encode: EncodeSettings; strategies: ('filter' | 'segments')[] }[] = [];
{
  // mixed fps, output from first clip = 1920x1080@59.94
  const s = newSequence(project, 'mixed-59.94');
  addItem(s, A.s60, 1234, 4321);
  addItem(s, A.s120, 500, 3700);
  addItem(s, A.s30, 0, 3000, 'mute');
  addItem(s, A.s120, 4000.3 as number, 6100);
  addItem(s, A.s60, 100, 2100);
  addItem(s, A.s30, 1500, 5555);
  moveItem(s, 5, 2); // reorder: s30 (1500..5555) to position 2
  seqs.push({ name: 'mixed-59.94', seq: s, encode: { video: 'h264_nvenc', quality: 20, audioBitrate: '192k', hwDecode: true }, strategies: ['filter', 'segments'] });
}
{
  // first clip 29.97 -> output 640x360@29.97 (119.88 decimated 4:1)
  const s = newSequence(project, 'mixed-29.97');
  addItem(s, A.s30, 333, 3333);
  addItem(s, A.s120, 1001, 5005);
  addItem(s, A.s60, 2000, 4100);
  seqs.push({ name: 'mixed-29.97', seq: s, encode: { video: 'libx264', quality: 20, audioBitrate: '192k', hwDecode: false }, strategies: ['filter'] });
}
{
  // REAL HERO10 4K119.88 HEVC first -> output 3840x2160@119.88, sync clips upscaled / frame-repeated
  const s = newSequence(project, 'real-4k119.88');
  addItem(s, A.real, 0, 2500);
  addItem(s, A.s60, 400, 3400);
  addItem(s, A.s30, 0, 2002);
  addItem(s, A.real, 1000, 2000, 'mute');
  addItem(s, A.s120, 0, 2600);
  seqs.push({ name: 'real-4k119.88', seq: s, encode: { video: 'hevc_nvenc', quality: 24, audioBitrate: '192k', hwDecode: true }, strategies: process.argv.includes('--quick') ? ['segments'] : ['filter', 'segments'] });
}

const results: unknown[] = [];
fs.mkdirSync(OUT, { recursive: true });
for (const { name, seq, encode, strategies } of seqs) {
  saveSequence(lib, seq);
  const loaded = loadSequence(lib, seq.id); // round-trip through the DB
  const tl = buildTimeline(loaded, assets);
  const fps = tl.format.fps;
  const segInfo = tl.segments.map((s) => ({
    clip: nameOf(s.item.assetId), inMs: s.item.inMs, outMs: s.item.outMs, audio: s.item.audio,
    srcFrames: `${s.srcInFrame}..${s.srcOutFrame}@${(s.asset.fps.num / s.asset.fps.den).toFixed(2)}`, outFrames: s.outFrames, outSamples: s.outSamples,
  }));
  const expFl = expectedFlashes(tl.segments.map((s) => ({
    srcInS: s.srcInS, outStartS: frameToS(s.outStartFrame, fps), outDurS: frameToS(s.outFrames, fps),
    phaseS: PH[path.basename(s.asset.path)] ?? null, muted: s.muted,
  })), PERIOD_S);
  for (const strategy of strategies) {
    const out = path.join(OUT, `${name}.${strategy}.mp4`);
    let lastPct = 0;
    const rep = await renderMontage(tl, out, { strategy, encode, onProgress: (p) => { lastPct = p; } });
    const counts = await countStreams(out);
    const sync = await measureSync(out, fps);
    // only evaluate inside synthetic sync segments (real ski footage has bright snow + wind noise)
    const syncRanges = tl.segments.filter((s) => PH[path.basename(s.asset.path)] != null)
      .map((s) => [frameToS(s.outStartFrame, fps), frameToS(s.outStartFrame + s.outFrames, fps)] as const);
    const inSync = (t: number) => syncRanges.some(([a, b]) => t >= a - 1e-9 && t < b);
    const fl = flashOnsets(await frameLuma(out)).map((f) => frameToS(f, fps)).filter(inSync);
    sync.pairs = sync.pairs.filter((p) => inSync(p.flashS));
    sync.unmatchedBeeps = sync.unmatchedBeeps.filter(inSync);
    const offsAll = sync.pairs.map((p) => p.offsetMs);
    sync.maxAbsOffsetMs = offsAll.length ? Math.max(...offsAll.map(Math.abs)) : NaN;
    sync.meanOffsetMs = offsAll.length ? offsAll.reduce((a, b) => a + b, 0) / offsAll.length : NaN;
    const frameS = frameToS(1, fps);
    const posErr = expFl.map((e) => Math.min(...fl.map((x) => Math.abs(x - e))));
    const r = {
      sequence: name, strategy, encode: encode.video, format: `${tl.format.width}x${tl.format.height}@${(fps.num / fps.den).toFixed(3)}`,
      renderMs: Math.round(rep.ms), progressEnd: Math.round(lastPct), segments: segInfo, warnings: tl.warnings,
      expected: rep.expected, got: counts,
      frameDiff: counts.videoFrames - rep.expected.frames,
      audioMinusVideoMs: +((counts.audioDurationS - counts.videoDurationS) * 1000).toFixed(2),
      sync: { flashes: sync.flashes, beeps: sync.beeps, pairs: sync.pairs.length, maxAbsOffsetMs: +sync.maxAbsOffsetMs.toFixed(2), meanOffsetMs: +sync.meanOffsetMs.toFixed(2), frameMs: +sync.frameMs.toFixed(2), unmatchedBeeps: sync.unmatchedBeeps.length },
      flashPositions: { expected: expFl.length, detected: fl.length, maxErrMs: +(Math.max(...posErr) * 1000).toFixed(2), withinOneFrame: posErr.every((e) => e <= frameS + 1e-6) },
    };
    const pass = Math.abs(r.frameDiff) <= 1 && Math.abs(r.audioMinusVideoMs) <= r.sync.frameMs + 25 && (Number.isNaN(sync.maxAbsOffsetMs) || sync.maxAbsOffsetMs <= sync.frameMs) && r.flashPositions.withinOneFrame && r.sync.unmatchedBeeps === 0;
    results.push({ ...r, pass, command: rep.commands.map((c) => 'ffmpeg ' + c.join(' ')).slice(0, 2) });
    console.log(`${name} [${strategy}/${encode.video}] ${r.format} frames ${counts.videoFrames}/${rep.expected.frames} A-V ${r.audioMinusVideoMs} ms sync max ${r.sync.maxAbsOffsetMs} ms (${r.sync.pairs} pairs, frame ${r.sync.frameMs} ms) flashes ${fl.length}/${expFl.length} posErr ${r.flashPositions.maxErrMs} ms render ${r.renderMs} ms -> ${pass ? 'PASS' : 'FAIL'}`);
  }
}

// non-destructiveness
let unchanged = 0;
const changed: string[] = [];
for (const o of originals) {
  const ro = (fs.statSync(lib.abs(o.rel_path)).mode & 0o200) === 0;
  if ((await fullSha256(lib.abs(o.rel_path))) === o.sha256 && ro) unchanged++;
  else changed.push(o.rel_path);
}
console.log(`originals unchanged + read-only: ${unchanged}/${originals.length}`);
lib.close();
fs.mkdirSync(RESULTS, { recursive: true });
const file = path.join(RESULTS, `montage-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify({ libRoot: LIB, results, originals: originals.length, unchanged, changed }, null, 2));
console.log('->', file);
