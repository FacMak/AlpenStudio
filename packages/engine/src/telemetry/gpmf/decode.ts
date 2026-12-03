/**
 * GPMF -> unified TelemetrySource.
 *
 * Timing strategy (per stream):
 *  1. Relative time of each sample (seconds since start of recording):
 *     - STMP (µs) of each payload if present and monotonic (HERO6+), samples
 *       spread evenly up to the next payload's STMP;
 *     - else MP4 sample table (stts) time of the gpmd sample, spread evenly over its duration.
 *  2. Absolute UTC: GPS9 per-sample time (HERO11+) if present, otherwise GPSU of
 *     payloads with fix>=2 (offset = GPSU - rel time of first GPS sample, median).
 *     Without GPS lock the clock is marked `local-unknown-tz` (MP4 creation_time, GoPro writes local time).
 */
import { parseKlv, decodeKlv, parseGpmfUtc, type Klv } from './klv.ts';
import { parseMp4, readTrackSamples } from '../mp4.ts';
import { Q, makeStream, newId, type RawRecord, type Stream, type TelemetrySource } from '../model.ts';
import { statSync } from 'node:fs';
import { basename } from 'node:path';

export const GPMF_PARSER_VERSION = '0.1.0';

/** Keys that describe a stream rather than carry samples. */
const DESCRIPTOR_KEYS = new Set([
  'STNM', 'SIUN', 'UNIT', 'SCAL', 'TYPE', 'ORIN', 'ORIO', 'MTRX', 'STMP', 'TSMP', 'EMPT', 'TICK', 'TOCK',
  'TIMO', 'GPSF', 'GPSU', 'GPSP', 'GPSA', 'TMPC', 'VERS', 'RMRK', 'QUAN', 'DVID', 'DVNM',
]);

export interface GpmfPayload {
  data: Buffer;
  /** seconds since start of file (from MP4 stts) */
  startS: number;
  durS: number;
}

export interface GpmfOptions {
  /** 'unknown' (default): raw only for non-numeric/complex data + descriptor changes; 'full': also every payload verbatim */
  rawMode?: 'unknown' | 'full';
  /** fallback absolute time origin if no GPS lock (ms) */
  fallbackOriginMs?: number;
  fileName?: string;
}

export interface GpmfAccounting {
  leaves: number;
  decodedLeaves: number;
  descriptorLeaves: number;
  rawLeaves: number;
  failedLeaves: number;
}

interface Acc {
  dvid: number;
  fourcc: string;
  stnm?: string;
  units: string[];
  orin?: string;
  rows: number[][];
  /** per payload: first row index, row count, STMP µs, payload start/dur, gps meta */
  chunks: { first: number; n: number; stmp?: number; startS: number; durS: number; gpsf?: number; gpsp?: number; gpsu?: number; tmpc?: number }[];
  typeStr?: string;
}

export interface GpmfResult {
  source: TelemetrySource;
  accounting: GpmfAccounting;
  timing: { method: 'STMP' | 'MP4'; stmpVsMp4FirstMs?: number; utcMethod: 'GPS9' | 'GPSU' | 'GPSU-nofix' | 'none'; utcOffsetSpreadMs?: number; lockedPayloads: number };
}

const GPS_EPOCH_2000 = Date.UTC(2000, 0, 1);

