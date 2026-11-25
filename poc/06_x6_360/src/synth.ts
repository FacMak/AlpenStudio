// Synthetic 360° test scene with exact ground truth.
// World-fixed textured background (3D value noise on the direction vector -> seamless at ±180°),
// world-fixed occluder pillar, a target (spherical cap, quartered pattern) moving across the
// camera-frame ±180° seam, and a camera yaw drift (the camera rotates against the world).
import { DEG, RAD, dirFromYawPitch, wrapDeg, type Vec3 } from './sphere.ts';

export interface SceneParams {
  W: number; H: number; fps: number; duration: number;
  targetRadiusDeg: number;
  occluder: { yaw: number; width: number; pitchMin: number; pitchMax: number };
}

export const DEFAULT_SCENE: SceneParams = {
  W: 3840, H: 1920, fps: 30, duration: 15,
  targetRadiusDeg: 3,
  occluder: { yaw: 271, width: 16, pitchMin: -60, pitchMax: 60 },
};

/** Target trajectory in WORLD coordinates. */
export function targetWorld(t: number): { yaw: number; pitch: number } {
  return { yaw: wrapDeg(150 + 11 * t), pitch: 5 + 12 * Math.sin((2 * Math.PI * t) / 9) };
}

/** Camera yaw drift (deg): camera yaw relative to world. Camera-frame yaw = world yaw - drift. */
export function cameraDrift(t: number): number {
  return 2.0 * t + 4 * Math.sin((2 * Math.PI * t) / 6);
}

// ---- 3D value noise (deterministic) ----
function hash3(x: number, y: number, z: number): number {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
  let r = 0;
  for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const w = (dx ? sx : 1 - sx) * (dy ? sy : 1 - sy) * (dz ? sz : 1 - sz);
    r += w * hash3(xi + dx, yi + dy, zi + dz);
  }
  return r;
}
function fbm(d: Vec3, scale: number): number {
  let a = 0.5, s = scale, r = 0;
  for (let o = 0; o < 4; o++) { r += a * noise3(d[0] * s, d[1] * s, d[2] * s); a *= 0.5; s *= 2.03; }
  return r;
}

/** Background colour as a function of world direction (seamless by construction). */
export function backgroundRGB(yaw: number, pitch: number): [number, number, number] {
  const d = dirFromYawPitch(yaw, pitch);
  const n = fbm(d, 6);
  let r: number, g: number, b: number;
  if (pitch > 0) { // sky with clouds
    const c = Math.max(0, n - 0.45) * 2.2;
    r = 90 + 140 * c; g = 140 + 100 * c; b = 220 + 30 * c;
  } else { // snow slope with darker patches (rocks/trees)
    const k = n > 0.58 ? 0.35 : 1;
    r = 215 * k + 25 * n; g = 220 * k + 25 * n; b = 230 * k + 20 * n;
  }
  // 15° lat/long grid (strong texture distractors)
  const gy = Math.abs(((yaw % 15) + 15) % 15 - 7.5), gp = Math.abs(((pitch % 15) + 15) % 15 - 7.5);
  if (gy > 7.3 || gp > 7.3) { r *= 0.6; g *= 0.6; b *= 0.6; }
  return [Math.min(255, r), Math.min(255, g), Math.min(255, b)];
}

export class SynthScene {
  readonly p: SceneParams;
  /** world background (rgb24) with occluder baked in */
  readonly bg: Uint8Array;
  /** occluder mask in world equirect */
  readonly occ: Uint8Array;

  constructor(p: SceneParams = DEFAULT_SCENE) {
    this.p = p;
    const { W, H } = p;
    this.bg = new Uint8Array(W * H * 3);
    this.occ = new Uint8Array(W * H);
    const o = p.occluder;
    for (let y = 0; y < H; y++) {
      const pitch = 90 - ((y + 0.5) / H) * 180;
      for (let x = 0; x < W; x++) {
        const yaw = ((x + 0.5) / W) * 360 - 180;
        const i = y * W + x;
        let c: [number, number, number];
        if (pitch >= o.pitchMin && pitch <= o.pitchMax && Math.abs(wrapDeg(yaw - o.yaw)) <= o.width / 2) {
          this.occ[i] = 1;
          const bark = noise3(yaw * 0.8, pitch * 0.15, 0.5);
          c = [70 + 40 * bark, 45 + 25 * bark, 25 + 15 * bark];
        } else c = backgroundRGB(yaw, pitch);
        this.bg[i * 3] = c[0]; this.bg[i * 3 + 1] = c[1]; this.bg[i * 3 + 2] = c[2];
      }
    }
  }

