/**
 * FIT decoder (own implementation, no Garmin SDK code). Lossless:
 *  - every field value is kept as raw integer(s) plus scaled value when known;
 *  - unknown messages/fields and developer fields are preserved with base type + bytes;
 *  - CRCs (header + file) are verified, chained FIT files supported.
 */
import { fitCrc } from './crc.ts';
import { BASE_INFO, FIT_EPOCH_MS, PROFILE, semicirclesToDeg, MANUFACTURER, SPORT, GARMIN_PRODUCT } from './profile.ts';
import { Q, makeStream, newId, type RawRecord, type Stream, type TelemetryEvent, type TelemetrySource } from '../model.ts';

export type RawVal = number | string | (number | null)[] | null;

export interface FitField {
  num: number;
  name: string;
  baseType: number;
  raw: RawVal; // null = invalid value
  value?: number | string | (number | null)[] | null; // scaled/offset
  units?: string;
  bytes?: string; // b64 for unknown fields
}

export interface FitDevField {
  devIndex: number;
  num: number;
  name: string;
  baseType: number;
  units?: string;
  value: RawVal;
  bytes: string;
}

export interface FitMessage {
  global: number;
  name: string;
  known: boolean;
  fields: FitField[];
  dev: FitDevField[];
  /** absolute ms (from timestamp field or compressed header) */
  tMs?: number;
  byteOffset: number;
}

export interface FitDecodeResult {
  messages: FitMessage[];
  header: { size: number; protocol: number; profile: number; dataSize: number; headerCrcOk?: boolean };
  crcOk: boolean;
  warnings: string[];
}

interface Def {
  global: number;
  be: boolean;
  fields: { num: number; size: number; type: number }[];
  dev: { num: number; size: number; devIndex: number }[];
}

interface DevDesc { name: string; type: number; units?: string; scale?: number; offset?: number; nativeMesg?: number; nativeField?: number }

export function decodeFit(buf: Buffer): FitDecodeResult {
  const warnings: string[] = [];
  const messages: FitMessage[] = [];
  let pos = 0;
  let firstHeader: FitDecodeResult['header'] | undefined;
  let crcOk = true;
  while (pos < buf.length) {
    // chained FIT files
    const hsize = buf[pos]!;
    if (buf.toString('latin1', pos + 8, pos + 12) !== '.FIT') throw new Error(`not a FIT file at ${pos}`);
    const protocol = buf[pos + 1]!;
    const profile = buf.readUInt16LE(pos + 2);
    const dataSize = buf.readUInt32LE(pos + 4);
    let headerCrcOk: boolean | undefined;
    if (hsize >= 14) {
      const hc = buf.readUInt16LE(pos + 12);
      headerCrcOk = hc === 0 || hc === fitCrc(buf, pos, pos + 12);
      if (!headerCrcOk) warnings.push('header CRC mismatch');
    }
    firstHeader ??= { size: hsize, protocol, profile, dataSize, headerCrcOk };
    const end = pos + hsize + dataSize;
    if (end + 2 > buf.length) {
      warnings.push('file truncated');
      crcOk = false;
    } else {
      const fileCrc = buf.readUInt16LE(end);
      if (fileCrc !== fitCrc(buf, pos, end)) {
        crcOk = false;
        warnings.push('file CRC mismatch');
      }
    }
    decodeRecords(buf, pos + hsize, Math.min(end, buf.length), messages, warnings);
    pos = end + 2;
  }
  return { messages, header: firstHeader!, crcOk, warnings };
}

