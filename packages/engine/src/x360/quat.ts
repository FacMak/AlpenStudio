// Quaternion orientation + keyframe interpolation for the virtual camera.
// Quaternion layout [w, x, y, z]; rotates camera-local vectors into world (see sphere.ts frame).
import { DEG, RAD, type Mat3, wrapDeg } from './sphere.ts';

export type Quat = [number, number, number, number];

export function qAxisAngle(ax: number, ay: number, az: number, angleRad: number): Quat {
  const s = Math.sin(angleRad / 2);
  return [Math.cos(angleRad / 2), ax * s, ay * s, az * s];
}

export function qMul(a: Quat, b: Quat): Quat {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}

export function qNormalize(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/**
 * Yaw (right-positive about +y), pitch (up-positive), roll (clockwise-positive as seen by viewer,
 * about the viewing axis). Order: R = Ry(yaw) * Rx(-pitch) * Rz(-roll).
 */
export function qFromYPR(yawDeg: number, pitchDeg: number, rollDeg = 0): Quat {
  const qy = qAxisAngle(0, 1, 0, yawDeg * DEG);
  const qp = qAxisAngle(1, 0, 0, -pitchDeg * DEG);
  const qr = qAxisAngle(0, 0, 1, -rollDeg * DEG);
  return qNormalize(qMul(qMul(qy, qp), qr));
}

export function qToMat3(q: Quat): Mat3 {
  const [w, x, y, z] = q;
  return new Float64Array([
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ]);
}

/** Inverse of qFromYPR (yaw/pitch of the forward axis, roll about it). */
export function qToYPR(q: Quat): { yaw: number; pitch: number; roll: number } {
  const m = qToMat3(q);
  // forward = column 2, up = column 1, right = column 0
  const fx = m[2], fy = m[5], fz = m[8];
  const yaw = Math.atan2(fx, fz) * RAD;
  const pitch = Math.asin(Math.max(-1, Math.min(1, fy))) * RAD;
  // roll: remove yaw/pitch, the remainder is a pure rotation about +z (= -roll)
  const qyp = qFromYPR(yaw, pitch, 0);
  const rem = qMul([qyp[0], -qyp[1], -qyp[2], -qyp[3]], q);
  const roll = -2 * Math.atan2(rem[3], rem[0]) * RAD;
  return { yaw: wrapDeg(yaw), pitch, roll: wrapDeg(roll) };
}

/** Shortest-path spherical linear interpolation. */
export function qSlerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb: Quat = b;
  if (dot < 0) { dot = -dot; bb = [-b[0], -b[1], -b[2], -b[3]]; } // shortest path
  if (dot > 0.9995) {
    return qNormalize([
      a[0] + t * (bb[0] - a[0]), a[1] + t * (bb[1] - a[1]),
      a[2] + t * (bb[2] - a[2]), a[3] + t * (bb[3] - a[3]),
    ]);
  }
  const th = Math.acos(dot), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return [wa * a[0] + wb * bb[0], wa * a[1] + wb * bb[1], wa * a[2] + wb * bb[2], wa * a[3] + wb * bb[3]];
}

export interface CameraKeyframe {
  /** seconds (frame-rate independent) */
  t: number;
  yaw: number; pitch: number; roll?: number;
  /** horizontal FOV in degrees */
  hfov: number;
  /** easing to the next keyframe */
  ease?: 'linear' | 'smooth';
}

export interface CameraPose { q: Quat; hfov: number }

/** Evaluate a keyframe track at time t (seconds). Keyframes must be sorted by t. */
export function evalCameraTrack(kfs: CameraKeyframe[], t: number): CameraPose {
  if (kfs.length === 0) throw new Error('empty camera track');
  const k0 = kfs[0]!;
  if (t <= k0.t || kfs.length === 1) return { q: qFromYPR(k0.yaw, k0.pitch, k0.roll ?? 0), hfov: k0.hfov };
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i]!, b = kfs[i + 1]!;
    if (t <= b.t) {
      let u = (t - a.t) / (b.t - a.t || 1);
      if ((a.ease ?? 'smooth') === 'smooth') u = u * u * (3 - 2 * u);
      const q = qSlerp(qFromYPR(a.yaw, a.pitch, a.roll ?? 0), qFromYPR(b.yaw, b.pitch, b.roll ?? 0), u);
      // FOV interpolated in tan-space so perceived zoom is uniform
      const ta = Math.tan((a.hfov * DEG) / 2), tb = Math.tan((b.hfov * DEG) / 2);
      const hfov = 2 * Math.atan(ta + (tb - ta) * u) * RAD;
      return { q, hfov };
    }
  }
  const kl = kfs[kfs.length - 1]!;
  return { q: qFromYPR(kl.yaw, kl.pitch, kl.roll ?? 0), hfov: kl.hfov };
}
