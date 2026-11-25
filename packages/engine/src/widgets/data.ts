/**
 * WidgetData provider over a project's telemetry sources.
 * Source order = project preference ("GoPro verwenden"); a value taken from a later source is
 * flagged as fallback (quality 3) so widgets can show it. Derived metrics: gforce (from ACCL),
 * vertical_speed (altitude derivative), distance (cumulative), slope.
 */
import type { TelemetrySource, Stream, SourceKind } from '../telemetry/model.ts';
import { getStream } from '../telemetry/model.ts';
import { sampleAt, trackOf } from '../service/telemetry.ts';
import { haversine } from '../telemetry/parsers/common.ts';
import type { WidgetData, Sample } from './draw.ts';
import type { StreamName } from './model.ts';

const Q_FALLBACK = 3;

interface Derived { t: Float64Array; v: Float64Array; q: Uint8Array }

export class TelemetryDataProvider {
  private ordered: TelemetrySource[];
  private derived = new Map<string, Derived | null>();
  private trackCache: { pts: { lat: number; lon: number; t: number }[] } | null = null;

  tz: string;
  constructor(sources: TelemetrySource[], preference: SourceKind[] = ['gopro', 'garmin', 'slopes', 'gpx', 'kml', 'geojson'], tz = 'Europe/Vienna') {
    this.tz = tz;
    const rank = (k: SourceKind) => { const i = preference.indexOf(k); return i < 0 ? 99 : i; };
    this.ordered = [...sources].sort((a, b) => rank(a.kind) - rank(b.kind));
  }

  /** Time range covered by any source. */
  range(): [number, number] | null {
    let a = Infinity;
    let b = -Infinity;
    for (const s of this.ordered) for (const st of s.streams) {
      if (!st.t.length) continue;
      a = Math.min(a, st.t[0]!);
      b = Math.max(b, st.t[st.t.length - 1]!);
    }
    return Number.isFinite(a) ? [a, b] : null;
  }

  private raw(stream: StreamName, t: number): Sample | null {
    let earlierHad = false;
    for (let i = 0; i < this.ordered.length; i++) {
      const src = this.ordered[i]!;
      const s = this.streamOf(src, stream);
      if (!s) continue;
      const comp = stream === 'altitude' && s.key === 'position' ? 2 : 0;
      const v = sampleAt(s.stream, t, comp, s.maxGap);
      if (v && v.q !== 4) return { v: v.v, q: earlierHad ? Math.max(v.q, Q_FALLBACK) : v.q };
      earlierHad = true; // a preferred source has this metric but no valid value here → next one is fallback
    }
    const d = this.derivedFor(stream);
    if (d) {
      const s: Stream = { key: stream, nativeKey: stream, kind: 'scalar', components: [stream], units: [''], sampleRate: NaN, t: d.t, values: d.v, quality: d.q };
      const v = sampleAt(s, t, 0, 3000);
      if (v && v.q !== 4) return v;
    }
    return null;
  }

  private streamOf(src: TelemetrySource, stream: StreamName): { stream: Stream; key: string; maxGap: number } | null {
    const map: Partial<Record<StreamName, string[]>> = {
      speed: ['speed'], heart_rate: ['heart_rate'], temperature: ['temperature'], cadence: ['cadence'], distance: ['distance'],
      altitude: ['altitude', 'position'],
    };
    for (const k of map[stream] ?? []) {
      const s = getStream(src, k);
      if (s && s.t.length) return { stream: s, key: k, maxGap: Number.isFinite(s.sampleRate) && s.sampleRate > 0 ? Math.max(1500, 3000 / s.sampleRate) : 3000 };
    }
    return null;
  }