function decodeRecords(buf: Buffer, start: number, end: number, out: FitMessage[], warnings: string[]): void {
  const defs: (Def | undefined)[] = new Array(16);
  const devDescs = new Map<string, DevDesc>(); // `${devIndex}:${num}`
  let lastTs = 0; // FIT seconds
  let p = start;
  while (p < end) {
    const rh = buf[p]!;
    const recStart = p;
    p++;
    if ((rh & 0x80) === 0 && (rh & 0x40)) {
      // definition
      const local = rh & 0x0f;
      const be = buf[p + 1] === 1;
      const global = be ? buf.readUInt16BE(p + 2) : buf.readUInt16LE(p + 2);
      const nf = buf[p + 4]!;
      p += 5;
      const fields = [];
      for (let i = 0; i < nf; i++, p += 3) fields.push({ num: buf[p]!, size: buf[p + 1]!, type: buf[p + 2]! });
      const dev = [];
      if (rh & 0x20) {
        const nd = buf[p++]!;
        for (let i = 0; i < nd; i++, p += 3) dev.push({ num: buf[p]!, size: buf[p + 1]!, devIndex: buf[p + 2]! });
      }
      defs[local] = { global, be, fields, dev };
      continue;
    }
    let local: number;
    let compressedTs: number | undefined;
    if (rh & 0x80) {
      local = (rh >> 5) & 0x03;
      const off = rh & 0x1f;
      let t = (lastTs & ~0x1f) + off;
      if (off < (lastTs & 0x1f)) t += 0x20;
      compressedTs = t;
      lastTs = t;
    } else local = rh & 0x0f;
    const def = defs[local];
    if (!def) {
      warnings.push(`data message for undefined local type ${local} at ${recStart}`);
      return;
    }
    const prof = PROFILE[def.global];
    const msg: FitMessage = { global: def.global, name: prof?.name ?? `mesg_${def.global}`, known: !!prof, fields: [], dev: [], byteOffset: recStart };
    for (const f of def.fields) {
      const bytes = buf.subarray(p, p + f.size);
      p += f.size;
      const raw = readRaw(bytes, f.type, def.be);
      const fd = prof?.fields[f.num];
      const field: FitField = { num: f.num, name: fd?.name ?? `field_${f.num}`, baseType: f.type, raw };
      if (fd) {
        field.units = fd.units;
        field.value = scaleVal(raw, fd.scale, fd.offset);
      } else field.bytes = Buffer.from(bytes).toString('base64');
      if (f.num === 253 && typeof raw === 'number') {
        lastTs = raw;
        msg.tMs = FIT_EPOCH_MS + raw * 1000;
      }
      msg.fields.push(field);
    }
    if (compressedTs !== undefined) msg.tMs = FIT_EPOCH_MS + compressedTs * 1000;
    for (const d of def.dev) {
      const bytes = buf.subarray(p, p + d.size);
      p += d.size;
      const desc = devDescs.get(`${d.devIndex}:${d.num}`);
      const type = desc?.type ?? 0x0d;
      const raw = BASE_INFO[type] ? readRaw(bytes, type, def.be) : null;
      msg.dev.push({ devIndex: d.devIndex, num: d.num, name: desc?.name ?? `dev_${d.devIndex}_${d.num}`, baseType: type, units: desc?.units, value: scaleVal(raw, desc?.scale, desc?.offset) ?? null, bytes: Buffer.from(bytes).toString('base64') });
    }
    if (def.global === 206) {
      const g = (n: number) => msg.fields.find((f) => f.num === n)?.raw;
      devDescs.set(`${g(0)}:${g(1)}`, { name: String(g(3) ?? `dev_${g(0)}_${g(1)}`), type: Number(g(2)), units: (g(8) as string) ?? undefined, scale: (g(6) as number) ?? undefined, offset: (g(7) as number) ?? undefined, nativeMesg: (g(14) as number) ?? undefined, nativeField: (g(15) as number) ?? undefined });
    }
    out.push(msg);
  }
}

function scaleVal(raw: RawVal, scale?: number, offset?: number): FitField['value'] {
  if (raw === null || typeof raw === 'string') return raw;
  const s = (x: number) => x / (scale ?? 1) - (offset ?? 0);
  if (Array.isArray(raw)) return raw.map((x) => (x === null ? null : s(x)));
  return s(raw);
}

