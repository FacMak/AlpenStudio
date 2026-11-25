// Compositing pipeline prototype:
//   Node engine renders a time-based RGBA widget per frame (@napi-rs/canvas)
//   -> raw RGBA via stdin pipe -> FFmpeg (NVDEC decode of source, overlay, NVENC encode)
//
// Usage examples:
//   node scripts/composite.mjs --mode cuda            (overlay_cuda, frames stay on GPU)
//   node scripts/composite.mjs --mode cpu             (NVDEC -> RAM, CPU overlay, NVENC)
//   node scripts/composite.mjs --mode cuda --full     (full 3840x2160 RGBA canvas instead of widget-sized buffer)
//   node scripts/composite.mjs --alpha prores         (alpha-only export of the widget, ProRes 4444, full-frame via pad)
//   node scripts/composite.mjs --src <file> --fps60   (resample source to 59.94 first)
// Output: MEDIA_DIR/composite/*.mp4|mov, results/composite_<tag>.json (append via --tag)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { drawWidget, WIDGET_W, WIDGET_H } from './widget.mjs';
import { media, ffprobe, startGpuSampler, percentile, saveResult, fileSize, tailErr } from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(k);

const src = arg('--src', media('real_gopro_4k120_10s.mp4'));
const mode = arg('--mode', 'cuda');           // cuda | cpu
const alpha = arg('--alpha', null);           // null | prores
const full = flag('--full');
const to60 = flag('--fps60');
const tag = arg('--tag', `${alpha ? 'alpha_' + alpha : mode + '_' + arg('--preset', 'p4')}${full ? '_full' : ''}${to60 ? '_60' : ''}`);
const maxFrames = Number(arg('--frames', 0));
const preset = arg('--preset', 'p4');          // NVENC preset p1 (fast) .. p7 (best)

const p = ffprobe(src);
const v = p.streams.find((s) => s.codec_type === 'video');
const [fn, fd] = v.r_frame_rate.split('/').map(Number);
let fpsNum = fn, fpsDen = fd;
if (to60) { fpsNum = 60000; fpsDen = 1001; }
const fps = fpsNum / fpsDen;
// nb_frames counts edit-list-hidden frames of stream-copied segments -> derive from presentation duration instead
const srcFrames = Math.floor(Number(v.duration ?? p.format.duration) * fn / fd);
let frames = to60 ? Math.floor(srcFrames * fps / (fn / fd)) : srcFrames;
if (maxFrames) frames = Math.min(frames, maxFrames);
const fullRange = v.color_range === 'pc' || v.pix_fmt.startsWith('yuvj');

// Widget size: drawn at 2x for UHD (scale by output height / 1080)
const scale = v.height / 1080;
const ow = full ? v.width : Math.round(WIDGET_W * scale);
const oh = full ? v.height : Math.round(WIDGET_H * scale);
const posX = Math.round(60 * scale), posY = v.height - Math.round(WIDGET_H * scale) - Math.round(60 * scale);
const ox = full ? 0 : posX, oy = full ? 0 : posY;

fs.mkdirSync(media('composite'), { recursive: true });
const outFile = media('composite', `${tag}.${alpha ? 'mov' : 'mp4'}`);

