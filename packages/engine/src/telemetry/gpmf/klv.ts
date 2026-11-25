/**
 * GoPro GPMF KLV parser (spec: github.com/gopro/gpmf-parser, Apache-2.0 docs).
 * Header: FourCC(4) | type(1) | structSize(1) | repeat(2, BE); payload padded to 4 bytes.
 * Own implementation, no dependencies.
 */

export interface Klv {
  key: string;
  type: string; // single char; '\0' = nested
  structSize: number;
  repeat: number;
  data: Buffer; // exact payload (structSize*repeat), not padded
  offset: number; // offset within parent buffer
  children?: Klv[];
}

const TYPE_SIZES: Record<string, number> = {
  b: 1, B: 1, c: 1, d: 8, f: 4, F: 4, G: 16, j: 8, J: 8, l: 4, L: 4, q: 4, Q: 8, s: 2, S: 2, U: 16,
};

export function typeSize(t: string): number | undefined {
  return TYPE_SIZES[t];
}

export function parseKlv(buf: Buffer, start = 0, end = buf.length, warnings?: string[]): Klv[] {
  const out: Klv[] = [];
  let p = start;
  while (p + 8 <= end) {
    const key = buf.toString('latin1', p, p + 4);
    const type = String.fromCharCode(buf[p + 4]!);
    const structSize = buf[p + 5]!;
    const repeat = buf.readUInt16BE(p + 6);
    const len = structSize * repeat;
    const padded = (len + 3) & ~3;
    if (key === '\0\0\0\0') {
      // padding / end
      p += 8 + padded;
      continue;
    }
    if (p + 8 + len > end) {
      warnings?.push(`truncated KLV ${JSON.stringify(key)} at ${p}`);
      break;
    }
    const node: Klv = { key, type, structSize, repeat, data: buf.subarray(p + 8, p + 8 + len), offset: p };
    if (type === '\0') node.children = parseKlv(buf, p + 8, p + 8 + len, warnings);
    out.push(node);
    p += 8 + padded;
  }
  return out;
}

/** Expand a GPMF TYPE descriptor like "lllllllSS" or "f[4]L" into single chars. */
export function expandTypeString(t: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (t[i + 1] === '[') {
      const close = t.indexOf(']', i + 2);
      const n = parseInt(t.slice(i + 2, close), 10);
      for (let k = 0; k < n; k++) out.push(ch);
      i = close;
    } else out.push(ch);
  }
  return out;
}

function readScalar(buf: Buffer, off: number, t: string): number | string {
  switch (t) {
    case 'b': return buf.readInt8(off);
    case 'B': return buf.readUInt8(off);
    case 's': return buf.readInt16BE(off);
    case 'S': return buf.readUInt16BE(off);
    case 'l': return buf.readInt32BE(off);
    case 'L': return buf.readUInt32BE(off);
    case 'f': return buf.readFloatBE(off);
    case 'd': return buf.readDoubleBE(off);
    case 'j': return Number(buf.readBigInt64BE(off));
    case 'J': return Number(buf.readBigUInt64BE(off));
    case 'q': return buf.readInt32BE(off) / 65536;
    case 'Q': return Number(buf.readBigInt64BE(off)) / 4294967296;
    case 'F': return buf.toString('latin1', off, off + 4);
    case 'c': return buf.toString('latin1', off, off + 1);
    case 'U': return buf.toString('latin1', off, off + 16);
    case 'G': return buf.subarray(off, off + 16).toString('hex');
    default: throw new Error(`unsupported GPMF type ${t}`);
  }
}

export type KlvValue = { kind: 'numeric'; rows: number[][] } | { kind: 'string'; strings: string[] } | { kind: 'mixed'; rows: (number | string)[][] };

/**
 * Decode a leaf KLV. For type '?' a TYPE descriptor must be given.
 * Returns one row per repeat (sample).
 */
export function decodeKlv(k: Klv, complexType?: string): KlvValue {
  if (k.type === 'c') {
    // structSize chars per repeat
    const strings: string[] = [];
    for (let r = 0; r < k.repeat; r++) {
      strings.push(k.data.toString('latin1', r * k.structSize, (r + 1) * k.structSize).replace(/\0+$/, ''));
    }
    // GoPro often stores one string as structSize=1, repeat=n
    if (k.structSize === 1) return { kind: 'string', strings: [k.data.toString('latin1').replace(/\0+$/, '')] };
    return { kind: 'string', strings };
  }
  if (k.type === 'U') {
    const strings: string[] = [];
    for (let r = 0; r < k.repeat; r++) strings.push(k.data.toString('latin1', r * 16, r * 16 + 16));
    return { kind: 'string', strings };
  }
  let elemTypes: string[];
  if (k.type === '?') {
    if (!complexType) throw new Error(`complex KLV ${k.key} without TYPE`);
    elemTypes = expandTypeString(complexType);
  } else {
    const sz = TYPE_SIZES[k.type];
    if (!sz) throw new Error(`unknown GPMF type '${k.type}' (0x${k.type.charCodeAt(0).toString(16)}) for ${k.key}`);
    elemTypes = new Array(Math.max(1, Math.floor(k.structSize / sz))).fill(k.type);
  }
  const structBytes = elemTypes.reduce((a, t) => a + (TYPE_SIZES[t] ?? NaN), 0);
  if (!Number.isFinite(structBytes) || structBytes !== k.structSize) {
    throw new Error(`struct size mismatch for ${k.key}: TYPE ${elemTypes.join('')}=${structBytes} vs ${k.structSize}`);
  }
  const rows: (number | string)[][] = [];
  let allNum = true;
  for (let r = 0; r < k.repeat; r++) {
    const row: (number | string)[] = [];
    let off = r * k.structSize;
    for (const t of elemTypes) {
      const v = readScalar(k.data, off, t);
      if (typeof v !== 'number') allNum = false;
      row.push(v);
      off += TYPE_SIZES[t]!;
    }
    rows.push(row);
  }
  return allNum ? { kind: 'numeric', rows: rows as number[][] } : { kind: 'mixed', rows };
}

/** Parse GoPro UTC string "yymmddhhmmss.sss" to epoch ms. */
export function parseGpmfUtc(s: string): number {
  const m = /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.(\d{1,3})/.exec(s);
  if (!m) return NaN;
  const ms = parseInt(m[7]!.padEnd(3, '0'), 10);
  return Date.UTC(2000 + +m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!, ms);
}
