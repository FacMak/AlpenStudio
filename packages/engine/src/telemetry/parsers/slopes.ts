/**
 * Slopes (.slopes) parser – schema adaptive.
 *
 * Format knowledge is from public sources only (NOT verified against a real
 * file in this PoC): ZIP containing `Metadata.xml` (<Activity ...> with
 * <actions><Action type="Lift|Run" start=".." end=".." .../></actions>) and
 * `GPS.csv` / `RawGPS.csv` with columns
 * timestamp, latitude, longitude, altitude, course, speed, hAccuracy, vAccuracy.
 * The parser therefore detects delimiter, header and column semantics at
 * runtime and preserves every unknown column / element / ZIP entry.
 */
import { readZip } from '../util/zip.ts';
import { parseXml, local, serializeXml, walk, type XElement } from '../util/xml.ts';
import { Q, makeStream, newId, type EventType, type RawRecord, type Stream, type TelemetryEvent, type TelemetrySource } from '../model.ts';

export interface SlopesOptions {
  /** which CSV supplies the canonical streams (other one gets `native.<variant>.` prefix) */
  prefer?: 'raw' | 'processed';
}

/** header synonyms -> semantic column */
const SYN: Record<string, string> = {
  timestamp: 'time', time: 'time', date: 'time', t: 'time',
  lat: 'lat', latitude: 'lat',
  lon: 'lon', lng: 'lon', long: 'lon', longitude: 'lon',
  alt: 'alt', altitude: 'alt', elevation: 'alt', ele: 'alt',
  course: 'course', heading: 'course', bearing: 'course',
  speed: 'speed', velocity: 'speed',
  haccuracy: 'hacc', horizontalaccuracy: 'hacc', hacc: 'hacc', accuracy: 'hacc',
  vaccuracy: 'vacc', verticalaccuracy: 'vacc', vacc: 'vacc',
};
const DEFAULT_ORDER = ['time', 'lat', 'lon', 'alt', 'course', 'speed', 'hacc', 'vacc'];

/** Parse Slopes/Apple style date strings: "2024-02-04 09:12:03 +0100", ISO, unix s/ms. */
export function parseSlopesTime(s: string): number {
  const v = s.trim();
  if (/^-?\d+(\.\d+)?$/.test(v)) {
    const n = Number(v);
    if (n > 1e11) return n; // ms
    if (n > 9e8) return n * 1000; // unix s
    if (n > 1e8) return (n + 978307200) * 1000; // Apple reference date (2001) seconds
    return NaN;
  }
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)\s*([+-]\d\d):?(\d\d)$/.exec(v);
  if (m) return Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : NaN;
}

export interface CsvParse {
  delimiter: string;
  header: string[] | null;
  semantics: string[]; // per column
  rows: string[][];
  warnings: string[];
}

export function analyzeCsv(text: string): CsvParse {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return { delimiter: ',', header: null, semantics: [], rows: [], warnings: ['empty CSV'] };
  const cands = ['|', ',', ';', '\t'];
  const first = lines[0]!;
  const delimiter = cands.reduce((best, d) => (first.split(d).length > first.split(best).length ? d : best), ',');
  const split = (l: string) => l.split(delimiter).map((x) => x.trim());
  const firstCells = split(first);
  // header row: no numeric cell at all (data rows always contain lat/lon numbers)
  const isHeader = firstCells.every((c) => c === '' || !Number.isFinite(Number(c))) && firstCells.some((c) => !Number.isFinite(parseSlopesTime(c)));
  const header = isHeader ? firstCells : null;
  const rows = (isHeader ? lines.slice(1) : lines).map(split);
  let semantics: string[];
  if (header) {
    semantics = header.map((h) => SYN[h.toLowerCase().replace(/[^a-z]/g, '')] ?? `col:${h}`);
  } else {
    const nCols = firstCells.length;
    semantics = Array.from({ length: nCols }, (_, i) => DEFAULT_ORDER[i] ?? `col:${i}`);
    // validate positional assumption on a sample of rows; fall back to heuristics
    const sample = rows.slice(0, 200);
    const col = (i: number) => sample.map((r) => Number(r[i]));
    const ok = (i: number, lo: number, hi: number) => col(i).every((x) => Number.isFinite(x) && x >= lo && x <= hi);
    const timeOk = sample.every((r) => Number.isFinite(parseSlopesTime(r[0] ?? '')));
    if (!(timeOk && ok(1, -90, 90) && ok(2, -180, 180))) {
      warnings.push('positional column order did not validate – using heuristic column detection');
      semantics = Array.from({ length: nCols }, (_, i) => `col:${i}`);
      const tIdx = [...Array(nCols).keys()].find((i) => sample.every((r) => Number.isFinite(parseSlopesTime(r[i] ?? ''))) && col(i).every((x) => !Number.isFinite(x) || x > 1e8));
      if (tIdx !== undefined) semantics[tIdx] = 'time';
      const latIdx = [...Array(nCols).keys()].find((i) => i !== tIdx && ok(i, -90, 90) && col(i).some((x) => x % 1 !== 0));
      if (latIdx !== undefined) {
        semantics[latIdx] = 'lat';
        if (latIdx + 1 < nCols && ok(latIdx + 1, -180, 180)) semantics[latIdx + 1] = 'lon';
        if (latIdx + 2 < nCols) semantics[latIdx + 2] = 'alt';
      }
    }
  }
  const widths = new Set(rows.map((r) => r.length));
  if (widths.size > 1) warnings.push(`inconsistent column count: ${[...widths].join(',')}`);
  return { delimiter, header, semantics, rows, warnings };
}

