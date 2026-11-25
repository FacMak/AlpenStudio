// (1) Seam-crack check with a smooth, seamless test field for both Node remap and FFmpeg v360.
// (2) Verify that v360 'sendcmd yaw' is absolute (not cumulative).
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { qFromYPR, qToMat3 } from '../src/quat.ts';
import { remap } from '../src/remap.ts';
import { dirFromYawPitch, yawPitchFromEquirect, DEG, RAD } from '../src/sphere.ts';

const DATA = join(import.meta.dirname, '..', '..', 'sample_data', '06_x6_360');
const W = 3840, H = 1920, OW = 1920, OH = 1080;
const vf = (hf: number) => 2 * Math.atan(Math.tan((hf * DEG) / 2) * OH / OW) * RAD;
const eq = new Uint8Array(W * H * 3);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const p = yawPitchFromEquirect(x + 0.5, y + 0.5, W, H); const d = dirFromYawPitch(p.yaw, p.pitch);
  const i = (y * W + x) * 3;
  eq[i] = Math.round(128 + 100 * d[0]); eq[i + 1] = Math.round(128 + 100 * d[1]); eq[i + 2] = Math.round(128 + 60 * d[2] + 40 * d[0] * d[1]); // round, not truncate (truncation creates a fake 1-LSB step at d.x=0 = seam)
}
function v360(src: Uint8Array, filter: string, n = 1): Uint8Array {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', '-vf', filter, '-frames:v', String(n), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: src, maxBuffer: 1 << 30 });
  return new Uint8Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length);
}
function stepStats(img: Uint8Array) {
  const col: number[] = [];
  for (let x = 1; x < OW; x++) { let s = 0; for (let y = 0; y < OH; y++) for (let c = 0; c < 3; c++) s += Math.abs(img[(y * OW + x) * 3 + c]! - img[(y * OW + x - 1) * 3 + c]!); col.push(s / (OH * 3)); }
  const nb = col.slice(940, 980).filter((_, k) => k !== 19);
  return { seamColStep: +col[959]!.toFixed(4), neighbourMean: +(nb.reduce((a, b) => a + b, 0) / nb.length).toFixed(4), globalMax: +Math.max(...col).toFixed(4) };
}
const node = remap({ width: W, height: H, channels: 3, data: eq }, { width: OW, height: OH, hfov: 90, R: qToMat3(qFromYPR(180, 0, 0)) }).data;
const ff = v360(eq, `v360=e:flat:yaw=180:h_fov=90:v_fov=${vf(90).toFixed(4)}:w=${OW}:h=${OH}:interp=line`);
const out: Record<string, unknown> = { seamSmoothField: { node: stepStats(node), v360: stepStats(ff) } };

// sendcmd absolute vs cumulative: 3 identical input frames, commands set yaw 100 at t=0.0333 and 100 again at 0.0667
const three = new Uint8Array(W * H * 3 * 3); three.set(eq, 0); three.set(eq, eq.length); three.set(eq, eq.length * 2);
const cmd = join(DATA, 'tmp', 'cmd_abs.txt'); writeFileSync(cmd, '0.0333 v360 yaw 100;\n0.0666 v360 yaw 100;\n');
const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', '30', '-i', '-', '-vf',
  `sendcmd=f='${cmd.replace(/\\/g, '/').replace(':', '\\:')}',v360=e:flat:yaw=0:reset_rot=1:h_fov=90:v_fov=${vf(90).toFixed(4)}:w=${OW}:h=${OH}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: three, maxBuffer: 1 << 30 });
const fs = r.stdout.length / (OW * OH * 3);
const f2 = new Uint8Array(r.stdout.buffer, r.stdout.byteOffset + 2 * OW * OH * 3, OW * OH * 3);
const ref100 = remap({ width: W, height: H, channels: 3, data: eq }, { width: OW, height: OH, hfov: 90, R: qToMat3(qFromYPR(100, 0, 0)) }).data;
const ref200 = remap({ width: W, height: H, channels: 3, data: eq }, { width: OW, height: OH, hfov: 90, R: qToMat3(qFromYPR(-160, 0, 0)) }).data;
const mad = (a: Uint8Array, b: Uint8Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!); return +(s / a.length).toFixed(3); };
out.sendcmd = { framesOut: fs, madVsAbsolute100: mad(f2, ref100), madVsCumulative200: mad(f2, ref200) };
console.log(JSON.stringify(out));
writeFileSync(join(import.meta.dirname, '..', 'results', 'seam_v360.json'), JSON.stringify(out, null, 1));
void execFileSync;
