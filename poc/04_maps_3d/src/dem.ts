/**
 * Minimal DEM utilities: Web-Mercator tile math, a tiny PNG decoder (8-bit RGB/RGBA,
 * non-interlaced – the Terrarium/Terrain-RGB case) and Terrarium/Mapbox elevation decoding.
 * Used in Node for track elevation and as the base of a possible own (three.js) renderer.
 */
import { inflateSync } from 'node:zlib';

export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x, y };
}

export function tileToLonLat(x: number, y: number, z: number): [number, number] {
  const n = 2 ** z;
  const lon = (x / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  return [lon, lat];
}

/** All tiles covering bbox [S,W,N,E] at zoom z. */
export function tilesForBBox(bbox: [number, number, number, number], z: number): { z: number; x: number; y: number }[] {
  const [s, w, n, e] = bbox;
  const a = lonLatToTile(w, n, z);
  const b = lonLatToTile(e, s, z);
  const out: { z: number; x: number; y: number }[] = [];
  for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) out.push({ z, x, y });
  return out;
}

export interface DecodedPng {
  width: number;
  height: number;
  channels: 3 | 4;
  data: Uint8Array;
}

export function decodePng(buf: Uint8Array): DecodedPng {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('not a PNG');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  while (off + 8 <= buf.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(off + 8);
      height = dv.getUint32(off + 12);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) throw new Error(`unsupported PNG (depth ${bitDepth}, type ${colorType}, interlace ${interlace})`);
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096) throw new Error('bad PNG size');
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= channels ? out[dst + i - channels] : 0;
      const b = y > 0 ? out[dst - stride + i] : 0;
      const c = y > 0 && i >= channels ? out[dst - stride + i - channels] : 0;
      let v: number;
      switch (ft) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error('bad PNG filter');
      }
      out[dst + i] = v & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

export const terrariumElevation = (r: number, g: number, b: number): number => r * 256 + g + b / 256 - 32768;
export const mapboxElevation = (r: number, g: number, b: number): number => -10000 + (r * 65536 + g * 256 + b) * 0.1;

/** Elevation sampler over a set of decoded terrarium tiles at one zoom (bilinear). */
export class DemSampler {
  readonly z: number;
  private tiles = new Map<string, DecodedPng>();
  constructor(z: number) { this.z = z; }
  add(x: number, y: number, png: DecodedPng): void { this.tiles.set(`${x}/${y}`, png); }
  private px(gx: number, gy: number): number {
    const size = 256;
    const tx = Math.floor(gx / size), ty = Math.floor(gy / size);
    const t = this.tiles.get(`${tx}/${ty}`);
    if (!t) return NaN;
    const ix = Math.min(t.width - 1, Math.max(0, gx - tx * size));
    const iy = Math.min(t.height - 1, Math.max(0, gy - ty * size));
    const o = (iy * t.width + ix) * t.channels;
    return terrariumElevation(t.data[o], t.data[o + 1], t.data[o + 2]);
  }
  elevation(lon: number, lat: number): number {
    const { x, y } = lonLatToTile(lon, lat, this.z);
    const gx = x * 256 - 0.5, gy = y * 256 - 0.5;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const e00 = this.px(x0, y0), e10 = this.px(x0 + 1, y0), e01 = this.px(x0, y0 + 1), e11 = this.px(x0 + 1, y0 + 1);
    return (e00 * (1 - fx) + e10 * fx) * (1 - fy) + (e01 * (1 - fx) + e11 * fx) * fy;
  }
}