function csvToStreams(csv: CsvParse, prefix: string, variant: string): { streams: Stream[]; raw: RawRecord[] } {
  const idx = (s: string) => csv.semantics.indexOf(s);
  const ti = idx('time');
  const raw: RawRecord[] = [];
  if (ti < 0) return { streams: [], raw: [{ path: `${variant}.csv`, encoding: 'json', data: JSON.stringify(csv.rows), meta: { reason: 'no time column detected' } }] };
  const rows = csv.rows.map((r) => ({ r, t: parseSlopesTime(r[ti] ?? '') })).filter((x) => Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
  const t = rows.map((x) => x.t);
  const col = (i: number) => rows.map((x) => (i < 0 ? NaN : Number(x.r[i] ?? NaN)));
  const hacc = col(idx('hacc'));
  // iOS CoreLocation: negative accuracy = invalid; speed/course < 0 = invalid
  const quality = rows.map((_, i) => (hacc[i]! < 0 ? Q.INVALID : Q.MEASURED));
  const streams: Stream[] = [];
  const meta = { variant, delimiter: csv.delimiter, header: csv.header };
  const li = idx('lat'), oi = idx('lon');
  if (li >= 0 && oi >= 0) {
    const lat = col(li), lon = col(oi), alt = col(idx('alt'));
    const v = new Float64Array(rows.length * 3);
    for (let i = 0; i < rows.length; i++) {
      v[i * 3] = lat[i]!;
      v[i * 3 + 1] = lon[i]!;
      v[i * 3 + 2] = alt[i]!;
    }
    streams.push(makeStream({ key: `${prefix}position`, nativeKey: `${variant}.csv:lat,lon,alt`, kind: 'geo', components: ['lat', 'lon', 'alt'], units: ['deg', 'deg', 'm'], t, values: v, quality, meta }));
  }
  const scalar = (sem: string, key: string, unit: string) => {
    const i = idx(sem);
    if (i < 0) return;
    const vals = col(i);
    const q = quality.map((qq, k) => ((sem === 'speed' || sem === 'course') && vals[k]! < 0 ? Q.INVALID : qq));
    streams.push(makeStream({ key: `${prefix}${key}`, nativeKey: `${variant}.csv:${sem}`, kind: 'scalar', components: [key], units: [unit], t, values: vals, quality: q, meta }));
  };
  scalar('speed', 'speed', 'm/s');
  scalar('course', 'course', 'deg');
  scalar('hacc', 'gps.hacc', 'm');
  scalar('vacc', 'gps.vacc', 'm');
  // unknown columns: numeric -> native stream, otherwise raw
  csv.semantics.forEach((s, i) => {
    if (!s.startsWith('col:')) return;
    const vals = col(i);
    const name = s.slice(4);
    if (vals.every((x) => Number.isFinite(x))) streams.push(makeStream({ key: `native.${variant}.${name}`, nativeKey: `${variant}.csv:${name}`, kind: 'scalar', components: [name], units: [''], t, values: vals, quality, meta }));
    else raw.push({ path: `${variant}.csv/${name}`, encoding: 'json', data: JSON.stringify(rows.map((x) => x.r[i])) });
  });
  return { streams, raw };
}

function actionType(s: string | undefined): EventType {
  const v = (s ?? '').toLowerCase();
  if (v.includes('lift')) return 'lift';
  if (v.includes('run') || v.includes('descent')) return 'run';
  if (v.includes('pause') || v.includes('break')) return 'pause';
  return 'unknown';
}

export function parseSlopes(buf: Buffer, fileName = 'activity.slopes', opts: SlopesOptions = {}): TelemetrySource {
  const prefer = opts.prefer ?? 'raw';
  const entries = readZip(buf);
  const warnings: string[] = [];
  const raw: RawRecord[] = [];
  const events: TelemetryEvent[] = [];
  const streams: Stream[] = [];
  let activityAttrs: Record<string, string> = {};
  const find = (n: string) => entries.find((e) => e.name.toLowerCase().split('/').pop() === n.toLowerCase());
  const meta = find('Metadata.xml');
  if (meta) {
    const doc = parseXml(meta.data.toString('utf8'));
    const act = doc.children[0];
    if (act) {
      activityAttrs = act.attrs;
      let ai = 0;
      for (const el of walk(act)) {
        if (local(el.name) === 'Action') {
          const startMs = parseSlopesTime(el.attrs.start ?? '');
          const endMs = parseSlopesTime(el.attrs.end ?? '');
          events.push({ id: newId('ev'), type: actionType(el.attrs.type), startMs, endMs, label: `${el.attrs.type ?? 'Action'} ${el.attrs.numberOfType ?? ai + 1}`, attrs: { ...el.attrs, ...(el.children.length ? { childrenXml: el.children.map(serializeXml) } : {}) }, quality: Q.MEASURED });
          ai++;
        }
      }
      // keep all non-action children of Activity (notes, unknown elements) verbatim
      for (const c of act.children) {
        if (local(c.name) === 'actions') {
          for (const a of c.children) if (local(a.name) !== 'Action') raw.push({ path: `Metadata.xml/Activity/actions/${a.name}`, encoding: 'xml', data: serializeXml(a) });
          if (Object.keys(c.attrs).length) raw.push({ path: 'Metadata.xml/Activity/actions/@attrs', encoding: 'json', data: JSON.stringify(c.attrs) });
        } else raw.push({ path: `Metadata.xml/Activity/${c.name}`, encoding: 'xml', data: serializeXml(c) });
      }
    }
  } else warnings.push('Metadata.xml missing');

  const variants: [string, 'raw' | 'processed'][] = [['RawGPS.csv', 'raw'], ['GPS.csv', 'processed']];
  const csvInfo: Record<string, unknown> = {};
  for (const [name, variant] of variants) {
    const e = find(name);
    if (!e) continue;
    const csv = analyzeCsv(e.data.toString('utf8'));
    warnings.push(...csv.warnings.map((w) => `${name}: ${w}`));
    csvInfo[name] = { delimiter: csv.delimiter, header: csv.header, semantics: csv.semantics, rows: csv.rows.length };
    const hasPreferred = !!find(prefer === 'raw' ? 'RawGPS.csv' : 'GPS.csv');
    const isCanonical = variant === prefer || !hasPreferred;
    const r = csvToStreams(csv, isCanonical ? '' : `native.${variant}.`, variant);
    streams.push(...r.streams);
    raw.push(...r.raw);
  }
  for (const e of entries) {
    const n = e.name.split('/').pop()!.toLowerCase();
    if (!['metadata.xml', 'gps.csv', 'rawgps.csv'].includes(n)) raw.push({ path: `zip/${e.name}`, encoding: 'b64', data: e.data.toString('base64') });
  }
  return {
    id: newId('src'),
    kind: 'slopes',
    device: { manufacturer: 'Slopes (iOS/Android app)', model: activityAttrs.device, extra: { appVersion: activityAttrs.appVersion ?? activityAttrs.version } },
    file: { name: fileName },
    clock: { kind: 'utc', notes: ['phone clock (NTP/GNSS disciplined), not verified with real export'] },
    streams,
    events,
    raw,
    parser: { name: 'alpenstudio-slopes', version: '0.1.0', warnings },
    meta: { activity: activityAttrs, csv: csvInfo, zipEntries: entries.map((e) => e.name), formatVerified: false },
  };
}

export type { XElement };
