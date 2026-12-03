/**
 * AlpenStudio unified telemetry model (PoC 3).
 *
 * Design rules:
 *  - Time is absolute UTC in milliseconds since Unix epoch, stored as float64
 *    (sub-microsecond resolution for current epochs). NaN = time unknown.
 *  - Samples are stored columnar (typed arrays) so they can be serialized
 *    bit-exactly and memory-mapped later.
 *  - Every sample carries a quality flag (measured/interpolated/estimated/fallback)
 *    and, for merged streams, an origin index into `origins`.
 *  - Everything a parser does not understand is kept in `raw` (lossless),
 *    never silently dropped.
 */

export type SourceKind = 'gopro' | 'garmin' | 'slopes' | 'gpx' | 'kml' | 'geojson';

/** Per-sample quality flag (stored as uint8). */
export const Q = {
  MEASURED: 0,
  INTERPOLATED: 1,
  ESTIMATED: 2,
  FALLBACK: 3,
  INVALID: 4,
} as const;
export type QualityFlag = (typeof Q)[keyof typeof Q];
export const QUALITY_NAMES = ['measured', 'interpolated', 'estimated', 'fallback', 'invalid'] as const;

export type StreamKind = 'scalar' | 'vector' | 'geo' | 'quaternion';

/** Canonical metric keys used across all sources (others allowed, prefix `native.`). */
export type CanonicalKey =
  | 'position' // [lat deg, lon deg, alt m]
  | 'speed' // 2D ground speed m/s
  | 'speed3d'
  | 'altitude' // m (barometric or GNSS if no position stream)
  | 'heart_rate'
  | 'cadence'
  | 'distance'
  | 'course'
  | 'temperature'
  | 'gps.fix'
  | 'gps.dop'
  | 'gps.hacc'
  | 'gps.vacc'
  | 'accl'
  | 'gyro'
  | 'grav'
  | 'cori'
  | 'iori'
  | 'magn';

export interface ClockInfo {
  /**
   *  utc             – timestamps are UTC from the device (GNSS-disciplined or NTP)
   *  gps-derived     – device-relative timeline mapped to UTC via GNSS time (GoPro GPSU/GPS9)
   *  device-relative – no absolute reference, only relative timing (needs manual sync)
   *  local-unknown-tz – wall-clock local time without timezone (e.g. MP4 creation_time on GoPro)
   */
  kind: 'utc' | 'gps-derived' | 'device-relative' | 'local-unknown-tz';
  /** For gps-derived: UTC(ms) = deviceSeconds*1000*scale + offsetMs. */
  offsetMs?: number;
  /** Std dev / spread of the derived offset in ms (uncertainty). */
  offsetSpreadMs?: number;
  /** Linear sync model applied (t_ref = a*t_src + b, relative to originMs). */
  sync?: SyncModel;
  notes?: string[];
}

export interface SyncModel {
  a: number; // 1 + drift
  b: number; // offset ms
  originMs: number; // linearization origin (t values relative to this)
  method: 'xcorr' | 'xcorr+drift' | 'manual' | 'identity';
  residualMs?: number;
}

export interface DeviceInfo {
  manufacturer?: string;
  model?: string;
  serial?: string;
  firmware?: string;
  extra?: Record<string, unknown>;
}

export interface FileRef {
  name: string;
  /** library-relative path (portable), never absolute in the persisted library */
  relPath?: string;
  size?: number;
  sha256?: string;
  mtimeMs?: number;
}

export interface Stream {
  /** canonical metric key (e.g. `speed`) or `native.<...>` for unmapped numeric data */
  key: string;
  /** native identifier in the source (e.g. GPMF `GPS5[3]`, FIT `record.enhanced_speed`) */
  nativeKey: string;
  kind: StreamKind;
  components: string[];
  units: string[];
  /** nominal sample rate in Hz (measured, not declared), NaN if irregular */
  sampleRate: number;
  t: Float64Array; // ms UTC
  values: Float64Array; // n * components.length, row major
  quality: Uint8Array; // n
  /** For merged/fallback streams: per-sample index into `origins` */
  origin?: Uint16Array;
  origins?: string[];
  meta?: Record<string, unknown>;
}

export type EventType =
  | 'run'
  | 'lift'
  | 'lap'
  | 'session'
  | 'pause'
  | 'marker' // e.g. GoPro HiLight, GPX wpt
  | 'segment' // GPX trkseg / KML placemark / GeoJSON feature
  | 'unknown';

export interface TelemetryEvent {
  id: string;
  type: EventType;
  startMs: number;
  endMs: number;
  label?: string;
  /** all attributes of the source record (lossless, as parsed) */
  attrs: Record<string, unknown>;
  quality: QualityFlag;
}

/**
 * Raw/unknown field preserved losslessly.
 * `encoding`: b64 (raw bytes), json (parsed value), xml (serialized XML fragment), text
 */
export interface RawRecord {
  path: string; // e.g. DEVC[1]/STRM[3]/WBAL, record[12].field_107, trkpt[3]/extensions/foo
  encoding: 'b64' | 'json' | 'xml' | 'text';
  data: string;
  /** optional timestamp the record belongs to */
  tMs?: number;
  meta?: Record<string, unknown>;
}

export interface TelemetrySource {
  id: string;
  kind: SourceKind;
  device: DeviceInfo;
  file: FileRef;
  clock: ClockInfo;
  streams: Stream[];
  events: TelemetryEvent[];
  raw: RawRecord[];
  /** parser name/version and warnings */
  parser: { name: string; version: string; warnings: string[] };
  meta: Record<string, unknown>;
}

// ---------- helpers ----------

export function makeStream(
  init: Omit<Stream, 't' | 'values' | 'quality' | 'sampleRate'> & {
    t: ArrayLike<number>;
    values: ArrayLike<number>;
    quality?: ArrayLike<number>;
    sampleRate?: number;
  },
): Stream {
  const n = init.t.length;
  const c = init.components.length;
  if (init.values.length !== n * c) {
    throw new Error(`stream ${init.key}: values length ${init.values.length} != ${n}*${c}`);
  }
  const t = Float64Array.from(init.t);
  const s: Stream = {
    ...init,
    t,
    values: Float64Array.from(init.values),
    quality: init.quality ? Uint8Array.from(init.quality) : new Uint8Array(n),
    sampleRate: init.sampleRate ?? estimateRate(t),
  };
  return s;
}

/** median-interval based rate estimate */
export function estimateRate(t: Float64Array): number {
  if (t.length < 2) return NaN;
  const d: number[] = [];
  for (let i = 1; i < t.length; i++) {
    const dt = t[i]! - t[i - 1]!;
    if (Number.isFinite(dt) && dt > 0) d.push(dt);
  }
  if (!d.length) return NaN;
  d.sort((a, b) => a - b);
  const med = d[d.length >> 1]!;
  return 1000 / med;
}

export function getStream(src: TelemetrySource, key: string): Stream | undefined {
  return src.streams.find((s) => s.key === key);
}

export function component(s: Stream, idx: number): Float64Array {
  const c = s.components.length;
  const out = new Float64Array(s.t.length);
  for (let i = 0; i < out.length; i++) out[i] = s.values[i * c + idx]!;
  return out;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}