export function decodeGpmf(payloads: GpmfPayload[], opts: GpmfOptions = {}): GpmfResult {
  const warnings: string[] = [];
  const raw: RawRecord[] = [];
  const accounting: GpmfAccounting = { leaves: 0, decodedLeaves: 0, descriptorLeaves: 0, rawLeaves: 0, failedLeaves: 0 };
  const accs = new Map<string, Acc>();
  const lastDescriptor = new Map<string, string>(); // path -> b64 (change-only raw)
  const devices = new Map<number, string>();

  payloads.forEach((pl, pi) => {
    if (opts.rawMode === 'full') raw.push({ path: `gpmd[${pi}]`, encoding: 'b64', data: pl.data.toString('base64'), meta: { startS: pl.startS, durS: pl.durS } });
    const top = parseKlv(pl.data, 0, pl.data.length, warnings);
    for (const devc of top) {
      if (devc.key !== 'DEVC' || !devc.children) {
        accounting.leaves++;
        accounting.rawLeaves++;
        raw.push(klvRaw(devc, `gpmd[${pi}]/${devc.key}`, pl.startS));
        continue;
      }
      let dvid = 0;
      for (const c of devc.children) {
        if (c.key === 'DVID') dvid = c.type === 'L' ? c.data.readUInt32BE(0) : c.type === 'F' ? c.data.readUInt32BE(0) : 0;
      }
      let strmIdx = 0;
      for (const c of devc.children) {
        if (c.key === 'STRM' && c.children) {
          handleStream(c.children, dvid, pi, pl, strmIdx++);
          continue;
        }
        accounting.leaves++;
        if (c.key === 'DVNM') devices.set(dvid, c.data.toString('latin1').replace(/\0+$/, '').trim());
        if (DESCRIPTOR_KEYS.has(c.key)) {
          accounting.descriptorLeaves++;
          recordDescriptor(`DEVC[${dvid}]/${c.key}`, c, pl.startS);
        } else {
          accounting.rawLeaves++;
          raw.push(klvRaw(c, `gpmd[${pi}]/DEVC[${dvid}]/${c.key}`, pl.startS));
        }
      }
    }
  });

  function recordDescriptor(path: string, k: Klv, startS: number) {
    const b64 = k.data.toString('base64') + `|${k.type}|${k.structSize}|${k.repeat}`;
    if (lastDescriptor.get(path) !== b64) {
      lastDescriptor.set(path, b64);
      raw.push({ path, encoding: 'b64', data: k.data.toString('base64'), meta: { type: k.type, structSize: k.structSize, repeat: k.repeat, kind: 'descriptor', fromS: startS } });
    }
  }

  function handleStream(kids: Klv[], dvid: number, pi: number, pl: GpmfPayload, strmIdx: number) {
    // data key = last non-descriptor leaf (GPMF convention: data follows its sticky metadata)
    let dataKlv: Klv | undefined;
    for (const k of kids) if (!DESCRIPTOR_KEYS.has(k.key) && !k.children) dataKlv = k;
    const id = `${dvid}/${dataKlv?.key ?? `STRM${strmIdx}`}`;
    const sticky: Record<string, Klv> = {};
    for (const k of kids) if (DESCRIPTOR_KEYS.has(k.key)) sticky[k.key] = k;
    for (const k of kids) {
      accounting.leaves++;
      if (k === dataKlv) continue;
      if (DESCRIPTOR_KEYS.has(k.key)) {
        accounting.descriptorLeaves++;
        // per-payload changing values are decoded into streams/timing; keep change-only raw for the rest
        if (!['STMP', 'TSMP', 'GPSU', 'GPSF', 'GPSP', 'TMPC'].includes(k.key)) recordDescriptor(`DEVC[${dvid}]/STRM[${id}]/${k.key}`, k, pl.startS);
      } else {
        accounting.rawLeaves++;
        raw.push(klvRaw(k, `gpmd[${pi}]/DEVC[${dvid}]/STRM[${id}]/${k.key}`, pl.startS));
      }
    }
    if (!dataKlv) return;
    let acc = accs.get(id);
    if (!acc) {
      acc = { dvid, fourcc: dataKlv.key, units: [], rows: [], chunks: [] };
      accs.set(id, acc);
    }
    if (sticky.STNM) acc.stnm = str(sticky.STNM);
    if (sticky.ORIN) acc.orin = str(sticky.ORIN);
    if (sticky.TYPE) acc.typeStr = str(sticky.TYPE);
    const unitK = sticky.SIUN ?? sticky.UNIT;
    if (unitK) acc.units = splitUnits(unitK);
    const chunk: Acc['chunks'][number] = { first: acc.rows.length, n: 0, startS: pl.startS, durS: pl.durS };
    if (sticky.STMP) chunk.stmp = Number(sticky.STMP.data.readBigUInt64BE(0));
    if (sticky.GPSF) chunk.gpsf = sticky.GPSF.data.readUInt32BE(0);
    if (sticky.GPSP) chunk.gpsp = sticky.GPSP.data.readUInt16BE(0);
    if (sticky.GPSU) chunk.gpsu = parseGpmfUtc(sticky.GPSU.data.toString('latin1', 0, 16));
    if (sticky.TMPC) chunk.tmpc = sticky.TMPC.data.readFloatBE(0);
    try {
      const v = decodeKlv(dataKlv, acc.typeStr);
      if (v.kind === 'numeric') {
        const sv = sticky.SCAL ? decodeKlv(sticky.SCAL) : undefined;
        const scal = sv && sv.kind === 'numeric' ? sv.rows : undefined;
        const sc = scal ? scal.map((r) => r[0]!) : undefined;
        for (const row of v.rows) {
          acc.rows.push(sc ? row.map((x, i) => x / (sc.length === 1 ? sc[0]! : sc[i] ?? 1)) : row);
        }
        chunk.n = v.rows.length;
        accounting.decodedLeaves++;
        if (dataKlv.type === '?') {
          // complex structures: also keep verbatim bytes (structure info) for lossless re-interpretation
          raw.push(klvRaw(dataKlv, `gpmd[${pi}]/DEVC[${dvid}]/STRM[${id}]/${dataKlv.key}`, pl.startS, { typeStr: acc.typeStr, alsoDecoded: true }));
        }
      } else {
        accounting.rawLeaves++;
        raw.push(klvRaw(dataKlv, `gpmd[${pi}]/DEVC[${dvid}]/STRM[${id}]/${dataKlv.key}`, pl.startS, { typeStr: acc.typeStr }));
      }
    } catch (e) {
      accounting.failedLeaves++;
      warnings.push(`decode ${id} payload ${pi}: ${(e as Error).message}`);
      raw.push(klvRaw(dataKlv, `gpmd[${pi}]/DEVC[${dvid}]/STRM[${id}]/${dataKlv.key}`, pl.startS, { typeStr: acc.typeStr, error: (e as Error).message }));
    }
    acc.chunks.push(chunk);
  }

  // ---------- timing ----------
  const allChunksHaveStmp = [...accs.values()].every((a) => a.chunks.every((c) => c.stmp !== undefined));
  const timingMethod: 'STMP' | 'MP4' = allChunksHaveStmp && accs.size > 0 ? 'STMP' : 'MP4';
  function relTimes(a: Acc): Float64Array {
    const out = new Float64Array(a.rows.length);
    a.chunks.forEach((c, i) => {
      if (!c.n) return;
      let start: number, dur: number;
      if (timingMethod === 'STMP') {
        start = c.stmp! / 1e6;
        const next = a.chunks.slice(i + 1).find((x) => x.n > 0);
        dur = next ? next.stmp! / 1e6 - start : c.durS * (c.n / Math.max(1, avgN(a)));
        if (!next && a.chunks.length > 1) {
          // last payload: use average per-sample period of previous payloads
          const prev = a.chunks.filter((x) => x.n > 0);
          const span = (c.stmp! - prev[0]!.stmp!) / 1e6;
          const cnt = c.first - prev[0]!.first;
          if (cnt > 0) dur = (span / cnt) * c.n;
        }
      } else {
        start = c.startS;
        dur = c.durS;
      }
      for (let k = 0; k < c.n; k++) out[c.first + k] = (start + (k * dur) / c.n) * 1000;
    });
    return out;
  }

  // ---------- UTC mapping ----------
  let utcMethod: 'GPS9' | 'GPSU' | 'GPSU-nofix' | 'none' = 'none';
  const offsets: number[] = [];
  let lockedPayloads = 0;
  const gps9 = [...accs.values()].find((a) => a.fourcc === 'GPS9');
  const gps5 = [...accs.values()].find((a) => a.fourcc === 'GPS5');
  if (gps9 && gps9.rows.length) {
    utcMethod = 'GPS9';
    const rel = relTimes(gps9);
    gps9.rows.forEach((r, i) => {
      if ((r[8] ?? 0) >= 2) offsets.push(GPS_EPOCH_2000 + r[5]! * 86400000 + r[6]! * 1000 - rel[i]!);
    });
    lockedPayloads = new Set(gps9.chunks.filter((c) => c.n > 0).map((c) => c.startS)).size;
  } else if (gps5) {
    const rel = relTimes(gps5);
    for (const c of gps5.chunks) {
      if (c.n > 0 && c.gpsu !== undefined && Number.isFinite(c.gpsu) && (c.gpsf ?? 0) >= 2) {
        offsets.push(c.gpsu - rel[c.first]!);
        lockedPayloads++;
      }
    }
    if (offsets.length) utcMethod = 'GPSU';
    else {
      // No 2D/3D fix reported (GPSF=0) – GPSU may still carry GNSS time (receiver tracks
      // satellites / time without position solution) or a stale time. Use it but flag it.
      for (const c of gps5.chunks) {
        if (c.n > 0 && c.gpsu !== undefined && Number.isFinite(c.gpsu)) offsets.push(c.gpsu - rel[c.first]!);
      }
      if (offsets.length) {
        utcMethod = 'GPSU-nofix';
        warnings.push(`GPSU used without GPS fix (GPSF<2 in all ${offsets.length} payloads) – UTC mapping lower confidence`);
      }
    }
  }
  let offsetMs: number;
  let spread: number | undefined;
  if (offsets.length) {
    offsets.sort((a, b) => a - b);
    offsetMs = offsets[offsets.length >> 1]!;
    const dev = offsets.map((o) => Math.abs(o - offsetMs)).sort((a, b) => a - b);
    spread = dev[dev.length >> 1]! * 1.4826;
  } else {
    offsetMs = opts.fallbackOriginMs ?? 0;
    warnings.push('no GPS lock: absolute time from MP4 creation_time (local wall clock, timezone unknown)');
  }

  // ---------- build streams ----------
  const streams: Stream[] = [];
  for (const a of accs.values()) {
    if (!a.rows.length) continue;
    const rel = relTimes(a);
    const t = rel.map((x) => x + offsetMs);
    const nComp = a.rows[0]!.length;
    const flat = new Float64Array(a.rows.length * nComp);
    a.rows.forEach((r, i) => { for (let k = 0; k < nComp; k++) flat[i * nComp + k] = r[k] ?? NaN; });
    const meta = { dvid: a.dvid, stnm: a.stnm, orin: a.orin, typeStr: a.typeStr, timing: timingMethod };
    const units = a.units;
    const comps = (names: string[]) => names;
    const pick = (cols: number[]) => {
      const out = new Float64Array(a.rows.length * cols.length);
      a.rows.forEach((r, i) => cols.forEach((c, k) => (out[i * cols.length + k] = r[c] ?? NaN)));
      return out;
    };
    if (a.fourcc === 'GPS5' || a.fourcc === 'GPS9') {
      // quality per sample: invalid when payload has no 2D/3D fix
      const qual = new Uint8Array(a.rows.length);
      let tt = t;
      if (a.fourcc === 'GPS9') {
        tt = Float64Array.from(a.rows, (r) => GPS_EPOCH_2000 + r[5]! * 86400000 + r[6]! * 1000);
        a.rows.forEach((r, i) => (qual[i] = (r[8] ?? 0) >= 2 ? Q.MEASURED : Q.INVALID));
      } else {
        for (const c of a.chunks) for (let k = 0; k < c.n; k++) qual[c.first + k] = (c.gpsf ?? 0) >= 2 ? Q.MEASURED : Q.INVALID;
      }
      const base = { nativeKey: a.fourcc, meta };
      streams.push(makeStream({ ...base, key: 'position', kind: 'geo', components: ['lat', 'lon', 'alt'], units: ['deg', 'deg', 'm'], t: tt, values: pick([0, 1, 2]), quality: qual }));
      streams.push(makeStream({ ...base, nativeKey: `${a.fourcc}[3]`, key: 'speed', kind: 'scalar', components: ['speed2d'], units: ['m/s'], t: tt, values: pick([3]), quality: qual }));
      streams.push(makeStream({ ...base, nativeKey: `${a.fourcc}[4]`, key: 'speed3d', kind: 'scalar', components: ['speed3d'], units: ['m/s'], t: tt, values: pick([4]), quality: qual }));
      if (a.fourcc === 'GPS9') {
        streams.push(makeStream({ ...base, nativeKey: 'GPS9[7]', key: 'gps.dop', kind: 'scalar', components: ['dop'], units: [''], t: tt, values: pick([7]), quality: qual }));
        streams.push(makeStream({ ...base, nativeKey: 'GPS9[8]', key: 'gps.fix', kind: 'scalar', components: ['fix'], units: [''], t: tt, values: pick([8]) }));
        streams.push(makeStream({ ...base, nativeKey: 'GPS9[5,6]', key: 'native.GPS9.time', kind: 'vector', components: ['days', 'secs'], units: ['d', 's'], t: tt, values: pick([5, 6]) }));
      } else {
        const ct = a.chunks.filter((c) => c.n > 0);
        const ft = ct.map((c) => t[c.first]!);
        streams.push(makeStream({ ...base, nativeKey: 'GPSF', key: 'gps.fix', kind: 'scalar', components: ['fix'], units: [''], t: ft, values: ct.map((c) => c.gpsf ?? NaN), sampleRate: NaN }));
        streams.push(makeStream({ ...base, nativeKey: 'GPSP', key: 'gps.dop', kind: 'scalar', components: ['dop'], units: [''], t: ft, values: ct.map((c) => (c.gpsp ?? NaN) / 100), sampleRate: NaN }));
        streams.push(makeStream({ ...base, nativeKey: 'GPSU', key: 'native.GPSU', kind: 'scalar', components: ['utc_ms'], units: ['ms'], t: ft, values: ct.map((c) => c.gpsu ?? NaN), sampleRate: NaN }));
      }
      continue;
    }
    const canon: Record<string, [string, Stream['kind']]> = {
      ACCL: ['accl', 'vector'], GYRO: ['gyro', 'vector'], GRAV: ['grav', 'vector'], MAGN: ['magn', 'vector'],
      CORI: ['cori', 'quaternion'], IORI: ['iori', 'quaternion'],
    };
    const c = canon[a.fourcc];
    let components: string[];
    if (c?.[1] === 'quaternion') components = ['w', 'x', 'y', 'z'];
    else if (a.orin && a.orin.length === nComp) components = a.orin.split('');
    else components = Array.from({ length: nComp }, (_, i) => `${i}`);
    const u = units.length === nComp ? units : Array.from({ length: nComp }, (_, i) => units[i] ?? units[0] ?? '');
    streams.push(makeStream({ key: c ? c[0] : `native.${a.fourcc}`, nativeKey: a.fourcc, kind: c ? c[1] : nComp > 1 ? 'vector' : 'scalar', components: comps(components), units: u, t, values: flat, meta }));
    const tm = a.chunks.filter((x) => x.n > 0 && x.tmpc !== undefined);
    if (tm.length) {
      streams.push(makeStream({ key: a.fourcc === 'ACCL' ? 'temperature' : `native.${a.fourcc}.TMPC`, nativeKey: `${a.fourcc}/TMPC`, kind: 'scalar', components: ['temp'], units: ['°C'], t: tm.map((x) => t[x.first]!), values: tm.map((x) => x.tmpc!), sampleRate: NaN, meta: { note: 'sensor temperature, not ambient' } }));
    }
  }

  const model = [...devices.values()][0];
  const source: TelemetrySource = {
    id: newId('src'),
    kind: 'gopro',
    device: { manufacturer: 'GoPro', model },
    file: { name: opts.fileName ?? 'gpmf' },
    clock: {
      kind: utcMethod === 'none' ? 'local-unknown-tz' : 'gps-derived',
      offsetMs,
      offsetSpreadMs: spread,
      notes: [`relative timing: ${timingMethod}`, `utc: ${utcMethod}`, `locked payloads: ${lockedPayloads}`],
    },
    streams,
    events: [],
    raw,
    parser: { name: 'alpenstudio-gpmf', version: GPMF_PARSER_VERSION, warnings },
    meta: { devices: Object.fromEntries(devices), payloadCount: payloads.length },
  };
  let stmpVsMp4FirstMs: number | undefined;
  const firstWithStmp = [...accs.values()].find((a) => a.chunks[0]?.stmp !== undefined);
  if (firstWithStmp) stmpVsMp4FirstMs = firstWithStmp.chunks[0]!.stmp! / 1000 - firstWithStmp.chunks[0]!.startS * 1000;
  return { source, accounting, timing: { method: timingMethod, stmpVsMp4FirstMs, utcMethod, utcOffsetSpreadMs: spread, lockedPayloads } };
}

