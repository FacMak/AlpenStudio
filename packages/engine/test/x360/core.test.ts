import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wrapDeg, angDiff, dirFromYawPitch, yawPitchFromDir, equirectFromYawPitch, yawPitchFromEquirect,
  angleBetween, rectPixelToDir, dirToRectPixel, type RectilinearView,
} from '../../src/x360/sphere.ts';
import { qFromYPR, qToMat3, qToYPR, qSlerp, evalCameraTrack } from '../../src/x360/quat.ts';
import { remap, remapFloat } from '../../src/x360/remap.ts';
import { SynthScene, DEFAULT_SCENE } from '../../src/x360/synth.ts';
import { SphericalTracker } from '../../src/x360/tracker.ts';
import { followPath } from '../../src/x360/smooth.ts';

const close = (a: number, b: number, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);

test('wrap / angDiff across the seam', () => {
  close(wrapDeg(190), -170); close(wrapDeg(-180), 180); close(wrapDeg(540), 180);
  close(angDiff(179, -179), 2); close(angDiff(-179, 179), -2);
});

test('dir <-> yaw/pitch <-> equirect round trips', () => {
  for (const [y, p] of [[0, 0], [90, 10], [-135, -45], [180, 30], [179.99, 0], [-10, 89]] as const) {
    const r = yawPitchFromDir(dirFromYawPitch(y, p));
    close(angleBetween(r, { yaw: y, pitch: p }), 0, 1e-6);
    const [u, v] = equirectFromYawPitch(y, p, 3840, 1920);
    const b = yawPitchFromEquirect(u, v, 3840, 1920);
    close(angleBetween(b, { yaw: y, pitch: p }), 0, 1e-6);
  }
});

test('quaternion YPR: forward axis, roll round trip, shortest-path slerp over seam', () => {
  for (const [y, p, r] of [[30, 20, 0], [-170, -40, 15], [180, 5, -30], [0, 80, 45]] as const) {
    const m = qToMat3(qFromYPR(y, p, r));
    const fwd = yawPitchFromDir([m[2]!, m[5]!, m[8]!]);
    close(angleBetween(fwd, { yaw: y, pitch: p }), 0, 1e-9, 'forward');
    const back = qToYPR(qFromYPR(y, p, r));
    close(angDiff(back.yaw, y), 0, 1e-6); close(back.pitch, p, 1e-6); close(angDiff(back.roll, r), 0, 1e-6, 'roll');
  }
  const mid = qToYPR(qSlerp(qFromYPR(170, 0), qFromYPR(-170, 0), 0.5));
  close(Math.abs(mid.yaw), 180, 1e-6, 'slerp must go through the seam, not through 0');
  const pose = evalCameraTrack([{ t: 0, yaw: 160, pitch: 0, hfov: 90, ease: 'linear' }, { t: 2, yaw: -160, pitch: 0, hfov: 60 }], 1);
  close(Math.abs(qToYPR(pose.q).yaw), 180, 1e-6);
  assert.ok(pose.hfov < 90 && pose.hfov > 60);
});

test('rectilinear pixel <-> direction round trip; centre pixel = forward', () => {
  const v: RectilinearView = { width: 1920, height: 1080, hfov: 80, R: qToMat3(qFromYPR(-175, 12, 7)) };
  const c = yawPitchFromDir(rectPixelToDir(v, 960, 540));
  close(angleBetween(c, { yaw: -175, pitch: 12 }), 0, 1e-9);
  for (const [x, y] of [[0, 0], [1919.5, 3], [400, 1000]] as const) {
    const px = dirToRectPixel(v, rectPixelToDir(v, x, y))!;
    close(px[0], x, 1e-6); close(px[1], y, 1e-6);
  }
});

