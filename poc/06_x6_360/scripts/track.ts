// Run the spherical tracker on a synthetic clip and score it against ground truth.
// usage: node scripts/track.ts [synth_4k|synth_8k] [scenario: plain|correction]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decodeFrames } from '../src/ffio.ts';
import { SphericalTracker, type TrackResult } from '../src/tracker.ts';
import { angleBetween, angDiff } from '../src/sphere.ts';

const DATA = join(import.meta.dirname, '..', '..', 'sample_data', '06_x6_360');
const RES = join(import.meta.dirname, '..', 'results');
mkdirSync(RES, { recursive: true });
const name = process.argv[2] ?? 'synth_4k';
const scenario = process.argv[3] ?? 'plain';

interface GT { frame: number; t: number; yaw: number; pitch: number; visible: number }
const gt = JSON.parse(readFileSync(join(DATA, `${name}.gt.json`), 'utf8')) as { width: number; height: number; fps: number; targetRadiusDeg: number; frames: GT[] };
const { width: W, height: H } = gt;

const tracker = new SphericalTracker();
const out: (TrackResult & { err: number; visible: number })[] = [];
let trackMs = 0;
const tStart = performance.now();
let i = 0;
for await (const data of decodeFrames(join(DATA, `${name}.mp4`), { width: W, height: H, pixFmt: 'gray', pre: ['-hwaccel', 'cuda'] })) {
  const g = gt.frames[i]!;
  const frame = { width: W, height: H, channels: 1, data };
  const t0 = performance.now();
  let r: TrackResult;
  if (i === 0) r = tracker.init(frame, g.t, g.yaw, g.pitch, gt.targetRadiusDeg * 2); // simulated manual bbox click
  else if (scenario === 'correction' && i === 165) r = tracker.correct(frame, g.t, g.yaw, g.pitch); // user keyframe from GT
  else {
    if (scenario === 'correction' && i === 150) tracker.debugSetPosition(g.yaw + 14, g.pitch - 4); // simulate wrong lock / drift
    r = tracker.update(frame, g.t);
  }
  trackMs += performance.now() - t0;
  out.push({ ...r, err: angleBetween({ yaw: r.yaw, pitch: r.pitch }, g), visible: g.visible });
  i++;
}
const wall = performance.now() - tStart;

// ---- metrics ----
const errs = out.map((o) => o.err);
const vis = out.filter((o) => o.visible >= 0.5);
const pct = (a: number[], th: number) => (100 * a.filter((e) => e <= th).length) / (a.length || 1);
const sorted = [...errs].sort((a, b) => a - b);
const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
// seam crossings (GT yaw jumps across ±180)
const seamFrames: number[] = [];
for (let k = 1; k < gt.frames.length; k++) if (Math.abs(gt.frames[k]!.yaw - gt.frames[k - 1]!.yaw) > 180) seamFrames.push(k);
const seam = seamFrames.map((k) => {
  const win = out.slice(Math.max(0, k - 15), k + 15);
  return { frame: k, maxErrPm15: +Math.max(...win.map((o) => o.err)).toFixed(3), allTracked: win.every((o) => o.state === 'track') };
});
// occlusion: first frame with visible<0.5 .. first frame visible>=0.5 again
let occ: Record<string, number> | null = null;
const o0 = gt.frames.findIndex((f) => f.visible < 0.5);
if (o0 > 0) {
  const o1 = gt.frames.findIndex((f, k) => k > o0 && f.visible >= 0.5);
  const reacq = out.findIndex((o, k) => k >= o1 && o.state === 'track' && o.err < 3);
  const coastErrMax = Math.max(...out.slice(o0, o1).map((o) => o.err));
  occ = { hiddenFrom: o0, visibleAgain: o1, hiddenFrames: o1 - o0, reacquiredAt: reacq, framesToReacquire: reacq - o1, maxErrWhileHidden: +coastErrMax.toFixed(3),
    coastFrames: out.filter((o) => o.state !== 'track').length };
}
let corr: Record<string, number> | null = null;
if (scenario === 'correction') {
  const after = out.findIndex((o, k) => k >= 165 && o.err < 3);
  const stays = out.slice(165, 200).every((o) => o.err < 3);
  corr = { forcedWrongAt: 150, errAtForce: +out[150]!.err.toFixed(2), maxErrBeforeCorrection: +Math.max(...out.slice(150, 165).map((o) => o.err)).toFixed(2), correctionAt: 165, framesToLock: after - 165, staysLocked35f: stays ? 1 : 0 };
}
const summary = {
  clip: name, scenario, frames: out.length, resolution: `${W}x${H}`,
  meanErrDeg: +(errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(3),
  medianErrDeg: +q(0.5).toFixed(3), p95ErrDeg: +q(0.95).toFixed(3), maxErrDeg: +sorted[sorted.length - 1]!.toFixed(3),
  pctWithin3deg_all: +pct(errs, 3).toFixed(2), pctWithin3deg_visible: +pct(vis.map((o) => o.err), 3).toFixed(2),
  pctWithin1deg_visible: +pct(vis.map((o) => o.err), 1).toFixed(2),
  trackerMsPerFrame: +(trackMs / out.length).toFixed(2), trackerFps: +(1000 / (trackMs / out.length)).toFixed(1),
  endToEndFps_incl_decode: +((out.length * 1000) / wall).toFixed(1),
  seam, occlusion: occ, correction: corr,
  yawUnwrapCheck: angDiff(179, -179),
};
console.log(JSON.stringify(summary, null, 1));
writeFileSync(join(RES, `track_${name}_${scenario}.json`), JSON.stringify({ summary, perFrame: out.map((o, k) => ({ f: k, yaw: +o.yaw.toFixed(3), pitch: +o.pitch.toFixed(3), conf: +o.conf.toFixed(3), state: o.state, err: +o.err.toFixed(3), vis: o.visible })) }));
