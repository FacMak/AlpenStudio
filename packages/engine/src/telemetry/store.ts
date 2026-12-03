/**
 * Lossless persistence of a TelemetrySource.
 *
 * Binary container `.tlmy` (little endian):
 *   magic "TLMYTEL1" | u32 manifestLen | manifest JSON (utf8) | pad to 8 | sections...
 * Sections are typed-array bytes (t f64, values f64, quality u8, origin u16) and
 * the raw-record NDJSON. Each section can be stored plain, zstd, or
 * byte-shuffled + zstd (bit-exact; shuffling groups the 8 bytes of each float64
 * which makes timestamps/slow signals compress far better).
 *
 * Also: JSON/NDJSON reference serializers for comparison.
 */
import { zstdCompressSync, zstdDecompressSync, gzipSync } from 'node:zlib';
import type { RawRecord, Stream, TelemetrySource } from './model.ts';

export type Codec = 'none' | 'zstd' | 'shuffle+zstd';
const MAGIC = 'TLMYTEL1';

interface SectionRef { off: number; len: number; codec: Codec; elem: number; rawLen: number }

/** JSON with non-finite numbers preserved via sentinel strings. */
const NF = '\u0000num:';
export function jsonStringify(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? NF + String(x) : x));
}
export function jsonParse<T>(s: string): T {
  return JSON.parse(s, (_k, x) => (typeof x === 'string' && x.startsWith(NF) ? Number(x.slice(NF.length)) : x)) as T;
}

function shuffle(b: Uint8Array, elem: number): Uint8Array {
  if (elem <= 1) return b;
  const n = b.length / elem;
  const out = new Uint8Array(b.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < elem; k++) out[k * n + i] = b[i * elem + k]!;
  return out;
}
function unshuffle(b: Uint8Array, elem: number): Uint8Array {
  if (elem <= 1) return b;
  const n = b.length / elem;
  const out = new Uint8Array(b.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < elem; k++) out[i * elem + k] = b[k * n + i]!;
  return out;
}

function encodeSection(bytes: Uint8Array, elem: number, codec: Codec): Uint8Array {
  if (codec === 'none') return bytes;
  const src = codec === 'shuffle+zstd' ? shuffle(bytes, elem) : bytes;
  return zstdCompressSync(src);
}
function decodeSection(bytes: Uint8Array, ref: SectionRef): Uint8Array {
  if (ref.codec === 'none') return bytes;
  const d = new Uint8Array(zstdDecompressSync(bytes));
  return ref.codec === 'shuffle+zstd' ? unshuffle(d, ref.elem) : d;
}

