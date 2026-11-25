// Spherical single-target tracker (no external deps, permissive by construction).
// Each frame a small rectilinear view is re-projected around the PREDICTED target direction
// (removes equirect distortion and the ±180° seam), an NCC template search finds the target,
// and a constant-angular-velocity Kalman filter (per axis, yaw unwrapped) predicts/coasts.
// Occlusion: peak NCC < confLow -> coast on angular velocity with growing search radius;
// re-acquire when NCC >= confReacquire. Manual correction keyframes re-seed position + template.
import { DEG, RAD, angDiff, wrapDeg, rectPixelToDir, yawPitchFromDir, type RectilinearView } from './sphere.ts';
import { qFromYPR, qToMat3 } from './quat.ts';
import { remapRows, type Image8 } from './remap.ts';

export interface TrackerConfig {
  templatePx: number;        // template edge length in view pixels
  templateScale: number;     // template covers targetSize * templateScale
  searchPx: number;          // base search radius (view px)
  searchGrowPx: number;      // extra radius per coasted frame
  searchMaxPx: number;
  confLow: number;           // below -> occluded/coast
  confHigh: number;          // above -> template update allowed
  confReacquire: number;     // needed to leave coast state
  templateLR: number;        // template blending rate
  maxCoastFrames: number;    // after this -> 'lost' (stop moving, keep searching)
  procNoise: number;         // Kalman accel noise (deg/s^2)
  measNoise: number;         // Kalman measurement noise (deg)
}

export const DEFAULT_TRACKER: TrackerConfig = {
  templatePx: 40, templateScale: 1.35, searchPx: 20, searchGrowPx: 2, searchMaxPx: 90,
  confLow: 0.45, confHigh: 0.75, confReacquire: 0.6, templateLR: 0.08, maxCoastFrames: 120,
  procNoise: 60, measNoise: 0.15,
};

export type TrackState = 'track' | 'coast' | 'lost';
export interface TrackResult { t: number; yaw: number; pitch: number; conf: number; state: TrackState; corrected?: boolean }

class Kalman1D {
  x = 0; v = 0; P = [[1, 0], [0, 100]];
  private q: number; private r: number;
  constructor(q: number, r: number) { this.q = q; this.r = r; }
  reset(x: number, v = 0) { this.x = x; this.v = v; this.P = [[this.r * this.r, 0], [0, 100]]; }
  predict(dt: number) {
    this.x += this.v * dt;
    const [[a, b], [c, d]] = this.P as [[number, number], [number, number]];
    const q = this.q * this.q;
    const dt2 = dt * dt;
    this.P = [[a + dt * (b + c) + dt2 * d + q * dt2 * dt2 / 4, b + dt * d + q * dt2 * dt / 2],
              [c + dt * d + q * dt2 * dt / 2, d + q * dt2]];
  }
  update(z: number) {
    const [[a, b], [c, d]] = this.P as [[number, number], [number, number]];
    const S = a + this.r * this.r;
    const k0 = a / S, k1 = c / S;
    const y = z - this.x;
    this.x += k0 * y; this.v += k1 * y;
    this.P = [[(1 - k0) * a, (1 - k0) * b], [c - k1 * a, d - k1 * b]];
  }
}

export class SphericalTracker {
  readonly cfg: TrackerConfig;
  private ky: Kalman1D; private kp: Kalman1D;
  private tmpl: Float32Array | null = null;      // adaptive template (zero-mean, unit norm)
  private tmpl0: Float32Array | null = null;     // anchor template from init/correction
  private degPerPx = 0.2;
  private lastT = 0;
  private coast = 0;
  state: TrackState = 'track';

  constructor(cfg: Partial<TrackerConfig> = {}) {
    this.cfg = { ...DEFAULT_TRACKER, ...cfg };
    this.ky = new Kalman1D(this.cfg.procNoise, this.cfg.measNoise);
    this.kp = new Kalman1D(this.cfg.procNoise, this.cfg.measNoise);
  }