const pipeIn = ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${ow}x${oh}`, '-framerate', `${fpsNum}/${fpsDen}`, '-i', 'pipe:0'];
const range = fullRange ? 'pc' : 'tv';
let args;
if (alpha === 'prores') {
  // Alpha-only overlay: widget-sized buffer is padded to full frame on the FFmpeg side (cheap) -> ProRes 4444 + alpha.
  args = [...pipeIn, '-vf', `pad=${v.width}:${v.height}:${posX}:${posY}:color=0x00000000,format=yuva444p10le`,
    '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0', '-frames:v', String(frames), outFile];
} else {
  const dec = mode === 'cuda' ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda'] : ['-hwaccel', 'cuda'];
  const fpsF = to60 ? (mode === 'cuda' ? `,fps=${fpsNum}/${fpsDen}` : `,fps=${fpsNum}/${fpsDen}`) : '';
  // overlay_cuda only supports nv12+nv12 or yuv420p+yuva420p -> main is converted to yuv420p on the GPU (scale_cuda).
  // Overlay RGBA -> YUVA in the *source* range, so widget colors are not shifted on full-range GoPro footage.
  const ovConv = `scale=out_range=${fullRange ? 'full' : 'limited'}:out_color_matrix=bt709,format=yuva420p`;
  const fc = mode === 'cuda'
    ? `[0:v]setpts=PTS-STARTPTS${fpsF},scale_cuda=format=yuv420p[m];[1:v]${ovConv},hwupload_cuda[o];[m][o]overlay_cuda=x=${ox}:y=${oy}:eof_action=pass[out]`
    : `[0:v]setpts=PTS-STARTPTS${fpsF}[m];[1:v]setpts=PTS-STARTPTS[o];[m][o]overlay=x=${ox}:y=${oy}:format=yuv420:eof_action=pass[out]`;
  args = [...dec, '-i', src, ...pipeIn, '-filter_complex', fc, '-map', '[out]', '-map', '0:a?',
    '-frames:v', String(frames),
    '-c:v', 'hevc_nvenc', '-preset', preset, '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0', '-tag:v', 'hvc1',
    '-color_range', range, '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'copy', outFile];
}

console.log(`[${tag}] ${src}\n  ${v.width}x${v.height} @ ${fps.toFixed(3)} fps, ${frames} frames, overlay ${ow}x${oh} at (${ox},${oy}), range=${range}`);
const ff = spawn('ffmpeg', ['-hide_banner', '-y', '-nostdin', ...args], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
let stderr = '';
ff.stderr.on('data', (d) => { stderr += d; if (stderr.length > 200000) stderr = stderr.slice(-50000); });
let ffExited = false;
const done = new Promise((r) => ff.on('close', (code) => { ffExited = true; ff.stdin.emit('drain'); r(code); }));
ff.stdin.on('error', () => {});

const canvas = createCanvas(ow, oh);
const ctx = canvas.getContext('2d');
const gpu = startGpuSampler(200);
const renderMs = [], waitMs = [], frameWall = [];
const t0 = performance.now();
let last = t0;
let written = 0;
for (let i = 0; i < frames && !ffExited; i++) {
  written++;
  const t = (i * fpsDen) / fpsNum;           // time-based, independent of fps
  const a = performance.now();
  if (full) {
    ctx.clearRect(0, 0, ow, oh);
    ctx.save(); ctx.translate(posX, posY); drawWidget(ctx, t, { scale }); ctx.restore();
  } else {
    drawWidget(ctx, t, { scale });
  }
  const img = ctx.getImageData(0, 0, ow, oh).data;
  const b = performance.now();
  renderMs.push(b - a);
  const okWrite = ff.stdin.write(Buffer.from(img.buffer, img.byteOffset, img.byteLength));
  if (!okWrite) await new Promise((r) => ff.stdin.once('drain', r));
  const c = performance.now();
  waitMs.push(c - b);
  frameWall.push(c - last); last = c;
}
ff.stdin.end();
const code = await done;
const wall = (performance.now() - t0) / 1000;
const g = gpu.stop();
const avg = (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3);
const res = {
  tag, src, framesWritten: written, mode: alpha ? `alpha-${alpha}` : mode, full, ok: code === 0, err: code ? tailErr(stderr, 4) : undefined,
  width: v.width, height: v.height, fps: +fps.toFixed(3), frames, overlay: { w: ow, h: oh, x: ox, y: oy, bytesPerFrame: ow * oh * 4 },
  wallSeconds: +wall.toFixed(2), endToEndFps: +(frames / wall).toFixed(1), realtimeFactor: +((frames / wall) / fps).toFixed(2),
  renderMs: { avg: avg(renderMs), p95: +percentile(renderMs, 95).toFixed(3), max: +Math.max(...renderMs).toFixed(2) },
  pipeWaitMs: { avg: avg(waitMs), p95: +percentile(waitMs, 95).toFixed(3) },
  frameIntervalMs: { avg: avg(frameWall.slice(10)), p95: +(percentile(frameWall.slice(10), 95) ?? 0).toFixed(3) },
  pipeMBps: +((ow * oh * 4 * frames) / wall / 1e6).toFixed(0),
  gpu: g, output: outFile, bytes: fileSize(outFile),
  ffmpegCmd: ['ffmpeg', ...args].join(' '),
};
console.log(JSON.stringify({ ok: res.ok, err: res.err, endToEndFps: res.endToEndFps, rt: res.realtimeFactor, renderMs: res.renderMs, pipeWaitMs: res.pipeWaitMs, frameIntervalMs: res.frameIntervalMs, vram: g.memMiB, enc: g.encPct, dec: g.decPct, gpuPct: g.gpuPct }));
saveResult(`composite_${tag}.json`, res);
