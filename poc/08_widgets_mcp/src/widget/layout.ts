/**
 * Resolve normalized widget layout -> pixel rectangle for a given output frame.
 *
 * Rules (aspect-aware, resolution-independent):
 *  1. Orientation override (layout.portrait / layout.landscape) is merged first.
 *  2. Box height = size * min(W,H); width = height * aspect  -> widgets keep their size relative
 *     to the SHORT edge, so a gauge is equally "big" in 16:9 and 9:16 and never distorted.
 *  3. (x,y) are normalized inside the safe area; `anchor` says which box point sits on (x,y).
 *  4. clamp=true: shift the box back into the safe area; if it is larger than the safe area,
 *     shrink uniformly (aspect preserved).
 */
import type { Anchor, LayoutDef } from './schema.ts';

export interface Rect { x: number; y: number; w: number; h: number }

const ANCHOR_FRAC: Record<Anchor, [number, number]> = {
  'top-left': [0, 0], top: [0.5, 0], 'top-right': [1, 0],
  left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
  'bottom-left': [0, 1], bottom: [0.5, 1], 'bottom-right': [1, 1],
};

export function resolveLayout(layout: LayoutDef, W: number, H: number): Rect {
  const portrait = H > W;
  const o = (portrait ? layout.portrait : layout.landscape) ?? {};
  const anchor = o.anchor ?? layout.anchor;
  const x = o.x ?? layout.x;
  const y = o.y ?? layout.y;
  const size = o.size ?? layout.size;
  const sa = layout.safeArea;
  const minDim = Math.min(W, H);
  const safe: Rect = { x: sa.left * W, y: sa.top * H, w: W * (1 - sa.left - sa.right), h: H * (1 - sa.top - sa.bottom) };

  let h = size * minDim;
  let w = h * layout.aspect;
  if (layout.clamp) {
    const k = Math.min(1, safe.w / w, safe.h / h);
    w *= k; h *= k;
  }
  const [ax, ay] = ANCHOR_FRAC[anchor];
  let bx = safe.x + x * safe.w - ax * w;
  let by = safe.y + y * safe.h - ay * h;
  if (layout.clamp) {
    bx = Math.min(Math.max(bx, safe.x), safe.x + safe.w - w);
    by = Math.min(Math.max(by, safe.y), safe.y + safe.h - h);
  }
  return { x: bx, y: by, w, h };
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function rectInside(inner: Rect, outer: Rect, eps = 0.5): boolean {
  return inner.x >= outer.x - eps && inner.y >= outer.y - eps && inner.x + inner.w <= outer.x + outer.w + eps && inner.y + inner.h <= outer.y + outer.h + eps;
}
