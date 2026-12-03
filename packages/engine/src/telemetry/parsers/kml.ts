/**
 * KML / KMZ parser: gx:Track (timed), LineString (+TimeSpan -> estimated times),
 * Point placemarks (markers). Placemarks become events (run/lift detection by
 * name/styleUrl for Slopes KMZ exports). Unknown elements kept as raw XML.
 */
import { parseXml, local, child, childrenNamed, serializeXml, walk, type XElement } from '../util/xml.ts';
import { readZip } from '../util/zip.ts';
import { Q, newId, type EventType, type RawRecord, type TelemetryEvent, type TelemetrySource } from '../model.ts';
import { interpolateMissingTimes, num, parseTime, rowsToStreams, type PointRow, type ScalarDef } from './common.ts';

const HANDLED_PM = new Set(['name', 'description', 'TimeSpan', 'TimeStamp', 'LineString', 'Point', 'Track', 'MultiTrack', 'MultiGeometry', 'styleUrl', 'ExtendedData']);

export function classify(label: string): EventType {
  const s = label.toLowerCase();
  if (/\b(lift|chair|gondola|sessel|gondel|bahn|t-bar|schlepp)/.test(s)) return 'lift';
  if (/\b(run|abfahrt|descent|piste)/.test(s)) return 'run';
  return 'segment';
}

export function parseKmz(buf: Buffer, fileName = 'track.kmz'): TelemetrySource {
  const entries = readZip(buf);
  const kml = entries.find((e) => e.name.toLowerCase().endsWith('.kml'));
  if (!kml) throw new Error('KMZ without .kml');
  const src = parseKml(kml.data.toString('utf8'), fileName);
  for (const e of entries) if (e !== kml) src.raw.push({ path: `kmz/${e.name}`, encoding: 'b64', data: e.data.toString('base64') });
  src.meta.kmzEntries = entries.map((e) => e.name);
  return src;
}

export function parseKml(xml: string, fileName = 'track.kml'): TelemetrySource {
  const doc = parseXml(xml);
  const warnings: string[] = [];
  const raw: RawRecord[] = [];
  const events: TelemetryEvent[] = [];
  const rows: PointRow[] = [];
  const defs = new Map<string, ScalarDef>();
  let pmIdx = 0;
  for (const el of walk(doc)) {
    if (local(el.name) !== 'Placemark') continue;
    const pi = pmIdx++;
    const path = `Placemark[${pi}]`;
    const name = child(el, 'name')?.text ?? '';
    const styleUrl = child(el, 'styleUrl')?.text ?? '';
    const ts = child(el, 'TimeSpan');
    const begin = parseTime(ts && child(ts, 'begin')?.text);
    const end = parseTime(ts && child(ts, 'end')?.text);
    const stamp = parseTime(child(el, 'TimeStamp') && child(child(el, 'TimeStamp')!, 'when')?.text);
    for (const c of el.children) if (!HANDLED_PM.has(local(c.name))) raw.push({ path: `${path}/${c.name}`, encoding: 'xml', data: serializeXml(c) });
    const ext = child(el, 'ExtendedData');
    const attrs: Record<string, unknown> = { name, styleUrl, description: child(el, 'description')?.text };
    if (ext) {
      for (const d of childrenNamed(ext, 'Data')) attrs[d.attrs.name ?? '?'] = child(d, 'value')?.text;
      raw.push({ path: `${path}/ExtendedData`, encoding: 'xml', data: serializeXml(ext) });
    }
    const pmRows: PointRow[] = [];
    for (const g of walk(el)) {
      const ln = local(g.name);
      if (ln === 'Track') pmRows.push(...parseGxTrack(g, `${path}/Track`, defs, raw));
      else if (ln === 'LineString') {
        const coords = parseCoords(child(g, 'coordinates')?.text ?? '');
        const lr = coords.map(([lon, lat, alt]) => ({ t: NaN, lat: lat!, lon: lon!, alt: alt ?? NaN, q: Q.MEASURED, vals: {} }) as PointRow);
        interpolateMissingTimes(lr, begin, end);
        if (!Number.isFinite(begin)) warnings.push(`${path}: LineString without TimeSpan – samples untimed`);
        pmRows.push(...lr);
      } else if (ln === 'Point' && !pmRows.length) {
        const [c] = parseCoords(child(g, 'coordinates')?.text ?? '');
        if (c) attrs.point = { lon: c[0], lat: c[1], alt: c[2] };
      }
    }
    rows.push(...pmRows);
    const t0 = Number.isFinite(begin) ? begin : pmRows.length ? pmRows[0]!.t : stamp;
    const t1 = Number.isFinite(end) ? end : pmRows.length ? pmRows[pmRows.length - 1]!.t : stamp;
    const type = classify(`${name} ${styleUrl}`);
    events.push({ id: newId('ev'), type: attrs.point && !pmRows.length ? 'marker' : type, startMs: t0, endMs: t1, label: name, attrs, quality: Number.isFinite(begin) || pmRows.some((r) => r.q === Q.MEASURED) ? Q.MEASURED : Q.ESTIMATED });
  }
  // top-level non-placemark content (styles, folders' names, etc.) – keep Document attrs/styles raw
  for (const el of walk(doc)) {
    const ln = local(el.name);
    if (ln === 'Style' || ln === 'StyleMap' || ln === 'Schema') raw.push({ path: `${ln}#${el.attrs.id ?? ''}`, encoding: 'xml', data: serializeXml(el) });
  }
  const timed = rows.filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
  const untimed = rows.filter((r) => !Number.isFinite(r.t));
  if (untimed.length) raw.push({ path: 'untimedCoordinates', encoding: 'json', data: JSON.stringify(untimed.map((r) => [r.lon, r.lat, r.alt])) });
  return {
    id: newId('src'),
    kind: 'kml',
    device: {},
    file: { name: fileName },
    clock: { kind: timed.length ? 'utc' : 'device-relative' },
    streams: rowsToStreams(timed, defs, 'kml:coord'),
    events,
    raw,
    parser: { name: 'alpenstudio-kml', version: '0.1.0', warnings },
    meta: { placemarks: pmIdx, points: rows.length, untimedPoints: untimed.length },
  };
}

