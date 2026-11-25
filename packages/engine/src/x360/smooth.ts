// Follow-cam smoothing on the unit sphere (operates on direction vectors -> seam-free).
import { dirFromYawPitch, yawPitchFromDir, type Vec3, type YawPitch } from './sphere.ts';

function norm(v: Vec3): Vec3 { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; }

/** One-Euro filter (Casiez et al. 2012) applied component-wise to a direction vector. */
export class OneEuroDir {
  private x: Vec3 | null = null; private dx: Vec3 = [0, 0, 0]; private tPrev = 0;
  minCutoff: number; beta: number; dCutoff: number;
  constructor(minCutoff = 0.6, beta = 0.8, dCutoff = 1.0) { this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff; }
  private static alpha(cutoff: number, dt: number) { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); }
  filter(d: Vec3, t: number): Vec3 {
    if (!this.x) { this.x = d; this.tPrev = t; return d; }
    const dt = Math.max(1e-4, t - this.tPrev); this.tPrev = t;
    const ad = OneEuroDir.alpha(this.dCutoff, dt);
    const raw: Vec3 = [(d[0] - this.x[0]) / dt, (d[1] - this.x[1]) / dt, (d[2] - this.x[2]) / dt];
    this.dx = [this.dx[0] + ad * (raw[0] - this.dx[0]), this.dx[1] + ad * (raw[1] - this.dx[1]), this.dx[2] + ad * (raw[2] - this.dx[2])];
    const speed = Math.hypot(...this.dx); // rad/s (unit sphere)
    const a = OneEuroDir.alpha(this.minCutoff + this.beta * speed, dt);
    this.x = norm([this.x[0] + a * (d[0] - this.x[0]), this.x[1] + a * (d[1] - this.x[1]), this.x[2] + a * (d[2] - this.x[2])]);
    return this.x;
  }
}

/** Critically damped spring (exact integration) following a target direction. */
export class SpringDir {
  private x: Vec3 | null = null; private v: Vec3 = [0, 0, 0]; private tPrev = 0;
  /** omega = 2/smoothTime (rad/s) */
  smoothTime: number;
  constructor(smoothTime = 0.35) { this.smoothTime = smoothTime; }
  filter(target: Vec3, t: number): Vec3 {
    if (!this.x) { this.x = target; this.tPrev = t; return target; }
    const dt = Math.max(1e-4, t - this.tPrev); this.tPrev = t;
    const w = 2 / this.smoothTime, e = Math.exp(-w * dt);
    const nx: number[] = [], nv: number[] = [];
    for (let i = 0; i < 3; i++) {
      const c = this.x[i]! - target[i]!;
      const tmp = (this.v[i]! + w * c) * dt;
      nv.push((this.v[i]! - w * tmp) * e);
      nx.push(target[i]! + (c + tmp) * e);
    }
    this.x = norm(nx as Vec3); this.v = nv as Vec3;
    return this.x;
  }
}

export interface FollowSample { t: number; yaw: number; pitch: number; state?: string }

/**
 * Build a smoothed follow-cam path. During 'coast' the raw track is still used (it already
 * extrapolates); a deadzone (deg) keeps the camera still for tiny target jitter.
 */
export function followPath(track: FollowSample[], opts: { mode: 'oneEuro' | 'spring'; deadzoneDeg?: number; pitchOffset?: number } = { mode: 'oneEuro' }): YawPitch[] {
  const oe = new OneEuroDir(0.5, 0.6), sp = new SpringDir(0.4);
  const dz = Math.sin(((opts.deadzoneDeg ?? 0) * Math.PI) / 180);
  let held: Vec3 | null = null;
  return track.map((s) => {
    let d = dirFromYawPitch(s.yaw, s.pitch + (opts.pitchOffset ?? 0));
    if (held) {
      const dd = Math.hypot(d[0] - held[0], d[1] - held[1], d[2] - held[2]);
      if (dd < dz) d = held; else { const k = (dd - dz) / dd; d = norm([held[0] + (d[0] - held[0]) * k, held[1] + (d[1] - held[1]) * k, held[2] + (d[2] - held[2]) * k]); }
    }
    held = d;
    return yawPitchFromDir(opts.mode === 'spring' ? sp.filter(d, s.t) : oe.filter(d, s.t));
  });
}
