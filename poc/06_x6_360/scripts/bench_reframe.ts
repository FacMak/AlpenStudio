// Reframing benchmark + convention/seam checks: FFmpeg v360 (static + sendcmd) vs Node CPU remap.
// usage: node scripts/bench_reframe.ts
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { cpus } from 'node:os';
import { qFromYPR, qToMat3 } from '../src/quat.ts';
import { remap } from '../src/remap.ts';
import { RemapPool } from '../src/remapPool.ts';
import { DEG, RAD, type RectilinearView } from '../src/sphere.ts';

const DATA = join(import.meta.dirname, '..', '..', 'sample_data', '06_x6_360');
const RES = join(import.meta.dirname, '..', 'results');
const TMP = join(DATA, 'tmp'); mkdirSync(TMP, { recursive: true });
const results: Record<string, unknown> = { cpu: cpus()[0]!.model, threads: cpus().length };

const vfov = (hfov: number, w: number, h: number) => 2 * Math.atan(Math.tan((hfov * DEG) / 2) * h / w) * RAD;
const view = (yaw: number, pitch: number, w: number, h: number, hfov: number): RectilinearView => ({ width: w, height: h, hfov, R: qToMat3(qFromYPR(yaw, pitch, 0)) });

function rawFrame(clip: string, W: number, H: number, frame: number): Uint8Array {
  const b = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', join(DATA, clip), '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 30 });
  if (b.length !== W * H * 3) throw new Error('bad frame size');
  return new Uint8Array(b.buffer, b.byteOffset, b.length);
}
function v360Raw(src: Uint8Array, W: number, H: number, filter: string, ow: number, oh: number): Uint8Array {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: src, maxBuffer: 1 << 30 });
  const b = r.stdout; if (b.length !== ow * oh * 3) throw new Error('v360 size ' + b.length + ' ' + r.stderr);
  return new Uint8Array(b.buffer, b.byteOffset, b.length);
}
const mad = (a: Uint8Array, b: Uint8Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return s / a.length; };
function colStep(img: Uint8Array, w: number, h: number, x: number) { // mean |I(x)-I(x-1)| over a column
  let s = 0; for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) s += Math.abs(img[(y * w + x) * 3 + c]! - img[(y * w + x - 1) * 3 + c]!);
  return s / (h * 3);
}

// ---------- 1. convention mapping + seam check on a still 4K frame ----------
const W = 3840, H = 1920, OW = 1920, OH = 1080, HF = 90;
const still = rawFrame('synth_4k.mp4', W, H, 97); // target sits on the seam in this frame
const mine = remap({ width: W, height: H, channels: 3, data: still }, view(30, 10, OW, OH, HF)).data;
const conv: Record<string, number> = {};
for (const [sy, sp] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
  const f = `v360=e:flat:yaw=${30 * sy}:pitch=${10 * sp}:h_fov=${HF}:v_fov=${vfov(HF, OW, OH).toFixed(4)}:w=${OW}:h=${OH}:interp=line`;
  conv[`yaw${sy > 0 ? '+' : '-'}pitch${sp > 0 ? '+' : '-'}`] = +mad(mine, v360Raw(still, W, H, f, OW, OH)).toFixed(3);
}
results.v360ConventionMAD = conv; // smallest MAD -> mapping of Telemyra yaw/pitch to v360 yaw/pitch
const seamMine = remap({ width: W, height: H, channels: 3, data: still }, view(180, 0, OW, OH, HF)).data;
const seamV = v360Raw(still, W, H, `v360=e:flat:yaw=180:pitch=0:h_fov=${HF}:v_fov=${vfov(HF, OW, OH).toFixed(4)}:w=${OW}:h=${OH}:interp=line`, OW, OH);
const steps = (img: Uint8Array) => { const all: number[] = []; for (let x = 1; x < OW; x++) all.push(colStep(img, OW, OH, x)); const sorted = [...all].sort((a, b) => a - b); return { seamCol960: +all[959]!.toFixed(3), medianCol: +sorted[all.length >> 1]!.toFixed(3), maxCol: +sorted[all.length - 1]!.toFixed(3) }; };
results.seamView180 = { nodeRemap: steps(seamMine), v360: steps(seamV), madNodeVsV360: +mad(seamMine, seamV).toFixed(3) };
writeFileSync(join(TMP, 'seam_node.rgb'), seamMine);
console.log(JSON.stringify({ conv, seam: results.seamView180 }));

