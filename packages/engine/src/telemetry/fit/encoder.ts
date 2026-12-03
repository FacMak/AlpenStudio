/**
 * Minimal FIT encoder (protocol 2.0, developer fields, compressed timestamp
 * headers, little/big endian definitions). Used to GENERATE realistic test
 * files – AlpenStudio itself never writes FIT files of the user.
 */
import { fitCrc } from './crc.ts';
import { BASE_INFO, FIT_EPOCH_MS } from './profile.ts';

export type FitValue = number | bigint | string | number[] | Uint8Array;

export interface EncField {
  num: number;
  type: number; // base type id
  value: FitValue | undefined; // undefined => invalid value
  /** byte size (strings / arrays); default from type */
  size?: number;
}

export interface EncDevField {
  num: number;
  devIndex: number;
  type: number;
  value: FitValue | undefined;
  size?: number;
}

export interface WriteOpts {
  bigEndian?: boolean;
  /** use compressed timestamp header (field 253 removed, offset in header) */
  compressedTimestampMs?: number;
}

export class FitEncoder {
  private chunks: Buffer[] = [];
  private defs = new Map<string, number>(); // signature -> local num
  private localSig: (string | undefined)[] = new Array(16);
  private nextLocal = 0;
  private lastTs = 0; // FIT seconds of last full timestamp

  static fitTime(ms: number): number {
    return Math.round((ms - FIT_EPOCH_MS) / 1000);
  }

  write(globalNum: number, fields: EncField[], devFields: EncDevField[] = [], opts: WriteOpts = {}): void {
    let compressedOffset: number | undefined;
    let fieldsUsed = fields;
    if (opts.compressedTimestampMs !== undefined) {
      const t = FitEncoder.fitTime(opts.compressedTimestampMs);
      if (t - this.lastTs < 32 && t >= this.lastTs) {
        compressedOffset = t & 0x1f;
        this.lastTs = t;
        fieldsUsed = fields.filter((f) => f.num !== 253);
      }
    }
    const ts = fieldsUsed.find((f) => f.num === 253);
    if (ts && typeof ts.value === 'number') this.lastTs = ts.value;

    const sizes = fieldsUsed.map((f) => f.size ?? sizeOf(f.type, f.value));
    const devSizes = devFields.map((f) => f.size ?? sizeOf(f.type, f.value));
    const sig = `${globalNum}|${opts.bigEndian ? 1 : 0}|${fieldsUsed.map((f, i) => `${f.num}:${sizes[i]}:${f.type}`).join(',')}|${devFields.map((f, i) => `${f.num}:${devSizes[i]}:${f.devIndex}`).join(',')}`;
    let local = this.defs.get(sig);
    const maxLocal = compressedOffset !== undefined ? 4 : 16; // compressed header has only 2 bits
    if (local === undefined || this.localSig[local] !== sig || local >= maxLocal) {
      local = this.nextLocal % maxLocal;
      this.nextLocal = (this.nextLocal + 1) % 16;
      if (this.localSig[local] !== undefined) this.defs.delete(this.localSig[local]!);
      this.defs.set(sig, local);
      this.localSig[local] = sig;
      const hasDev = devFields.length > 0;
      const d = Buffer.alloc(6 + fieldsUsed.length * 3 + (hasDev ? 1 + devFields.length * 3 : 0));
      d[0] = 0x40 | (hasDev ? 0x20 : 0) | local;
      d[1] = 0;
      d[2] = opts.bigEndian ? 1 : 0;
      if (opts.bigEndian) d.writeUInt16BE(globalNum, 3);
      else d.writeUInt16LE(globalNum, 3);
      d[5] = fieldsUsed.length;
      let p = 6;
      fieldsUsed.forEach((f, i) => {
        d[p++] = f.num;
        d[p++] = sizes[i]!;
        d[p++] = f.type;
      });
      if (hasDev) {
        d[p++] = devFields.length;
        devFields.forEach((f, i) => {
          d[p++] = f.num;
          d[p++] = devSizes[i]!;
          d[p++] = f.devIndex;
        });
      }
      this.chunks.push(d);
    }
    const header = compressedOffset !== undefined ? 0x80 | (local << 5) | compressedOffset : local;
    const body = Buffer.alloc(1 + sizes.reduce((a, b) => a + b, 0) + devSizes.reduce((a, b) => a + b, 0));
    body[0] = header;
    let p = 1;
    fieldsUsed.forEach((f, i) => (p = writeValue(body, p, f.type, f.value, sizes[i]!, !!opts.bigEndian)));
    devFields.forEach((f, i) => (p = writeValue(body, p, f.type, f.value, devSizes[i]!, !!opts.bigEndian)));
    this.chunks.push(body);
  }