function le(a: Float64Array | Uint8Array | Uint16Array): Uint8Array {
  // platform is little endian (x64/arm64); assert once
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

export function writeTlmy(src: TelemetrySource, codec: Codec = 'shuffle+zstd'): Buffer {
  if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error('big-endian host not supported');
  const sections: Uint8Array[] = [];
  let off = 0;
  const add = (bytes: Uint8Array, elem: number, c: Codec): SectionRef => {
    const enc = encodeSection(bytes, elem, c);
    const ref = { off, len: enc.length, codec: c, elem, rawLen: bytes.length };
    sections.push(enc);
    const pad = (8 - (enc.length % 8)) % 8;
    if (pad) sections.push(new Uint8Array(pad));
    off += enc.length + pad;
    return ref;
  };
  const streams = src.streams.map((s) => {
    const { t, values, quality, origin, ...rest } = s;
    return {
      ...rest,
      n: t.length,
      sec: {
        t: add(le(t), 8, codec),
        values: add(le(values), 8, codec),
        quality: add(le(quality), 1, codec === 'none' ? 'none' : 'zstd'),
        origin: origin ? add(le(origin), 2, codec) : undefined,
      },
    };
  });
  const rawNd = Buffer.from(src.raw.map((r) => jsonStringify(r)).join('\n'), 'utf8');
  const rawRef = add(rawNd, 1, codec === 'none' ? 'none' : 'zstd');
  const { streams: _s, raw: _r, ...head } = src;
  const manifest = Buffer.from(jsonStringify({ format: 'alpenstudio-telemetry', version: 1, source: head, streams, raw: rawRef }), 'utf8');
  const hdr = Buffer.alloc(12);
  hdr.write(MAGIC, 0, 'latin1');
  hdr.writeUInt32LE(manifest.length, 8);
  const pre = 12 + manifest.length;
  const prePad = Buffer.alloc((8 - (pre % 8)) % 8);
  return Buffer.concat([hdr, manifest, prePad, ...sections]);
}

export function readTlmy(buf: Buffer): TelemetrySource {
  if (buf.toString('latin1', 0, 8) !== MAGIC) throw new Error('not a .tlmy file');
  const mlen = buf.readUInt32LE(8);
  const man = jsonParse<any>(buf.toString('utf8', 12, 12 + mlen)); // eslint-disable-line @typescript-eslint/no-explicit-any
  const base = 12 + mlen + ((8 - ((12 + mlen) % 8)) % 8);
  const sec = (r: SectionRef) => decodeSection(buf.subarray(base + r.off, base + r.off + r.len), r);
  const copyF64 = (b: Uint8Array) => new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const streams: Stream[] = man.streams.map((s: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const { sec: S, n: _n, ...rest } = s;
    const q = sec(S.quality);
    const st: Stream = { ...rest, t: copyF64(sec(S.t)), values: copyF64(sec(S.values)), quality: new Uint8Array(q) };
    if (S.origin) {
      const ob = sec(S.origin);
      st.origin = new Uint16Array(ob.buffer.slice(ob.byteOffset, ob.byteOffset + ob.byteLength));
    }
    return st;
  });
  const rawText = Buffer.from(sec(man.raw)).toString('utf8');
  const raw: RawRecord[] = rawText ? rawText.split('\n').map((l) => jsonParse<RawRecord>(l)) : [];
  return { ...man.source, streams, raw };
}

/** Reference: plain JSON (arrays of numbers). */
export function writeJson(src: TelemetrySource): string {
  return jsonStringify({ ...src, streams: src.streams.map((s) => ({ ...s, t: Array.from(s.t), values: Array.from(s.values), quality: Array.from(s.quality), origin: s.origin ? Array.from(s.origin) : undefined })) });
}
export function readJson(text: string): TelemetrySource {
  const o = jsonParse<any>(text); // eslint-disable-line @typescript-eslint/no-explicit-any
  o.streams = o.streams.map((s: any) => ({ ...s, t: Float64Array.from(s.t), values: Float64Array.from(s.values), quality: Uint8Array.from(s.quality), origin: s.origin ? Uint16Array.from(s.origin) : undefined })); // eslint-disable-line @typescript-eslint/no-explicit-any
  return o;
}

/** Reference: NDJSON, one line per sample per stream. */
export function writeNdjson(src: TelemetrySource): string {
  const lines: string[] = [];
  for (const s of src.streams) {
    const c = s.components.length;
    for (let i = 0; i < s.t.length; i++) lines.push(jsonStringify({ k: s.key, t: s.t[i], v: Array.from(s.values.subarray(i * c, i * c + c)), q: s.quality[i] }));
  }
  for (const r of src.raw) lines.push(jsonStringify({ raw: r }));
  return lines.join('\n');
}

export function gzipSize(b: Buffer | string): number {
  return gzipSync(typeof b === 'string' ? Buffer.from(b) : b).length;
}

/** Bit-exact comparison of two sources (values + quality + raw + events). */
export function compareSources(a: TelemetrySource, b: TelemetrySource): { equal: boolean; diffs: string[] } {
  const diffs: string[] = [];
  const bytes = (x: Float64Array | Uint8Array | Uint16Array) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  if (a.streams.length !== b.streams.length) diffs.push(`stream count ${a.streams.length} vs ${b.streams.length}`);
  a.streams.forEach((s, i) => {
    const o = b.streams[i];
    if (!o) return;
    if (s.key !== o.key || s.nativeKey !== o.nativeKey) diffs.push(`stream ${i} key`);
    if (!bytes(s.t).equals(bytes(o.t))) diffs.push(`stream ${s.key} t not bit-equal`);
    if (!bytes(s.values).equals(bytes(o.values))) diffs.push(`stream ${s.key} values not bit-equal`);
    if (!bytes(s.quality).equals(bytes(o.quality))) diffs.push(`stream ${s.key} quality`);
    if (!!s.origin !== !!o.origin || (s.origin && !bytes(s.origin).equals(bytes(o.origin!)))) diffs.push(`stream ${s.key} origin`);
    if (jsonStringify(s.meta) !== jsonStringify(o.meta) || jsonStringify(s.units) !== jsonStringify(o.units)) diffs.push(`stream ${s.key} meta/units`);
  });
  if (jsonStringify(a.raw) !== jsonStringify(b.raw)) diffs.push('raw records differ');
  if (jsonStringify(a.events) !== jsonStringify(b.events)) diffs.push('events differ');
  if (jsonStringify(a.device) !== jsonStringify(b.device) || jsonStringify(a.clock) !== jsonStringify(b.clock)) diffs.push('device/clock differ');
  return { equal: diffs.length === 0, diffs };
}