  private derivedFor(stream: StreamName): Derived | null {
    if (this.derived.has(stream)) return this.derived.get(stream)!;
    let d: Derived | null = null;
    if (stream === 'gforce') {
      for (const src of this.ordered) {
        const a = getStream(src, 'accl');
        if (!a || a.components.length < 3) continue;
        const n = a.t.length;
        const step = Math.max(1, Math.floor(n / 20000));
        const m = Math.ceil(n / step);
        d = { t: new Float64Array(m), v: new Float64Array(m), q: new Uint8Array(m) };
        for (let i = 0, j = 0; i < n; i += step, j++) {
          const x = a.values[i * 3]!, y = a.values[i * 3 + 1]!, z = a.values[i * 3 + 2]!;
          d.t[j] = a.t[i]!;
          d.v[j] = Math.sqrt(x * x + y * y + z * z) / 9.80665;
          d.q[j] = a.quality[i]!;
        }
        break;
      }
    } else if (stream === 'vertical_speed' || stream === 'slope' || stream === 'distance') {
      const tr = this.track();
      const pts = this.trackCache?.pts;
      if (tr && pts && pts.length > 2) {
        const n = pts.length;
        d = { t: new Float64Array(n), v: new Float64Array(n), q: new Uint8Array(n).fill(2) };
        let dist = 0;
        for (let i = 0; i < n; i++) {
          const p = pts[i]!;
          d.t[i] = p.t;
          if (stream === 'distance') {
            if (i) dist += haversine(pts[i - 1]!.lat, pts[i - 1]!.lon, p.lat, p.lon);
            d.v[i] = dist;
          } else {
            const a = pts[Math.max(0, i - 3)]!;
            const b = pts[Math.min(n - 1, i + 3)]!;
            const ea = this.raw('altitude', a.t)?.v;
            const eb = this.raw('altitude', b.t)?.v;
            const dt = (b.t - a.t) / 1000;
            const dh = ea !== undefined && eb !== undefined ? eb - ea : NaN;
            if (stream === 'vertical_speed') d.v[i] = dt > 0 ? dh / dt : NaN;
            else {
              const dd = haversine(a.lat, a.lon, b.lat, b.lon);
              d.v[i] = dd > 2 ? (-dh / dd) * 100 : NaN;
            }
          }
        }
      }
    }
    this.derived.set(stream, d);
    return d;
  }

  value(stream: StreamName, t: number, smoothingS = 0): Sample | null {
    if (stream === 'time') return { v: t, q: 0 };
    if (smoothingS <= 0) return this.raw(stream, t);
    const n = 7;
    let sum = 0;
    let cnt = 0;
    let q = 0;
    for (let i = 0; i < n; i++) {
      const s = this.raw(stream, t - (smoothingS * 1000 * i) / (n - 1) + (smoothingS * 500));
      if (!s) continue;
      sum += s.v;
      cnt++;
      q = Math.max(q, s.q);
    }
    return cnt ? { v: sum / cnt, q } : null;
  }

  series(stream: StreamName, from: number, to: number, n: number): (number | null)[] {
    const out: (number | null)[] = [];
    for (let i = 0; i < n; i++) out.push(this.raw(stream, from + ((to - from) * i) / Math.max(1, n - 1))?.v ?? null);
    return out;
  }

  track(): { pts: { lat: number; lon: number }[] } | null {
    if (!this.trackCache) {
      for (const s of this.ordered) {
        const tr = trackOf(s, 3000);
        if (tr.length > 10) { this.trackCache = { pts: tr.map((p) => ({ lat: p.lat, lon: p.lon, t: p.t })) }; break; }
      }
      if (!this.trackCache) this.trackCache = { pts: [] };
    }
    return this.trackCache.pts.length ? this.trackCache : null;
  }

  /** WidgetData for one frame. `tUtcMs` is absolute (already synced), `tSec` drives animations. */
  at(tUtcMs: number, tSec: number): WidgetData {
    const tr = this.track() as { pts: { lat: number; lon: number; t: number }[] } | null;
    return {
      tUtcMs, tSec, tz: this.tz,
      value: (s, sm) => this.value(s, tUtcMs, sm ?? 0),
      series: (s, a, b, n) => this.series(s, a, b, n),
      track: () => {
        if (!tr) return null;
        let lo = 0;
        let hi = tr.pts.length - 1;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tr.pts[m]!.t <= tUtcMs) lo = m; else hi = m; }
        return { pts: tr.pts, index: lo };
      },
    };
  }
}
