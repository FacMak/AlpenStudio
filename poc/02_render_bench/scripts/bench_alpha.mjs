// Alpha export benchmark: widget (RGBA, @napi-rs/canvas) -> full-frame 3840x2160 transparent overlay
// in several intermediate formats. Measures encode speed, size, ffprobe pix_fmt and an alpha round-trip check.
// Usage: node scripts/bench_alpha.mjs [--frames 600] [--fps 119.88]
// Output: MEDIA_DIR/alpha/*, results/bench_alpha.json
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';
import { drawWidget, WIDGET_W, WIDGET_H } from './widget.mjs';
import { run, media, saveResult, ffprobe, fileSize, lastFrameCount, tailErr } from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const FRAMES = Number(arg('--frames', 600));
const FPS = '120000/1001';
const W = 3840, H = 2160, scale = 2;
const ow = WIDGET_W * scale, oh = WIDGET_H * scale, px = 120, py = H - oh - 120;
fs.mkdirSync(media('alpha', 'png_seq'), { recursive: true });

// 1) Render widget frames once into a raw RGBA intermediate (widget-sized) so encoders are compared fairly.
const rawFile = media('alpha', `widget_${ow}x${oh}_rgba.raw`);
if (!fs.existsSync(rawFile) || fs.statSync(rawFile).size !== ow * oh * 4 * FRAMES) {
  const c = createCanvas(ow, oh); const ctx = c.getContext('2d');
  const fd = fs.openSync(rawFile, 'w');
  const t0 = performance.now();
  for (let i = 0; i < FRAMES; i++) { drawWidget(ctx, (i * 1001) / 120000, { scale }); const d = ctx.getImageData(0, 0, ow, oh).data; fs.writeSync(fd, d); }
  fs.closeSync(fd);
  console.log(`rendered ${FRAMES} widget frames in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
const rawIn = ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${ow}x${oh}`, '-framerate', FPS, '-i', rawFile];
const pad = (fmt) => `pad=${W}:${H}:${px}:${py}:color=0x00000000,format=${fmt}`;

const formats = [
  { id: 'png_seq', label: 'PNG sequence RGBA 8-bit', out: media('alpha', 'png_seq', 'f_%05d.png'), args: ['-vf', pad('rgba'), '-c:v', 'png', '-pred', 'mixed'] },
  { id: 'png_seq_fast', label: 'PNG sequence RGBA 8-bit (compression_level 1)', out: media('alpha', 'png_seq_fast', 'f_%05d.png'), args: ['-vf', pad('rgba'), '-c:v', 'png', '-compression_level', '1'] },
  { id: 'prores4444', label: 'ProRes 4444 + 16-bit alpha (prores_ks, profile 4)', out: media('alpha', 'prores4444.mov'), args: ['-vf', pad('yuva444p10le'), '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0'] },
  { id: 'prores4444xq', label: 'ProRes 4444 XQ + alpha (prores_ks, profile 5)', out: media('alpha', 'prores4444xq.mov'), args: ['-vf', pad('yuva444p10le'), '-c:v', 'prores_ks', '-profile:v', '5', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0'] },
  { id: 'prores4444_aw', label: 'ProRes 4444 + alpha (prores_aw encoder, faster)', out: media('alpha', 'prores4444_aw.mov'), args: ['-vf', pad('yuva444p10le'), '-c:v', 'prores_aw', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0'] },
  { id: 'prores4444_widget', label: 'ProRes 4444 + alpha, widget-sized 1520x840 (no pad)', out: media('alpha', 'prores4444_widget.mov'), widgetOnly: true, args: ['-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0'] },
  { id: 'dnxhr444_alpha', label: 'DNxHR 444 WITH alpha (expected to fail/drop alpha)', out: media('alpha', 'dnxhr444_alpha.mov'), args: ['-vf', pad('yuva444p10le'), '-c:v', 'dnxhd', '-profile:v', 'dnxhr_444', '-pix_fmt', 'yuva444p10le'] },
  { id: 'dnxhr444', label: 'DNxHR 444 10-bit (no alpha, fill only)', out: media('alpha', 'dnxhr444.mov'), args: ['-vf', pad('yuv444p10le'), '-c:v', 'dnxhd', '-profile:v', 'dnxhr_444', '-pix_fmt', 'yuv444p10le'] },
  { id: 'qtrle', label: 'QuickTime Animation (qtrle) ARGB', out: media('alpha', 'qtrle.mov'), args: ['-vf', pad('argb'), '-c:v', 'qtrle', '-pix_fmt', 'argb'] },
  { id: 'png_mov', label: 'PNG-in-MOV RGBA', out: media('alpha', 'png_in.mov'), args: ['-vf', pad('rgba'), '-c:v', 'png', '-pix_fmt', 'rgba'] },
  { id: 'cfhd', label: 'GoPro CineForm RGBA 12-bit (cfhd gbrap12le)', out: media('alpha', 'cineform.mov'), args: ['-vf', pad('gbrap12le'), '-c:v', 'cfhd', '-pix_fmt', 'gbrap12le', '-quality', 'film1'] },
  { id: 'ffv1', label: 'FFV1 lossless yuva444p10 (MKV, archival only)', out: media('alpha', 'ffv1.mkv'), args: ['-vf', pad('yuva444p10le'), '-c:v', 'ffv1', '-level', '3', '-slices', '24', '-pix_fmt', 'yuva444p10le'] },
];

// alpha round-trip check: frame N alpha channel of decoded output vs. source widget alpha
const CHECK_FRAME = Math.min(300, FRAMES - 1);
const srcFrame = Buffer.alloc(ow * oh * 4);
{ const fd = fs.openSync(rawFile, 'r'); fs.readSync(fd, srcFrame, 0, srcFrame.length, CHECK_FRAME * ow * oh * 4); fs.closeSync(fd); }

// run() collects stdout as string; use a binary-safe variant for the check
function runBin(args) {
  return new Promise((resolve) => {
    const p = spawn('ffmpeg', args, { windowsHide: true });
    const chunks = []; let err = '';
    p.stdout.on('data', (d) => chunks.push(d)); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out: Buffer.concat(chunks), err }));
  });
}
async function alphaRoundTrip(f) {
  const isSeq = f.out.includes('%05d');
  const input = isSeq ? ['-start_number', String(CHECK_FRAME + 1), '-i', f.out] : ['-i', f.out];
  const vf = (isSeq ? '' : `select=eq(n\\,${CHECK_FRAME}),`) + (f.widgetOnly ? '' : `crop=${ow}:${oh}:${px}:${py},`) + 'format=rgba';
  const r = await runBin(['-hide_banner', '-nostdin', ...input, '-vf', vf, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1']);
  if (r.code !== 0 || r.out.length !== srcFrame.length) return { ok: false, error: tailErr(r.err, 2), bytes: r.out.length };
  let maxA = 0, sumA = 0, maxRGBonOpaque = 0, transparentOut = 0, transparentSrc = 0;
  for (let i = 0; i < srcFrame.length; i += 4) {
    const da = Math.abs(srcFrame[i + 3] - r.out[i + 3]); maxA = Math.max(maxA, da); sumA += da;
    if (srcFrame[i + 3] === 0) transparentSrc++;
    if (r.out[i + 3] === 0) transparentOut++;
    if (srcFrame[i + 3] === 255) for (let c = 0; c < 3; c++) maxRGBonOpaque = Math.max(maxRGBonOpaque, Math.abs(srcFrame[i + c] - r.out[i + c]));
  }
  const n = srcFrame.length / 4;
  return { ok: true, alphaMaxDiff: maxA, alphaMeanDiff: +(sumA / n).toFixed(4), rgbMaxDiffOnOpaque: maxRGBonOpaque, transparentPxSrc: transparentSrc, transparentPxOut: transparentOut, alphaPreserved: maxA <= 2 && transparentOut > 0 };
}

const results = [];
for (const f of formats) {
  if (f.out.includes('%05d')) { fs.rmSync(f.out.replace(/[\\/][^\\/]+$/, ''), { recursive: true, force: true }); fs.mkdirSync(f.out.replace(/[\\/][^\\/]+$/, ''), { recursive: true }); }
  const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...rawIn, ...f.args, f.out]);
  const frames = lastFrameCount(r.stderr);
  const target = f.out.includes('%05d') ? f.out.replace(/[\\/][^\\/]+$/, '') : f.out;
  let probe = null;
  if (r.code === 0) {
    const pf = f.out.includes('%05d') ? f.out.replace('%05d', '00001') : f.out;
    const v = ffprobe(pf).streams[0];
    probe = { codec: v.codec_name, profile: v.profile, pix_fmt: v.pix_fmt, tag: v.codec_tag_string, w: v.width, h: v.height, bits_per_raw_sample: v.bits_per_raw_sample };
  }
  const rt = r.code === 0 ? await alphaRoundTrip(f) : null;
  const bytes = fileSize(target);
  const res = { id: f.id, label: f.label, ok: r.code === 0, err: r.code ? tailErr(r.stderr, 3) : undefined, frames, seconds: +(r.ms / 1000).toFixed(2), fps: frames ? +(frames / (r.ms / 1000)).toFixed(1) : null, bytes, MBperFrame: bytes && frames ? +(bytes / frames / 1e6).toFixed(2) : null, GBperMinuteAt119_88: bytes && frames ? +((bytes / frames) * 119.88 * 60 / 1e9).toFixed(1) : null, probe, roundTrip: rt, output: target };
  res.hasAlphaPixFmt = probe ? /(yuva|rgba|argb|bgra|gbrap|ya)/.test(probe.pix_fmt) : null;
  results.push(res);
  console.log(`${f.label.padEnd(52)} ${res.ok ? 'ok ' : 'ERR'} ${res.fps ?? '-'} fps  ${res.MBperFrame ?? '-'} MB/f  pix_fmt=${probe?.pix_fmt ?? '-'}  alphaRT=${rt ? JSON.stringify({ max: rt.alphaMaxDiff, ok: rt.alphaPreserved }) : '-'} ${res.err ?? ''}`);
}
saveResult('bench_alpha.json', { frames: FRAMES, fps: FPS, canvas: `${W}x${H}`, widget: `${ow}x${oh}@${px},${py}`, checkFrame: CHECK_FRAME, results });
