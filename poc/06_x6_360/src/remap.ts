// CPU remap: equirect (interleaved 8-bit, 1 or 3/4 channels) -> rectilinear view.
// Horizontal sampling wraps modulo W, so views straddling the ±180° seam have no crack.
import { focalPx, type RectilinearView } from './sphere.ts';

export interface Image8 {
  width: number; height: number; channels: number;
  data: Uint8Array;
}

const INV_2PI = 1 / (2 * Math.PI);
const INV_PI = 1 / Math.PI;

/**
 * Render rows [y0, y1) of `view` from equirect `src` into `dst` (bilinear).
 * `dst.data` must be width*height*channels (same channel count as src).
 */
export function remapRows(src: Image8, view: RectilinearView, dst: Image8, y0 = 0, y1 = view.height): void {
  const W = src.width, H = src.height, C = src.channels;
  const sd = src.data, dd = dst.data;
  const R = view.R;
  const f = focalPx(view.width, view.hfov);
  const ow = view.width, oh = view.height;
  const inv = 1 / f;
  for (let y = y0; y < y1; y++) {
    const cy = -(y + 0.5 - oh / 2) * inv;
    const bx = R[1] * cy + R[2], by = R[4] * cy + R[5], bz = R[7] * cy + R[8];
    let o = y * ow * C;
    for (let x = 0; x < ow; x++) {
      const cx = (x + 0.5 - ow / 2) * inv;
      const dx = R[0] * cx + bx, dy = R[3] * cx + by, dz = R[6] * cx + bz;
      // u in [0, W): yaw = atan2(dx, dz); v in [0, H)
      let u = (Math.atan2(dx, dz) * INV_2PI + 0.5) * W - 0.5;
      let v = (0.5 - Math.atan2(dy, Math.sqrt(dx * dx + dz * dz)) * INV_PI) * H - 0.5;
      if (v < 0) v = 0; else if (v > H - 1) v = H - 1;
      let x0 = Math.floor(u);
      const fu = u - x0;
      const yi = Math.floor(v);
      const fv = v - yi;
      x0 = ((x0 % W) + W) % W;
      const x1 = x0 + 1 === W ? 0 : x0 + 1;           // seam wrap
      const y1i = yi + 1 < H ? yi + 1 : yi;
      const r0 = yi * W, r1 = y1i * W;
      const w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
      const i00 = (r0 + x0) * C, i10 = (r0 + x1) * C, i01 = (r1 + x0) * C, i11 = (r1 + x1) * C;
      for (let c = 0; c < C; c++) {
        dd[o++] = sd[i00 + c]! * w00 + sd[i10 + c]! * w10 + sd[i01 + c]! * w01 + sd[i11 + c]! * w11 + 0.5;
      }
    }
  }
}

export function remap(src: Image8, view: RectilinearView): Image8 {
  const dst: Image8 = { width: view.width, height: view.height, channels: src.channels, data: new Uint8Array(view.width * view.height * src.channels) };
  remapRows(src, view, dst);
  return dst;
}

/** Float-valued variant for numeric seam tests (single channel float image). */
export function remapFloat(src: Float64Array, W: number, H: number, view: RectilinearView): Float64Array {
  const out = new Float64Array(view.width * view.height);
  const R = view.R; const inv = 1 / focalPx(view.width, view.hfov);
  for (let y = 0; y < view.height; y++) for (let x = 0; x < view.width; x++) {
    const cx = (x + 0.5 - view.width / 2) * inv, cy = -(y + 0.5 - view.height / 2) * inv;
    const dx = R[0] * cx + R[1] * cy + R[2], dy = R[3] * cx + R[4] * cy + R[5], dz = R[6] * cx + R[7] * cy + R[8];
    const u = (Math.atan2(dx, dz) * INV_2PI + 0.5) * W - 0.5;
    let v = (0.5 - Math.atan2(dy, Math.hypot(dx, dz)) * INV_PI) * H - 0.5;
    v = Math.min(H - 1, Math.max(0, v));
    let x0 = Math.floor(u); const fu = u - x0; const yi = Math.floor(v); const fv = v - yi;
    x0 = ((x0 % W) + W) % W; const x1 = (x0 + 1) % W; const y1 = Math.min(H - 1, yi + 1);
    out[y * view.width + x] = src[yi * W + x0]! * (1 - fu) * (1 - fv) + src[yi * W + x1]! * fu * (1 - fv)
      + src[y1 * W + x0]! * (1 - fu) * fv + src[y1 * W + x1]! * fu * fv;
  }
  return out;
}
