/**
 * GPX 1.0/1.1 parser incl. Garmin TrackPointExtension v1/v2 (hr, cad, atemp, wtemp,
 * speed, course). Unknown elements/extensions are preserved as raw XML per point.
 */
import { parseXml, local, child, childrenNamed, serializeXml, type XElement } from '../util/xml.ts';
import { Q, newId, type RawRecord, type TelemetryEvent, type TelemetrySource } from '../model.ts';
import { num, parseTime, rowsToStreams, type PointRow, type ScalarDef } from './common.ts';

const FIX: Record<string, number> = { none: 0, '2d': 2, '3d': 3, dgps: 4, pps: 5 };

/** local element name -> canonical stream def */
const KNOWN: Record<string, ScalarDef> = {
  hr: { key: 'heart_rate', nativeKey: 'gpxtpx:hr', unit: 'bpm' },
  cad: { key: 'cadence', nativeKey: 'gpxtpx:cad', unit: 'rpm' },
  atemp: { key: 'temperature', nativeKey: 'gpxtpx:atemp', unit: '°C' },
  wtemp: { key: 'native.wtemp', nativeKey: 'gpxtpx:wtemp', unit: '°C' },
  depth: { key: 'native.depth', nativeKey: 'gpxtpx:depth', unit: 'm' },
  speed: { key: 'speed', nativeKey: 'speed', unit: 'm/s' },
  course: { key: 'course', nativeKey: 'course', unit: 'deg' },
  bearing: { key: 'course', nativeKey: 'gpxtpx:bearing', unit: 'deg' },
  hdop: { key: 'gps.dop', nativeKey: 'hdop', unit: '' },
  vdop: { key: 'native.vdop', nativeKey: 'vdop', unit: '' },
  pdop: { key: 'native.pdop', nativeKey: 'pdop', unit: '' },
  sat: { key: 'native.sat', nativeKey: 'sat', unit: '' },
  fix: { key: 'gps.fix', nativeKey: 'fix', unit: '' },
  magvar: { key: 'native.magvar', nativeKey: 'magvar', unit: 'deg' },
  geoidheight: { key: 'native.geoidheight', nativeKey: 'geoidheight', unit: 'm' },
};
const HANDLED = new Set(['ele', 'time', 'extensions', ...Object.keys(KNOWN)]);