test('no seam crack: view centred on ±180° matches analytic field (float + 8-bit)', () => {
  const W = 1440, H = 720;
  const field = (d: number[]) => 0.5 + 0.3 * d[0]! + 0.2 * d[1]! - 0.25 * d[2]! + 0.1 * d[0]! * d[1]!; // smooth on the sphere
  const eq = new Float64Array(W * H), eq8 = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ypd = yawPitchFromEquirect(x + 0.5, y + 0.5, W, H);
    eq[y * W + x] = field(dirFromYawPitch(ypd.yaw, ypd.pitch)); eq8[y * W + x] = Math.round(eq[y * W + x]! * 255);
  }
  const view: RectilinearView = { width: 400, height: 225, hfov: 90, R: qToMat3(qFromYPR(180, 0, 0)) };
  const out = remapFloat(eq, W, H, view);
  let maxErr = 0, maxSeamCol = 0, maxStep = 0, maxStepSeam = 0;
  const out8 = remap({ width: W, height: H, channels: 1, data: eq8 }, view).data;
  let maxErr8 = 0;
  for (let y = 0; y < view.height; y++) for (let x = 0; x < view.width; x++) {
    const d = rectPixelToDir(view, x + 0.5, y + 0.5); const n = Math.hypot(...d);
    const e = Math.abs(out[y * view.width + x]! - field(d.map((k) => k / n)));
    maxErr = Math.max(maxErr, e); if (x === 199 || x === 200) maxSeamCol = Math.max(maxSeamCol, e);
    maxErr8 = Math.max(maxErr8, Math.abs(out8[y * view.width + x]! - field(d.map((k) => k / n)) * 255));
    if (x > 0) { const s = Math.abs(out[y * view.width + x]! - out[y * view.width + x - 1]!); maxStep = Math.max(maxStep, s); if (x === 200) maxStepSeam = Math.max(maxStepSeam, s); }
  }
  assert.ok(maxErr < 2e-4, `interp error ${maxErr}`);
  assert.ok(maxSeamCol <= maxErr, 'seam columns are not worse than the rest');
  assert.ok(maxStepSeam <= maxStep * 1.01, `no step at seam (${maxStepSeam} vs ${maxStep})`);
  assert.ok(maxErr8 <= 1.01, `8-bit error ${maxErr8} LSB`);
});

test('tracker follows synthetic target across the seam (small scene)', () => {
  const scene = new SynthScene({ ...DEFAULT_SCENE, W: 1920, H: 960, duration: 4 });
  const buf = new Uint8Array(1920 * 960 * 3);
  const tr = new SphericalTracker();
  let maxErr = 0;
  for (let i = 0; i <= 120; i += 1) {
    const t = i / 30; scene.render(t, buf);
    const g = scene.targetCam(t);
    const f = { width: 1920, height: 960, channels: 3, data: buf };
    const r = i === 0 ? tr.init(f, t, g.yaw, g.pitch, 6) : tr.update(f, t);
    maxErr = Math.max(maxErr, angleBetween(r, g));
  }
  assert.ok(maxErr < 1.0, `max err ${maxErr}`); // seam at ~t=3.3 s is inside this window
});

test('follow path is continuous across the seam and smoother than input', () => {
  const tr = Array.from({ length: 200 }, (_, i) => ({ t: i / 30, yaw: wrapDeg(160 + i * 0.3 + (i % 2 ? 0.4 : -0.4)), pitch: 0 }));
  for (const mode of ['oneEuro', 'spring'] as const) {
    const p = followPath(tr, { mode });
    for (let i = 1; i < p.length; i++) assert.ok(angleBetween(p[i]!, p[i - 1]!) < 1.0, `${mode} jump at ${i}`);
    const jitIn = tr.slice(1).reduce((s, x, i) => s + Math.abs(angDiff(tr[i]!.yaw, x.yaw) - 0.3), 0);
    const jitOut = p.slice(1).reduce((s, x, i) => s + Math.abs(angDiff(p[i]!.yaw, x.yaw) - 0.3), 0);
    assert.ok(jitOut < jitIn * 0.5, `${mode} jitter ${jitOut} vs ${jitIn}`);
  }
});