// ---------- 2. FFmpeg v360 throughput ----------
function ffBench(args: string[]): number {
  const t0 = performance.now();
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return performance.now() - t0;
}
const ff: Record<string, number> = {};
for (const [clip, n] of [['synth_4k.mp4', 450], ['synth_8k.mp4', 120]] as const) {
  const tag = clip.includes('8k') ? '8k' : '4k';
  ff[`${tag}_decodeOnly_cuda`] = +(n / (ffBench(['-hwaccel', 'cuda', '-i', join(DATA, clip), '-f', 'null', '-']) / 1000)).toFixed(1);
  for (const [ow, oh, nm] of [[1920, 1080, '16x9'], [1080, 1920, '9x16']] as const) {
    const hf = nm === '16x9' ? 90 : 60;
    const vf = `v360=e:flat:yaw=180:h_fov=${hf}:v_fov=${vfov(hf, ow, oh).toFixed(3)}:w=${ow}:h=${oh}`;
    ff[`${tag}_v360_static_${nm}_null`] = +(n / (ffBench(['-hwaccel', 'cuda', '-i', join(DATA, clip), '-vf', vf, '-f', 'null', '-']) / 1000)).toFixed(1);
  }
  // per-frame camera move via sendcmd (forces v360 re-init per changed frame)
  const cmds: string[] = [];
  for (let i = 0; i < n; i++) cmds.push(`${(i / 30).toFixed(4)} v360 yaw ${(150 + i * 0.4).toFixed(3)};`);
  const cmdFile = join(TMP, `cmds_${tag}.txt`); writeFileSync(cmdFile, cmds.join('\n'));
  const vf = `sendcmd=f='${cmdFile.replace(/\\/g, '/').replace(':', '\\:')}',v360=e:flat:yaw=150:h_fov=90:v_fov=${vfov(90, 1920, 1080).toFixed(3)}:w=1920:h=1080`;
  ff[`${tag}_v360_sendcmd_perFrame_16x9_null`] = +(n / (ffBench(['-hwaccel', 'cuda', '-i', join(DATA, clip), '-vf', vf, '-f', 'null', '-']) / 1000)).toFixed(1);
  ff[`${tag}_v360_static_16x9_h264nvenc`] = +(n / (ffBench(['-hwaccel', 'cuda', '-i', join(DATA, clip), '-vf', `v360=e:flat:h_fov=90:v_fov=${vfov(90, 1920, 1080).toFixed(3)}:w=1920:h=1080`, '-c:v', 'h264_nvenc', '-preset', 'p4', join(TMP, 'v360_out.mp4')]) / 1000)).toFixed(1);
}
results.ffmpegFps = ff; console.log(JSON.stringify(ff));

// ---------- 3. Node CPU remap throughput (rgb24 -> 1080p), pure remap ----------
const node: Record<string, number> = {};
const N = 60;
for (const [tag, sw, sh] of [['4k', 3840, 1920], ['8k', 7680, 3840]] as const) {
  const src = tag === '4k' ? still : rawFrame('synth_8k.mp4', sw, sh, 60);
  let t0 = performance.now();
  for (let i = 0; i < 10; i++) remap({ width: sw, height: sh, channels: 3, data: src }, view(150 + i, 0, 1920, 1080, 90));
  node[`${tag}_singleThread_16x9`] = +(10 / ((performance.now() - t0) / 1000)).toFixed(1);
  for (const nt of [8, 16, 22]) {
    const pool = new RemapPool(sw, sh, 3, 1920, 1080, nt); pool.src.set(src);
    await pool.run(view(0, 0, 1920, 1080, 90));
    t0 = performance.now();
    for (let i = 0; i < N; i++) await pool.run(view(150 + i, 5, 1920, 1080, 90));
    node[`${tag}_workers${nt}_16x9`] = +(N / ((performance.now() - t0) / 1000)).toFixed(1);
    await pool.close();
  }
}
results.nodeRemapFps = node; console.log(JSON.stringify(node));
writeFileSync(join(RES, 'bench_reframe.json'), JSON.stringify(results, null, 1));