export function parseGpx(xml: string, fileName = 'track.gpx'): TelemetrySource {
  const doc = parseXml(xml);
  const gpx = doc.children.find((c) => local(c.name) === 'gpx');
  if (!gpx) throw new Error('no <gpx> root');
  const warnings: string[] = [];
  const raw: RawRecord[] = [];
  const events: TelemetryEvent[] = [];
  const rows: PointRow[] = [];
  const defs = new Map<string, ScalarDef>();
  raw.push({ path: 'gpx/@attrs', encoding: 'json', data: JSON.stringify(gpx.attrs) });

  const handlePoint = (pt: XElement, path: string) => {
    const r: PointRow = { t: parseTime(child(pt, 'time')?.text), lat: num(pt.attrs.lat), lon: num(pt.attrs.lon), alt: num(child(pt, 'ele')?.text), q: Q.MEASURED, vals: {} };
    const extraAttrs = Object.keys(pt.attrs).filter((a) => a !== 'lat' && a !== 'lon');
    if (extraAttrs.length) raw.push({ path: `${path}/@attrs`, encoding: 'json', data: JSON.stringify(Object.fromEntries(extraAttrs.map((a) => [a, pt.attrs[a]]))), tMs: r.t });
    const take = (e: XElement, p: string) => {
      const ln = local(e.name);
      const def = KNOWN[ln];
      if (def && !e.children.length) {
        const v = ln === 'fix' ? FIX[e.text.toLowerCase()] ?? NaN : num(e.text);
        defs.set(def.key + '|' + def.nativeKey, def);
        r.vals[def.key + '|' + def.nativeKey] = v;
        return true;
      }
      raw.push({ path: `${p}/${e.name}`, encoding: 'xml', data: serializeXml(e), tMs: r.t });
      return false;
    };
    for (const c of pt.children) {
      const ln = local(c.name);
      if (ln === 'extensions') {
        for (const ext of c.children) {
          if (local(ext.name) === 'TrackPointExtension') {
            for (const f of ext.children) take(f, `${path}/extensions/${ext.name}`);
            const extra = Object.keys(ext.attrs);
            if (extra.length) raw.push({ path: `${path}/extensions/${ext.name}/@attrs`, encoding: 'json', data: JSON.stringify(ext.attrs), tMs: r.t });
          } else if (!ext.children.length && KNOWN[local(ext.name)]) take(ext, `${path}/extensions`);
          else raw.push({ path: `${path}/extensions/${ext.name}`, encoding: 'xml', data: serializeXml(ext), tMs: r.t });
        }
      } else if (!HANDLED.has(ln)) raw.push({ path: `${path}/${c.name}`, encoding: 'xml', data: serializeXml(c), tMs: r.t });
      else if (ln !== 'ele' && ln !== 'time') take(c, path);
    }
    if (!Number.isFinite(r.t)) warnings.push(`point without time at ${path}`);
    // GPX 1.1: <fix>none</fix> = receiver had no fix → position must not be presented as measured (rule 9)
    if (r.vals['gps.fix|fix'] === 0) r.q = Q.INVALID;
    rows.push(r);
    return r;
  };

  let name: string | undefined;
  let src: string | undefined;
  gpx.children.forEach((top, ti) => {
    const ln = local(top.name);
    if (ln === 'trk') {
      name ??= child(top, 'name')?.text;
      src ??= child(top, 'src')?.text;
      for (const c of top.children) if (local(c.name) !== 'trkseg') raw.push({ path: `trk[${ti}]/${c.name}`, encoding: 'xml', data: serializeXml(c) });
      childrenNamed(top, 'trkseg').forEach((seg, si) => {
        const segRows = childrenNamed(seg, 'trkpt').map((pt, pi) => handlePoint(pt, `trk[${ti}]/trkseg[${si}]/trkpt[${pi}]`));
        for (const c of seg.children) if (local(c.name) !== 'trkpt') raw.push({ path: `trk[${ti}]/trkseg[${si}]/${c.name}`, encoding: 'xml', data: serializeXml(c) });
        if (segRows.length) events.push({ id: newId('ev'), type: 'segment', startMs: segRows[0]!.t, endMs: segRows[segRows.length - 1]!.t, label: `trk${ti}/seg${si}`, attrs: { points: segRows.length }, quality: Q.MEASURED });
      });
    } else if (ln === 'wpt') {
      const t = parseTime(child(top, 'time')?.text);
      events.push({ id: newId('ev'), type: 'marker', startMs: t, endMs: t, label: child(top, 'name')?.text, attrs: { lat: num(top.attrs.lat), lon: num(top.attrs.lon), xml: serializeXml(top) }, quality: Q.MEASURED });
    } else {
      // metadata, rte, top-level extensions -> raw
      raw.push({ path: `${top.name}[${ti}]`, encoding: 'xml', data: serializeXml(top) });
    }
  });
  rows.sort((a, b) => a.t - b.t);
  const streams = rowsToStreams(rows, new Map([...defs].map(([k, d]) => [k, d])), 'trkpt');
  // rowsToStreams keys vals by def map key -> fix mapping
  return {
    id: newId('src'),
    kind: 'gpx',
    device: { model: src, extra: { creator: gpx.attrs.creator, trackName: name } },
    file: { name: fileName },
    clock: { kind: rows.some((r) => Number.isFinite(r.t)) ? 'utc' : 'device-relative' },
    streams,
    events,
    raw,
    parser: { name: 'alpenstudio-gpx', version: '0.1.0', warnings: dedupe(warnings) },
    meta: { points: rows.length, version: gpx.attrs.version },
  };
}

function dedupe(w: string[]): string[] {
  if (w.length <= 5) return w;
  return [...w.slice(0, 5), `... ${w.length - 5} more`];
}
