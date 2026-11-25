// Follow-cam: smooth the tracker output on the sphere and render 1080p 16:9 + 9:16 via FFmpeg v360
// (sendcmd per frame, reset_rot=1 => absolute angles), encode with h264_nvenc.
// usage: node scripts/followcam.ts [synth_4k]
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { followPath } from '../src/smooth.ts';
import { angleBetween, angDiff, DEG, RAD } from '../src/sphere.ts';
import { buildV360Commands } from '../src/v360.ts';

const DATA = join(import.meta.dirname, '..', '..', 'sample_data', '06_x6_360');
const RES = join(import.meta.dirname, '..', 'results');
const name = process.argv[2] ?? 'synth_4k';
const tr = JSON.parse(readFileSync(join(RES, `track_${name}_plain.json`), 'utf8')).perFrame as { f: number; yaw: number; pitch: number; state: string }[];
const gt = JSON.parse(readFileSync(join(DATA, `${name}.gt.json`), 'utf8')).frames as { t: number; yaw: number; pitch: number }[];
const fps = 30;
const samples = tr.map((s) => ({ t: s.f / fps, yaw: s.yaw, pitch: s.pitch, state: s.state }));

// smoothness metrics: RMS angular acceleration (deg/s^2) and mean/max offset to GT
function stats(p: { yaw: number; pitch: number }[]) {
  let acc = 0, n = 0;
  for (let i = 2; i < p.length; i++) {
    const v1y = angDiff(p[i - 2]!.yaw, p[i - 1]!.yaw), v2y = angDiff(p[i - 1]!.yaw, p[i]!.yaw);
    const v1p = p[i - 1]!.pitch - p[i - 2]!.pitch, v2p = p[i]!.pitch - p[i - 1]!.pitch;
    acc += ((v2y - v1y) ** 2 + (v2p - v1p) ** 2) * fps ** 4; n++;
  }
  const off = p.map((x, i) => angleBetween(x, gt[i]!));
  return { rmsAccelDegS2: +Math.sqrt(acc / n).toFixed(1), meanOffsetToGT: +(off.reduce((a, b) => a + b, 0) / off.length).toFixed(2), maxOffsetToGT: +Math.max(...off).toFixed(2) };
}
const paths = {
  raw: samples,
  oneEuro: followPath(samples, { mode: 'oneEuro', deadzoneDeg: 0.3 }),
  spring: followPath(samples, { mode: 'spring', deadzoneDeg: 0.3 }),
};
const smooth = Object.fromEntries(Object.entries(paths).map(([k, v]) => [k, stats(v)]));
console.log(JSON.stringify(smooth));

const path = paths.oneEuro;
const out: Record<string, unknown> = { smoothing: smooth, chosen: 'oneEuro' };
for (const [w, h, hfov, tag] of [[1920, 1080, 75, '16x9'], [1080, 1920, 55, '9x16']] as const) {
  const vfov = 2 * Math.atan(Math.tan((hfov * DEG) / 2) * h / w) * RAD;
  const cmdFile = join(DATA, 'tmp', `follow_${tag}.cmd`);
  writeFileSync(cmdFile, buildV360Commands(path.map((p, i) => ({ t: i / fps, yaw: p.yaw, pitch: p.pitch }))));
  const vf = `sendcmd=f='${cmdFile.replace(/\\/g, '/').replace(':', '\\:')}',v360=e:flat:reset_rot=1:yaw=${path[0]!.yaw.toFixed(3)}:pitch=${path[0]!.pitch.toFixed(3)}:h_fov=${hfov}:v_fov=${vfov.toFixed(3)}:w=${w}:h=${h}:interp=line`;
  const mp4 = join(DATA, `${name}_follow_${tag}.mp4`);
  const t0 = performance.now();
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-hwaccel', 'cuda', '-i', join(DATA, `${name}.mp4`), '-vf', vf,
    '-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const sec = (performance.now() - t0) / 1000;
  out[tag] = { file: mp4, hfov, vfov: +vfov.toFixed(2), renderFps: +(path.length / sec).toFixed(1) };
  for (const t of [3.3, 10.4, 12.0]) {
    spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(t), '-i', mp4, '-frames:v', '1', '-vf', tag === '16x9' ? 'scale=640:-2' : 'scale=-2:640', '-q:v', '5',
      join(import.meta.dirname, '..', 'screens', `follow_${tag}_t${t}.jpg`)]);
  }
}
console.log(JSON.stringify(out));
writeFileSync(join(RES, `followcam_${name}.json`), JSON.stringify(out, null, 1));