  private view(yaw: number, pitch: number, sizePx: number): RectilinearView {
    const f = 1 / (this.degPerPx * DEG);
    const hfov = 2 * Math.atan(sizePx / 2 / f) * RAD;
    return { width: sizePx, height: sizePx, hfov, R: qToMat3(qFromYPR(yaw, pitch, 0)) };
  }

  private sample(frame: Image8, yaw: number, pitch: number, sizePx: number): { img: Float32Array; v: RectilinearView } {
    const v = this.view(yaw, pitch, sizePx);
    const dst: Image8 = { width: sizePx, height: sizePx, channels: frame.channels, data: new Uint8Array(sizePx * sizePx * frame.channels) };
    remapRows(frame, v, dst);
    const img = new Float32Array(sizePx * sizePx);
    if (frame.channels === 1) for (let i = 0; i < img.length; i++) img[i] = dst.data[i]!;
    else for (let i = 0; i < img.length; i++) img[i] = 0.299 * dst.data[i * 3]! + 0.587 * dst.data[i * 3 + 1]! + 0.114 * dst.data[i * 3 + 2]!;
    return { img, v };
  }

  private static normalize(p: Float32Array): Float32Array {
    let m = 0; for (const x of p) m += x; m /= p.length;
    let s = 0; const o = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) { o[i] = p[i]! - m; s += o[i]! * o[i]!; }
    const n = Math.sqrt(s) || 1; for (let i = 0; i < o.length; i++) o[i] = o[i]! / n;
    return o;
  }

  private seed(frame: Image8, yaw: number, pitch: number) {
    const T = this.cfg.templatePx;
    const { img } = this.sample(frame, yaw, pitch, T);
    this.tmpl0 = SphericalTracker.normalize(img);
    this.tmpl = Float32Array.from(this.tmpl0);
  }

  /** Manual selection: target centre + angular diameter (deg). */
  init(frame: Image8, t: number, yaw: number, pitch: number, sizeDeg: number): TrackResult {
    this.degPerPx = (sizeDeg * this.cfg.templateScale) / this.cfg.templatePx;
    this.ky.reset(yaw); this.kp.reset(pitch);
    this.seed(frame, yaw, pitch);
    this.lastT = t; this.coast = 0; this.state = 'track';
    return { t, yaw: wrapDeg(yaw), pitch, conf: 1, state: 'track', corrected: true };
  }

  /** Manual correction keyframe: re-seed position (+template) and keep velocity unless told otherwise. */
  correct(frame: Image8, t: number, yaw: number, pitch: number, resetVelocity = false): TrackResult {
    const vy = resetVelocity ? 0 : this.ky.v, vp = resetVelocity ? 0 : this.kp.v;
    this.ky.reset(this.ky.x + angDiff(this.ky.x, yaw), vy); this.kp.reset(pitch, vp);
    this.seed(frame, yaw, pitch);
    this.lastT = t; this.coast = 0; this.state = 'track';
    return { t, yaw: wrapDeg(yaw), pitch, conf: 1, state: 'track', corrected: true };
  }

  /** Force state (testing): simulate a wrong lock. */
  debugSetPosition(yaw: number, pitch: number) { this.ky.x = yaw; this.kp.x = pitch; }

  update(frame: Image8, t: number): TrackResult {
    const c = this.cfg, T = c.templatePx;
    const dt = Math.max(1e-3, t - this.lastT); this.lastT = t;
    if (this.state !== 'lost') { this.ky.predict(dt); this.kp.predict(dt); }
    const S = Math.min(c.searchMaxPx, c.searchPx + c.searchGrowPx * this.coast);
    const size = T + 2 * S;
    const py = wrapDeg(this.ky.x), pp = Math.max(-89, Math.min(89, this.kp.x));
    const { img, v } = this.sample(frame, py, pp, size);
    const best = this.ncc(img, size, S);
    const need = this.state === 'track' ? c.confLow : c.confReacquire;
    if (best.score >= need) {
      const cx = best.x + T / 2, cy = best.y + T / 2; // template centre in view px
      const m = yawPitchFromDir(rectPixelToDir(v, cx, cy));
      this.ky.update(this.ky.x + angDiff(this.ky.x, m.yaw));
      this.kp.update(m.pitch);
      if (best.score >= c.confHigh && this.tmpl) {
        // blend matched patch into adaptive template, re-normalise
        const patch = new Float32Array(T * T);
        const bx = Math.round(best.x), by = Math.round(best.y);
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) patch[y * T + x] = img[(by + y) * size + bx + x]!;
        const pn = SphericalTracker.normalize(patch);
        for (let i = 0; i < pn.length; i++) this.tmpl[i] = (1 - c.templateLR) * this.tmpl[i]! + c.templateLR * pn[i]!;
        this.tmpl = SphericalTracker.normalize(this.tmpl);
      }
      this.state = 'track'; this.coast = 0;
    } else {
      this.coast++;
      this.state = this.coast > c.maxCoastFrames ? 'lost' : 'coast';
    }
    return { t, yaw: wrapDeg(this.ky.x), pitch: this.kp.x, conf: best.score, state: this.state };
  }

  /** NCC of both templates over the search window; sub-pixel parabolic peak. */
  private ncc(img: Float32Array, size: number, S: number): { x: number; y: number; score: number } {
    const T = this.cfg.templatePx, n = T * T;
    // integral images for local mean / energy
    const W1 = size + 1;
    const I = new Float64Array(W1 * W1), I2 = new Float64Array(W1 * W1);
    for (let y = 0; y < size; y++) {
      let rs = 0, rs2 = 0;
      for (let x = 0; x < size; x++) {
        const p = img[y * size + x]!; rs += p; rs2 += p * p;
        I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1]! + rs; I2[(y + 1) * W1 + x + 1] = I2[y * W1 + x + 1]! + rs2;
      }
    }
    const N = 2 * S + 1;
    const score = new Float32Array(N * N);
    const tA = this.tmpl!, tB = this.tmpl0!;
    let bi = 0, bs = -2;
    for (let oy = 0; oy < N; oy++) for (let ox = 0; ox < N; ox++) {
      const s = I[(oy + T) * W1 + ox + T]! - I[oy * W1 + ox + T]! - I[(oy + T) * W1 + ox]! + I[oy * W1 + ox]!;
      const s2 = I2[(oy + T) * W1 + ox + T]! - I2[oy * W1 + ox + T]! - I2[(oy + T) * W1 + ox]! + I2[oy * W1 + ox]!;
      const varN = s2 - (s * s) / n;
      if (varN < 1e-3) { score[oy * N + ox] = 0; continue; }
      let a = 0, b = 0;
      for (let y = 0; y < T; y++) {
        const r = (oy + y) * size + ox, tr = y * T;
        for (let x = 0; x < T; x++) { const p = img[r + x]!; a += p * tA[tr + x]!; b += p * tB[tr + x]!; }
      }
      // template is zero-mean, so sum(p*t) == sum((p-mean)*t)
      const sc = Math.max(a, b) / Math.sqrt(varN);
      score[oy * N + ox] = sc;
      if (sc > bs) { bs = sc; bi = oy * N + ox; }
    }
    const by = Math.floor(bi / N), bx = bi % N;
    const sub = (l: number, c: number, r: number) => { const d = l - 2 * c + r; return d < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / d)) : 0; };
    const dx = bx > 0 && bx < N - 1 ? sub(score[by * N + bx - 1]!, bs, score[by * N + bx + 1]!) : 0;
    const dy = by > 0 && by < N - 1 ? sub(score[(by - 1) * N + bx]!, bs, score[(by + 1) * N + bx]!) : 0;
    return { x: bx + dx, y: by + dy, score: bs };
  }
}