function parseCoords(s: string): number[][] {
  return s.trim().split(/\s+/).filter(Boolean).map((tuple) => tuple.split(',').map(Number));
}

function parseGxTrack(track: XElement, path: string, defs: Map<string, ScalarDef>, raw: RawRecord[]): PointRow[] {
  const whens = childrenNamed(track, 'when').map((w) => parseTime(w.text));
  const coords = childrenNamed(track, 'coord').map((c) => c.text.trim().split(/\s+/).map(Number));
  const out: PointRow[] = whens.map((t, i) => {
    const c = coords[i] ?? [];
    return { t, lon: c[0] ?? NaN, lat: c[1] ?? NaN, alt: c[2] ?? NaN, q: Q.MEASURED, vals: {} };
  });
  for (const c of track.children) {
    const ln = local(c.name);
    if (ln === 'ExtendedData') {
      for (const sd of walk(c)) {
        if (local(sd.name) !== 'SimpleArrayData') continue;
        const nm = sd.attrs.name ?? 'unknown';
        const key = mapArrayName(nm);
        const def: ScalarDef = { key, nativeKey: `gx:SimpleArrayData[${nm}]`, unit: '' };
        defs.set(`${key}|${def.nativeKey}`, def);
        childrenNamed(sd, 'value').forEach((v, i) => {
          if (out[i]) out[i]!.vals[`${key}|${def.nativeKey}`] = num(v.text);
        });
      }
    } else if (!['when', 'coord', 'altitudeMode', 'angles'].includes(ln)) raw.push({ path: `${path}/${c.name}`, encoding: 'xml', data: serializeXml(c) });
    else if (ln === 'angles' || ln === 'altitudeMode') raw.push({ path: `${path}/${c.name}`, encoding: 'text', data: c.text });
  }
  return out;
}

function mapArrayName(n: string): string {
  const s = n.toLowerCase();
  if (s === 'heartrate' || s === 'hr' || s === 'heart_rate') return 'heart_rate';
  if (s === 'cadence') return 'cadence';
  if (s === 'speed') return 'speed';
  if (s === 'temperature') return 'temperature';
  return `native.${n}`;
}