  /** Integer-pixel drift actually rendered (GT uses this exact value). */
  driftPx(t: number): number { return Math.round((cameraDrift(t) / 360) * this.p.W); }
  driftDeg(t: number): number { return (this.driftPx(t) * 360) / this.p.W; }

  /** Ground truth target direction in CAMERA (= video) frame. */
  targetCam(t: number): { yaw: number; pitch: number } {
    const w = targetWorld(t);
    return { yaw: wrapDeg(w.yaw - this.driftDeg(t)), pitch: w.pitch };
  }

  /** Render frame at time t into `out` (rgb24). Returns visible fraction of the target. */
  render(t: number, out: Uint8Array): number {
    const { W, H, targetRadiusDeg: rad } = this.p;
    const s = this.driftPx(t);
    // camera pixel x shows world pixel x + s (mod W)
    const sh = ((s % W) + W) % W;
    for (let y = 0; y < H; y++) {
      const row = y * W * 3;
      out.set(this.bg.subarray(row + sh * 3, row + W * 3), row);
      out.set(this.bg.subarray(row, row + sh * 3), row + (W - sh) * 3);
    }
    // target cap
    const tc = this.targetCam(t);
    const c = dirFromYawPitch(tc.yaw, tc.pitch);
    // tangent basis at target: e1 = east, e2 = north
    const yr = tc.yaw * DEG, pr = tc.pitch * DEG;
    const e1: Vec3 = [Math.cos(yr), 0, -Math.sin(yr)];
    const e2: Vec3 = [-Math.sin(pr) * Math.sin(yr), Math.cos(pr), -Math.sin(pr) * Math.cos(yr)];
    const margin = rad + 0.5;
    const y0 = Math.max(0, Math.floor(((90 - (tc.pitch + margin)) / 180) * H));
    const y1 = Math.min(H - 1, Math.ceil(((90 - (tc.pitch - margin)) / 180) * H));
    const maxAbsP = Math.min(89, Math.abs(tc.pitch) + margin);
    const halfYaw = Math.min(180, margin / Math.cos(maxAbsP * DEG));
    const xc = ((tc.yaw + 180) / 360) * W;
    const xr = Math.ceil((halfYaw / 360) * W);
    const pxDeg = 360 / W;
    let total = 0, visible = 0;
    for (let y = y0; y <= y1; y++) {
      const pitch = 90 - ((y + 0.5) / H) * 180;
      for (let xx = Math.floor(xc - xr); xx <= Math.ceil(xc + xr); xx++) {
        const x = ((xx % W) + W) % W;
        const yaw = ((x + 0.5) / W) * 360 - 180;
        const d = dirFromYawPitch(yaw, pitch);
        const dot = d[0] * c[0] + d[1] * c[1] + d[2] * c[2];
        const ang = Math.acos(Math.min(1, dot)) * RAD;
        if (ang > rad + pxDeg) continue;
        const a = Math.min(1, Math.max(0, (rad - ang) / pxDeg + 0.5)); // 1px AA edge
        if (a <= 0) continue;
        total += a;
        // world-fixed occluder (stored in world pixels: camera x + s)
        const wx = (x + sh) % W;
        if (this.occ[y * W + wx]) continue;
        visible += a;
        const u = d[0] * e1[0] + d[1] * e1[1] + d[2] * e1[2];
        const v = d[0] * e2[0] + d[1] * e2[1] + d[2] * e2[2];
        let col: [number, number, number];
        if (ang > rad * 0.78) col = [20, 20, 20];                     // dark rim
        else if ((u >= 0) !== (v >= 0)) col = [235, 30, 40];          // red quarters
        else col = [250, 210, 30];                                   // yellow quarters
        if (ang < rad * 0.18) col = [255, 255, 255];                  // white centre dot
        const i = (y * W + x) * 3;
        out[i] = out[i]! * (1 - a) + col[0] * a;
        out[i + 1] = out[i + 1]! * (1 - a) + col[1] * a;
        out[i + 2] = out[i + 2]! * (1 - a) + col[2] * a;
      }
    }
    return total > 0 ? visible / total : 0;
  }
}