function avgN(a: Acc): number {
  const c = a.chunks.filter((x) => x.n > 0);
  return c.reduce((s, x) => s + x.n, 0) / Math.max(1, c.length);
}

function str(k: Klv): string {
  return k.data.toString('latin1').replace(/\0+$/, '');
}

function splitUnits(k: Klv): string[] {
  const out: string[] = [];
  for (let r = 0; r < k.repeat; r++) out.push(k.data.toString('latin1', r * k.structSize, (r + 1) * k.structSize).replace(/\0+/g, ''));
  return out;
}

function klvRaw(k: Klv, path: string, startS: number, extra: Record<string, unknown> = {}): RawRecord {
  // nested KLVs keep their full bytes (header-less payload); structure re-parsable
  return { path, encoding: 'b64', data: k.data.toString('base64'), meta: { type: k.type, structSize: k.structSize, repeat: k.repeat, startS, ...extra } };
}

/** Parse GPMF from an MP4 file via its sample table (exact per-sample timing). Read-only. */
export function parseGoProMp4(path: string, opts: GpmfOptions = {}): GpmfResult & { mp4ParseMs: number; readMs: number; decodeMs: number } {
  let t0 = performance.now();
  const info = parseMp4(path);
  const mp4ParseMs = performance.now() - t0;
  const track = info.tracks.find((t) => t.format === 'gpmd');
  if (!track) throw new Error('no gpmd track');
  t0 = performance.now();
  const bufs = readTrackSamples(path, track);
  const readMs = performance.now() - t0;
  const payloads: GpmfPayload[] = track.samples.map((s, i) => ({ data: bufs[i]!, startS: s.dts / track.timescale, durS: s.duration / track.timescale }));
  t0 = performance.now();
  const res = decodeGpmf(payloads, { fallbackOriginMs: info.creationTime?.getTime(), fileName: basename(path), ...opts });
  const decodeMs = performance.now() - t0;
  const st = statSync(path);
  res.source.file = { name: basename(path), size: st.size, mtimeMs: st.mtimeMs };
  // device info from udta (FIRM, GPMF/MINF, CASN) – keep all udta boxes raw
  for (const u of info.udta) {
    if (u.type === 'free') continue;
    res.source.raw.push({ path: `moov/udta/${u.type}`, encoding: 'b64', data: u.data.toString('base64') });
    if (u.type === 'FIRM') res.source.device.firmware = u.data.toString('latin1').replace(/\0+$/, '');
    if (u.type === 'GPMF') {
      const walk = (ks: Klv[]) => {
        for (const k of ks) {
          if (k.children) walk(k.children);
          else if (k.key === 'MINF') res.source.device.model = str(k) || res.source.device.model;
          else if (k.key === 'CASN') res.source.device.serial = str(k);
          else if (k.key === 'FMWR' && !res.source.device.firmware) res.source.device.firmware = str(k);
        }
      };
      walk(parseKlv(u.data));
    }
  }
  res.source.meta.mp4 = {
    creationTimeRaw: info.creationTime?.toISOString(),
    creationTimeNote: 'GoPro writes local wall-clock time without TZ into mvhd.creation_time',
    gpmdSamples: track.samples.length,
    gpmdTimescale: track.timescale,
    tracks: info.tracks.map((t) => ({ id: t.trackId, handler: t.handler, format: t.format, samples: t.samples.length, timescale: t.timescale })),
  };
  return { ...res, mp4ParseMs, readMs, decodeMs };
}
