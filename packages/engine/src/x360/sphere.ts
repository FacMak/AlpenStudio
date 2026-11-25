// Spherical math for 2:1 equirectangular (equirect) media.
//
// Conventions (used everywhere in PoC 6):
//   * Right-handed camera/world frame: +x right, +y up, +z forward.
//   * yaw  (deg): 0 = forward = horizontal centre of the equirect, positive = to the right.
//                 Canonical range (-180, 180]; the ±180° seam is at the left/right image border.
//   * pitch(deg): +90 = up (top row), -90 = down (bottom row).
//   * Equirect pixel coords (u, v) are continuous, pixel centres at i+0.5.
//     u = (yaw + 180) / 360 * W,  v = (90 - pitch) / 180 * H.

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export type Vec3 = [number, number, number];
export interface YawPitch { yaw: number; pitch: number }

/** Wrap an angle in degrees to (-180, 180]. */
export function wrapDeg(a: number): number {
  let r = ((a + 180) % 360 + 360) % 360 - 180;
  if (r === -180) r = 180;
  return r;
}

/** Shortest signed angular difference b - a in degrees, in (-180, 180]. */
export function angDiff(a: number, b: number): number {
  return wrapDeg(b - a);
}

export function dirFromYawPitch(yawDeg: number, pitchDeg: number): Vec3 {
  const y = yawDeg * DEG, p = pitchDeg * DEG;
  const cp = Math.cos(p);
  return [cp * Math.sin(y), Math.sin(p), cp * Math.cos(y)];
}

export function yawPitchFromDir(d: Vec3): YawPitch {
  const n = Math.hypot(d[0], d[1], d[2]) || 1;
  const yaw = Math.atan2(d[0], d[2]) * RAD;
  const pitch = Math.asin(Math.max(-1, Math.min(1, d[1] / n))) * RAD;
  return { yaw: wrapDeg(yaw), pitch };
}

export function equirectFromYawPitch(yaw: number, pitch: number, W: number, H: number): [number, number] {
  return [((wrapDeg(yaw) + 180) / 360) * W, ((90 - pitch) / 180) * H];
}

export function yawPitchFromEquirect(u: number, v: number, W: number, H: number): YawPitch {
  return { yaw: wrapDeg((u / W) * 360 - 180), pitch: 90 - (v / H) * 180 };
}

/** Great-circle angle between two directions in degrees (numerically stable atan2 form). */
export function angleBetween(a: YawPitch, b: YawPitch): number {
  const da = dirFromYawPitch(a.yaw, a.pitch), db = dirFromYawPitch(b.yaw, b.pitch);
  const cx = da[1] * db[2] - da[2] * db[1];
  const cy = da[2] * db[0] - da[0] * db[2];
  const cz = da[0] * db[1] - da[1] * db[0];
  const dot = da[0] * db[0] + da[1] * db[1] + da[2] * db[2];
  return Math.atan2(Math.hypot(cx, cy, cz), dot) * RAD;
}

// ---------- rectilinear (pinhole) virtual camera ----------

/** 3x3 row-major rotation matrix (camera-local -> world). */
export type Mat3 = Float64Array;

export interface RectilinearView {
  width: number;
  height: number;
  /** horizontal field of view in degrees (< 180) */
  hfov: number;
  /** camera-local -> world rotation */
  R: Mat3;
}

export function focalPx(width: number, hfovDeg: number): number {
  return width / 2 / Math.tan((hfovDeg * DEG) / 2);
}

/** Direction (world) of rectilinear pixel (x, y) (continuous, pixel centre = i+0.5). */
export function rectPixelToDir(view: RectilinearView, x: number, y: number): Vec3 {
  const f = focalPx(view.width, view.hfov);
  const cx = (x - view.width / 2) / f;
  const cy = -(y - view.height / 2) / f;
  const R = view.R;
  return [
    R[0] * cx + R[1] * cy + R[2],
    R[3] * cx + R[4] * cy + R[5],
    R[6] * cx + R[7] * cy + R[8],
  ];
}

/** Project a world direction into the view. Returns null when behind the camera. */
export function dirToRectPixel(view: RectilinearView, d: Vec3): [number, number] | null {
  const R = view.R; // world->camera = R^T
  const lx = R[0] * d[0] + R[3] * d[1] + R[6] * d[2];
  const ly = R[1] * d[0] + R[4] * d[1] + R[7] * d[2];
  const lz = R[2] * d[0] + R[5] * d[1] + R[8] * d[2];
  if (lz <= 1e-9) return null;
  const f = focalPx(view.width, view.hfov);
  return [view.width / 2 + (lx / lz) * f, view.height / 2 - (ly / lz) * f];
}