function readRaw(b: Buffer, type: number, be: boolean): RawVal {
  const info = BASE_INFO[type];
  if (!info) return b.toString('base64');
  if (type === 0x07) {
    const z = b.indexOf(0);
    const s = b.toString('utf8', 0, z < 0 ? b.length : z);
    return s === '' ? null : s;
  }
  const n = Math.floor(b.length / info.size);
  const vals: (number | null)[] = [];
  for (let i = 0; i < n; i++) {
    const o = i * info.size;
    let v: number | bigint;
    switch (type) {
      case 0x00: case 0x02: case 0x0a: case 0x0d: v = b.readUInt8(o); break;
      case 0x01: v = b.readInt8(o); break;
      case 0x83: v = be ? b.readInt16BE(o) : b.readInt16LE(o); break;
      case 0x84: case 0x8b: v = be ? b.readUInt16BE(o) : b.readUInt16LE(o); break;
      case 0x85: v = be ? b.readInt32BE(o) : b.readInt32LE(o); break;
      case 0x86: case 0x8c: v = be ? b.readUInt32BE(o) : b.readUInt32LE(o); break;
      case 0x88: {
        const u = be ? b.readUInt32BE(o) : b.readUInt32LE(o);
        v = u === 0xffffffff ? NaN : be ? b.readFloatBE(o) : b.readFloatLE(o);
        break;
      }
      case 0x89: {
        const u = be ? b.readBigUInt64BE(o) : b.readBigUInt64LE(o);
        v = u === 0xffffffffffffffffn ? NaN : be ? b.readDoubleBE(o) : b.readDoubleLE(o);
        break;
      }
      case 0x8e: v = be ? b.readBigInt64BE(o) : b.readBigInt64LE(o); break;
      default: v = be ? b.readBigUInt64BE(o) : b.readBigUInt64LE(o);
    }
    const invalid = typeof v === 'number' ? Number.isNaN(v) || v === info.invalid : v === info.invalid;
    vals.push(invalid ? null : Number(v));
  }
  if (type === 0x0d && n > 1) return vals; // byte arrays
  return n === 1 ? vals[0]! : vals;
}

// ---------------------------------------------------------------------------
// FIT -> TelemetrySource
// ---------------------------------------------------------------------------