  finish(profileVersion = 21222): Buffer {
    const data = Buffer.concat(this.chunks);
    const h = Buffer.alloc(14);
    h[0] = 14;
    h[1] = 0x20; // protocol 2.0
    h.writeUInt16LE(profileVersion, 2);
    h.writeUInt32LE(data.length, 4);
    h.write('.FIT', 8, 'latin1');
    h.writeUInt16LE(fitCrc(h, 0, 12), 12);
    const all = Buffer.concat([h, data, Buffer.alloc(2)]);
    all.writeUInt16LE(fitCrc(all, 0, all.length - 2), all.length - 2);
    return all;
  }
}

function sizeOf(type: number, v: FitValue | undefined): number {
  const info = BASE_INFO[type]!;
  if (type === 0x07) return typeof v === 'string' ? Buffer.byteLength(v, 'utf8') + 1 : 1;
  if (Array.isArray(v)) return v.length * info.size;
  if (v instanceof Uint8Array) return v.length;
  return info.size;
}

function writeValue(b: Buffer, p: number, type: number, v: FitValue | undefined, size: number, be: boolean): number {
  const info = BASE_INFO[type]!;
  if (type === 0x07) {
    const s = typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.alloc(0);
    s.copy(b, p, 0, Math.min(s.length, size - 1));
    return p + size;
  }
  if (v instanceof Uint8Array) {
    Buffer.from(v).copy(b, p);
    return p + size;
  }
  const arr = Array.isArray(v) ? v : [v];
  const n = size / info.size;
  for (let i = 0; i < n; i++) {
    const x = arr[i] ?? undefined;
    writeScalar(b, p + i * info.size, type, x === undefined ? info.invalid : (x as number | bigint), be);
  }
  return p + size;
}

function writeScalar(b: Buffer, p: number, type: number, v: number | bigint, be: boolean): void {
  const n = typeof v === 'bigint' ? v : Number.isNaN(v) ? NaN : v;
  switch (type) {
    case 0x00: case 0x02: case 0x0a: case 0x0d: b.writeUInt8(Number(n) & 0xff, p); break;
    case 0x01: b.writeInt8(Number(n), p); break;
    case 0x83: be ? b.writeInt16BE(Number(n), p) : b.writeInt16LE(Number(n), p); break;
    case 0x84: case 0x8b: be ? b.writeUInt16BE(Number(n), p) : b.writeUInt16LE(Number(n), p); break;
    case 0x85: be ? b.writeInt32BE(Number(n), p) : b.writeInt32LE(Number(n), p); break;
    case 0x86: case 0x8c: be ? b.writeUInt32BE(Number(n), p) : b.writeUInt32LE(Number(n), p); break;
    case 0x88:
      if (Number.isNaN(n)) b.writeUInt32LE(0xffffffff, p);
      else be ? b.writeFloatBE(Number(n), p) : b.writeFloatLE(Number(n), p);
      break;
    case 0x89:
      if (Number.isNaN(n)) b.fill(0xff, p, p + 8);
      else be ? b.writeDoubleBE(Number(n), p) : b.writeDoubleLE(Number(n), p);
      break;
    case 0x8e: be ? b.writeBigInt64BE(BigInt(n), p) : b.writeBigInt64LE(BigInt(n), p); break;
    case 0x8f: case 0x90: be ? b.writeBigUInt64BE(BigInt(n), p) : b.writeBigUInt64LE(BigInt(n), p); break;
    default: throw new Error(`type ${type}`);
  }
}
