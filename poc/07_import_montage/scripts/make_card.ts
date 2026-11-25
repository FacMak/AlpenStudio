/**
 * Builds simulated SD cards / folders under poc/sample_data/07_import_montage/ (gitignored).
 * Real material: a 3 s stream-copy cut of GX010257.MP4 (HERO10 4K119.88 HEVC + GPMF) – the
 * 2.2 GB original is only READ (hash checked before/after).
 *   node scripts/make_card.ts [--force]
 */
import fs from 'node:fs';
import path from 'node:path';
import { makeClip, remux, cutCopy, makeThumb, makeLrv, makeWav, makeJpg } from '../src/synth.ts';
import { SAMPLE, REAL_GX, TELEMETRY_SAMPLES } from './paths.ts';

const force = process.argv.includes('--force');
const fps = (num: number, den: number) => ({ num, den });
const F5994 = fps(60000, 1001);
const F2997 = fps(30000, 1001);
const F11988 = fps(120000, 1001);

async function main() {
  if (fs.existsSync(path.join(SAMPLE, 'cards', '.done')) && !force) {
    console.log('cards exist (use --force)');
    return;
  }
  fs.rmSync(path.join(SAMPLE, 'cards'), { recursive: true, force: true });
  const A = path.join(SAMPLE, 'cards', 'gopro_A');
  const B = path.join(SAMPLE, 'cards', 'gopro_B');
  const X6 = path.join(SAMPLE, 'cards', 'insta360_x6');
  const M = path.join(SAMPLE, 'cards', 'misc_folder');
  const dA = path.join(A, 'DCIM', '100GOPRO');
  const dB = path.join(B, 'DCIM', '100GOPRO');
  fs.mkdirSync(path.join(A, 'MISC'), { recursive: true });
  fs.writeFileSync(path.join(A, 'Get_started_with_GoPro.url'), '[InternetShortcut]\r\nURL=https://gopro.com/\r\n');

  // --- card A: chaptered recording 0101 (AVC naming GH) + LRV + THM
  await makeClip({ out: path.join(dA, 'GH010101.MP4'), fps: F5994, durationS: 4, pattern: 'testsrc2', label: 'A0101 ch1', creationTime: '2026-11-25T10:00:00.000000Z' });
  await makeClip({ out: path.join(dA, 'GH020101.MP4'), fps: F5994, durationS: 2, pattern: 'testsrc2', label: 'A0101 ch2', creationTime: '2026-11-25T10:00:04.000000Z' });
  await makeLrv(path.join(dA, 'GH010101.MP4'), path.join(dA, 'GL010101.LRV'));
  await makeLrv(path.join(dA, 'GH020101.MP4'), path.join(dA, 'GL020101.LRV'));
  await makeThumb(path.join(dA, 'GH010101.MP4'), path.join(dA, 'GH010101.THM'));
  // --- card A: REAL HERO10 4K119.88 HEVC cut (stream copy, keeps gpmd)
  await cutCopy(REAL_GX, path.join(dA, 'GX010102.MP4'), 10, 3);
  await makeLrv(path.join(dA, 'GX010102.MP4'), path.join(dA, 'GL010102.LRV'));
  // --- card A: legacy naming chapters GOPR0103 + GP010103
  await makeClip({ out: path.join(dA, 'GOPR0103.MP4'), fps: F2997, durationS: 2, pattern: 'smptebars', label: 'legacy ch1', creationTime: '2026-11-25T10:05:00.000000Z' });
  await makeClip({ out: path.join(dA, 'GP010103.MP4'), fps: F2997, durationS: 2, pattern: 'smptebars', label: 'legacy ch2', creationTime: '2026-11-25T10:05:02.000000Z' });
  await makeJpg(path.join(dA, 'GOPR0104.JPG'));
  // --- MULTI-CAM: card A GX010201 and card B GX010201: same name, start, duration, res, fps, codec – different content
  const T = '2026-11-25T11:00:00.000000Z';
  await makeClip({ out: path.join(dA, 'GX010201.MP4'), fps: F5994, durationS: 5, pattern: 'noise:1', creationTime: T });
  await makeClip({ out: path.join(dB, 'GX010201.MP4'), fps: F5994, durationS: 5, pattern: 'noise:2', creationTime: T });
  // --- worst case: identical essence on both cams (e.g. lens cap / black), different container metadata
  await makeClip({ out: path.join(dA, 'GX010202.MP4'), fps: F5994, durationS: 3, pattern: 'color=c=black', creationTime: '2026-11-25T11:10:00.000000Z', metadata: { comment: 'cam A' } });
  await remux(path.join(dA, 'GX010202.MP4'), path.join(dB, 'GX010202.MP4'), { creation_time: '2026-11-25T11:10:00.000000Z', comment: 'cam B' });
  // card B: own 119.88 clip
  await makeClip({ out: path.join(dB, 'GX010203.MP4'), fps: F11988, durationS: 3, pattern: 'mandelbrot', label: 'B 120p', creationTime: '2026-11-25T11:20:00.000000Z' });
  // card B: chapter gap (ch1 + ch3 only)
  await makeClip({ out: path.join(dB, 'GX010204.MP4'), fps: F5994, durationS: 2, pattern: 'testsrc', label: 'gap ch1' });
  await makeClip({ out: path.join(dB, 'GX030204.MP4'), fps: F5994, durationS: 2, pattern: 'testsrc', label: 'gap ch3' });

  // --- Insta360 X6 card (insv content is synthetic: a 2:1 mp4 under the camera's raw name)
  const dX = path.join(X6, 'DCIM', 'Camera01');
  await makeClip({ out: path.join(dX, 'VID_20261125_101500_00_001.insv'), fps: F2997, durationS: 2, width: 1024, height: 512, pattern: 'testsrc2', label: 'insv' });
  await makeLrv(path.join(dX, 'VID_20261125_101500_00_001.insv'), path.join(dX, 'LRV_20261125_101500_01_001.lrv'));
  await makeClip({ out: path.join(X6, 'Export', 'VID_20261125_101500_00_001(1).mp4'), fps: F2997, durationS: 2, width: 1024, height: 512, pattern: 'testsrc2', label: 'x6 export 2to1' });

  // --- misc folder: telemetry, audio, graphics, fonts, template, junk
  fs.mkdirSync(path.join(M, 'GARMIN', 'Activity'), { recursive: true });
  fs.mkdirSync(path.join(M, 'slopes'), { recursive: true });
  for (const [src, dst] of TELEMETRY_SAMPLES) if (fs.existsSync(src)) fs.copyFileSync(src, path.join(M, dst));
  fs.writeFileSync(path.join(M, 'GARMIN', 'Activity', 'broken.fit'), 'not a fit file');
  await makeWav(path.join(M, 'audio', 'ZOOM0001.WAV'), 3);
  fs.mkdirSync(path.join(M, 'graphics'), { recursive: true });
  fs.writeFileSync(path.join(M, 'graphics', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#0af"/></svg>\n');
  fs.mkdirSync(path.join(M, 'fonts'), { recursive: true });
  fs.copyFileSync('C:/Windows/Fonts/consola.ttf', path.join(M, 'fonts', 'consola.ttf'));
  fs.writeFileSync(path.join(M, 'overlay_template.json'), JSON.stringify({ name: 'demo', widgets: [] }));
  fs.writeFileSync(path.join(M, 'Thumbs.db'), 'x');
  fs.writeFileSync(path.join(M, 'notes.xyz'), 'unknown');
  // renamed byte-identical copy of card A's multi-cam clip (true duplicate under a new name)
  fs.mkdirSync(path.join(M, 'renamed'), { recursive: true });
  fs.copyFileSync(path.join(dA, 'GX010201.MP4'), path.join(M, 'renamed', 'ski_run_A.MP4'));

  fs.writeFileSync(path.join(SAMPLE, 'cards', '.done'), new Date().toISOString());
  console.log('cards created in', path.join(SAMPLE, 'cards'));
}

await main();