export function parseFit(buf: Buffer, fileName = 'activity.fit'): TelemetrySource {
  const res = decodeFit(buf);
  const warnings = [...res.warnings];
  const raw: RawRecord[] = [];
  const events: TelemetryEvent[] = [];
  const get = (m: FitMessage, name: string) => m.fields.find((f) => f.name === name);
  const fileId = res.messages.find((m) => m.global === 0);
  const manuf = fileId ? (get(fileId, 'manufacturer')?.raw as number) : undefined;
  const prod = fileId ? (get(fileId, 'product')?.raw as number) : undefined;

  // records -> columns
  const records = res.messages.filter((m) => m.global === 20 && m.tMs !== undefined);
  const cols = new Map<string, { t: number[]; v: number[]; units?: string; native: string }>();
  const push = (key: string, native: string, t: number, v: number, units?: string) => {
    let c = cols.get(key);
    if (!c) cols.set(key, (c = { t: [], v: [], units, native }));
    c.t.push(t);
    c.v.push(v);
  };
  const pos: { t: number[]; v: number[] } = { t: [], v: [] };
  for (const r of records) {
    const t = r.tMs!;
    const lat = get(r, 'position_lat')?.raw;
    const lon = get(r, 'position_long')?.raw;
    const alt = (get(r, 'enhanced_altitude')?.value ?? get(r, 'altitude')?.value) as number | null | undefined;
    if (typeof lat === 'number' && typeof lon === 'number') {
      pos.t.push(t);
      pos.v.push(semicirclesToDeg(lat), semicirclesToDeg(lon), alt ?? NaN);
    } else if (typeof alt === 'number') push('altitude', 'record.enhanced_altitude', t, alt, 'm');
    const spd = (get(r, 'enhanced_speed')?.value ?? get(r, 'speed')?.value) as number | null | undefined;
    if (typeof spd === 'number') push('speed', get(r, 'enhanced_speed') ? 'record.enhanced_speed' : 'record.speed', t, spd, 'm/s');
    for (const [name, key, unit] of [['heart_rate', 'heart_rate', 'bpm'], ['cadence', 'cadence', 'rpm'], ['distance', 'distance', 'm'], ['temperature', 'temperature', '°C']] as const) {
      const v = get(r, name)?.value;
      if (typeof v === 'number') push(key, `record.${name}`, t, v, unit);
    }
    for (const f of r.fields) {
      if (!PROFILE[20]!.fields[f.num]) {
        // unknown record field: numeric -> native stream, always also raw
        if (typeof f.raw === 'number') push(`native.record.field_${f.num}`, `record.field_${f.num}`, t, f.raw);
        raw.push({ path: `record@${r.byteOffset}/field_${f.num}`, encoding: 'json', data: JSON.stringify({ baseType: f.baseType, raw: f.raw, bytes: f.bytes }), tMs: t });
      }
    }
    for (const d of r.dev) {
      if (typeof d.value === 'number') push(`dev.${d.name}`, `record.dev[${d.devIndex}:${d.num}]`, t, d.value, d.units);
      else raw.push({ path: `record@${r.byteOffset}/dev[${d.devIndex}:${d.num}]`, encoding: 'json', data: JSON.stringify(d), tMs: t });
    }
  }
  const streams: Stream[] = [];
  if (pos.t.length) streams.push(makeStream({ key: 'position', nativeKey: 'record.position_lat/long+enhanced_altitude', kind: 'geo', components: ['lat', 'lon', 'alt'], units: ['deg', 'deg', 'm'], t: pos.t, values: pos.v }));
  for (const [key, c] of cols) streams.push(makeStream({ key, nativeKey: c.native, kind: 'scalar', components: [key.split('.').pop()!], units: [c.units ?? ''], t: c.t, values: c.v }));

  // laps / sessions / events -> events ; everything non-record kept raw (lossless)
  for (const m of res.messages) {
    const obj = Object.fromEntries(m.fields.map((f) => [f.name, f.value !== undefined ? f.value : f.raw]));
    if (m.global === 19 || m.global === 18) {
      const start = get(m, 'start_time')?.raw as number | null;
      const startMs = start != null ? FIT_EPOCH_MS + start * 1000 : NaN;
      const el = get(m, 'total_elapsed_time')?.value as number | null;
      events.push({ id: newId('ev'), type: m.global === 19 ? 'lap' : 'session', startMs, endMs: el != null ? startMs + el * 1000 : (m.tMs ?? NaN), label: m.name, attrs: { ...obj, dev: m.dev }, quality: Q.MEASURED });
    }
    if (m.global !== 20) raw.push({ path: `${m.name}@${m.byteOffset}`, encoding: 'json', data: JSON.stringify({ global: m.global, fields: m.fields, dev: m.dev }), tMs: m.tMs });
  }
  const unknownMsgs = res.messages.filter((m) => !m.known).length;
  return {
    id: newId('src'),
    kind: 'garmin',
    device: {
      manufacturer: manuf !== undefined ? MANUFACTURER[manuf] ?? `manufacturer_${manuf}` : undefined,
      model: prod !== undefined ? GARMIN_PRODUCT[prod] ?? `product_${prod}` : undefined,
      serial: fileId ? String(get(fileId, 'serial_number')?.raw ?? '') : undefined,
    },
    file: { name: fileName, size: buf.length },
    clock: { kind: 'utc', notes: ['FIT timestamps: UTC seconds since 1989-12-31 (1 s resolution for record messages)'] },
    streams,
    events,
    raw,
    parser: { name: 'alpenstudio-fit', version: '0.1.0', warnings },
    meta: {
      header: res.header,
      crcOk: res.crcOk,
      messageCount: res.messages.length,
      unknownMessages: unknownMsgs,
      sport: (() => {
        const s = res.messages.find((m) => m.global === 18);
        const v = s && (get(s, 'sport')?.raw as number);
        return v != null ? SPORT[v] ?? v : undefined;
      })(),
    },
  };
}
