/**
 * Lightweight GoPro identification from an MP4 (read-only): camera model (udta GPMF MINF or FIRM
 * prefix), hashed serial (CASN – raw serial never leaves this function), firmware, first GPSU UTC
 * of the gpmd track. Uses the engine's read-only MP4 box parser; reads only moov + the first few
 * gpmd samples, so it is fast even for multi-GB 4K120 files.
 */
import { createHash } from 'node:crypto';
import { parseMp4, FileReader, type Mp4Info } from '../../../packages/engine/src/telemetry/mp4.ts';
import { parseKlv, parseGpmfUtc, type Klv } from '../../../packages/engine/src/telemetry/gpmf/klv.ts';

export interface GoProMeta {
  model?: string;
  firmware?: string;
  /** sha256(serial) first 16 hex chars – stable device identity without storing the serial */
  serialHash?: string;
  /** UTC of the first GPS-locked GPSU (minus that payload's offset in the file) */
  utcStartMs?: number;
  utcMethod: 'GPSU' | 'GPSU-nofix' | 'none';
  gpsFix?: number;
  /** mvhd creation_time – GoPro writes LOCAL wall clock without TZ */
  creationTimeLocalNaive?: string;
  hasGpmd: boolean;
  /** per-track first-sample offsets – useful for chapter continuity checks */
  durationS: number;
}

const FIRM_MODEL: [RegExp, string][] = [
  [/^H24\./, 'HERO13 Black'], [/^H23\./, 'HERO12 Black'], [/^H22\./, 'HERO11 Black'],
  [/^H21\./, 'HERO10 Black'], [/^HD9\./, 'HERO9 Black'], [/^HD8\./, 'HERO8 Black'],
];

const str = (k: Klv) => k.data.subarray(0, k.structSize * k.repeat).toString('latin1').replace(/\0+$/, '').trim();

export function hashSerial(serial: string): string {
  return createHash('sha256').update('telemyra-device:' + serial).digest('hex').slice(0, 16);
}

export function readGoProMeta(file: string, maxGpmdSamples = 600): GoProMeta {
  const info: Mp4Info = parseMp4(file);
  const out: GoProMeta = {
    utcMethod: 'none',
    hasGpmd: false,
    durationS: info.movieTimescale ? info.movieDuration / info.movieTimescale : 0,
    creationTimeLocalNaive: info.creationTime?.toISOString().replace('Z', '').replace('.000', ''),
  };
  for (const u of info.udta) {
    if (u.type === 'FIRM') out.firmware = u.data.toString('latin1').replace(/\0+$/, '');
    if (u.type === 'GPMF') {
      const walk = (ks: Klv[]) => {
        for (const k of ks) {
          if (k.children) walk(k.children);
          else if (k.key === 'MINF') out.model = str(k) || out.model;
          else if (k.key === 'CASN') out.serialHash = hashSerial(str(k));
          else if (k.key === 'FMWR' && !out.firmware) out.firmware = str(k);
        }
      };
      try {
        walk(parseKlv(u.data));
      } catch { /* malformed udta – keep going */ }
    }
  }
  if (!out.model && out.firmware) out.model = FIRM_MODEL.find(([re]) => re.test(out.firmware!))?.[1];
  if (out.model && !/^HERO|^MAX/i.test(out.model)) out.model = out.model.replace(/^GoPro\s*/i, '');

  const track = info.tracks.find((t) => t.format === 'gpmd');
  if (!track) return out;
  out.hasGpmd = true;
  const r = new FileReader(file);
  try {
    let firstNoFix: number | undefined;
    for (const s of track.samples.slice(0, maxGpmdSamples)) {
      const buf = r.read(s.offset, s.size);
      let gpsu: string | undefined;
      let gpsf: number | undefined;
      const walk = (ks: Klv[]) => {
        for (const k of ks) {
          if (k.children) walk(k.children);
          else if (k.key === 'GPSU') gpsu = str(k);
          else if (k.key === 'GPSF' && k.data.length >= 4) gpsf = k.data.readUInt32BE(0);
          else if (k.key === 'DVNM' && !out.model) out.model = str(k);
        }
      };
      try {
        walk(parseKlv(buf));
      } catch {
        continue;
      }
      if (!gpsu) continue;
      const utc = parseGpmfUtc(gpsu) - (s.dts / track.timescale) * 1000;
      if (!Number.isFinite(utc)) continue;
      if (gpsf !== undefined && gpsf >= 2) {
        out.utcStartMs = Math.round(utc);
        out.utcMethod = 'GPSU';
        out.gpsFix = gpsf;
        return out;
      }
      firstNoFix ??= Math.round(utc);
    }
    if (firstNoFix !== undefined) {
      out.utcStartMs = firstNoFix;
      out.utcMethod = 'GPSU-nofix';
    }
  } finally {
    r.close();
  }
  return out;
}
