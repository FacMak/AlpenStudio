/**
 * Keyframe animation evaluated on a continuous time axis in SECONDS.
 * No frame numbers anywhere -> a frame at t=2.0 s is identical at 30, 60 or 120 fps.
 */
import type { AnimationDef, Easing } from './schema.ts';

export function ease(kind: Easing, u: number): number {
  const x = Math.min(1, Math.max(0, u));
  switch (kind) {
    case 'linear': return x;
    case 'ease-in': return x * x * x;
    case 'ease-out': return 1 - (1 - x) ** 3;
    case 'ease-in-out': return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
    case 'step': return x < 1 ? 0 : 1;
    case 'back-out': { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2; }
  }
}

export function evalKeyframes(anim: AnimationDef, tS: number): number {
  const k = anim.keyframes;
  if (tS <= k[0]!.t) return k[0]!.v;
  for (let i = 1; i < k.length; i++) {
    const a = k[i - 1]!, b = k[i]!;
    if (tS <= b.t) {
      const span = b.t - a.t;
      const u = span > 0 ? (tS - a.t) / span : 1;
      return a.v + (b.v - a.v) * ease(b.ease, u);
    }
  }
  return k[k.length - 1]!.v;
}

export interface AnimState { opacity: number; scale: number; offsetX: number; offsetY: number; rotation: number }

/** offsetX/offsetY are in units of the frame short edge (resolution-independent). */
export function evalAnimations(anims: AnimationDef[], tS: number): AnimState {
  const s: AnimState = { opacity: 1, scale: 1, offsetX: 0, offsetY: 0, rotation: 0 };
  for (const a of anims) {
    const v = evalKeyframes(a, tS);
    if (a.property === 'opacity') s.opacity *= Math.min(1, Math.max(0, v));
    else if (a.property === 'scale') s.scale *= v;
    else s[a.property] += v;
  }
  return s;
}

/** Frame index -> seconds with rational fps (num/den), e.g. 120000/1001. */
export function frameTime(frameIndex: number, fpsNum: number, fpsDen = 1): number {
  return (frameIndex * fpsDen) / fpsNum;
}
