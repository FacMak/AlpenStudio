/** Generators for synthetic test files from a TruthDay (FIT, Slopes, GPX, KML/KMZ, GeoJSON, GPMF GPS9). */
import { FitEncoder, type EncField } from '../fit/encoder.ts';
import { BASE, degToSemicircles, FIT_EPOCH_MS } from '../fit/profile.ts';
import { writeZip } from '../util/zip.ts';
import { deviceClockGrid, mulberry32, sampleAt, type TruthDay } from './skiday.ts';
import type { GpmfPayload } from '../gpmf/decode.ts';

export interface ClockSpec { a: number; bMs: number; originMs: number }
export const IDENTITY_CLOCK = (originMs: number): ClockSpec => ({ a: 1, bMs: 0, originMs });

function gauss(rnd: () => number): number {
  return Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
}

// ---------------------------------------------------------------- FIT (Fenix 8 like)
/** compressedEvery>0: every n-th record uses a compressed timestamp header (valid FIT, but NOT supported by the Garmin JS SDK decoder). */
export function makeFenixFit(truth: TruthDay, clock: ClockSpec, seed = 7, compressedEvery = 0): Buffer {
  const rnd = mulberry32(seed);
  const enc = new FitEncoder();
  const ft = (ms: number) => FitEncoder.fitTime(ms);
  const { tSrc, tTrue } = deviceClockGrid(truth, { rateHz: 1, ...clock });
  const t0 = tSrc[0]!;
  const u = BASE;
  enc.write(0, [
    { num: 0, type: u.enum, value: 4 },
    { num: 1, type: u.uint16, value: 1 },
    { num: 2, type: u.uint16, value: 4536 },
    { num: 3, type: u.uint32z, value: 3456789012 },
    { num: 4, type: u.uint32, value: ft(t0) },
  ]);
  enc.write(49, [{ num: 0, type: u.uint16, value: 1408 }]);
  enc.write(207, [
    { num: 1, type: u.byte, value: Uint8Array.from(Buffer.from('a1b2c3d4e5f60718293a4b5c6d7e8f90', 'hex')) },
    { num: 3, type: u.uint8, value: 0 },
    { num: 4, type: u.uint32, value: 3 },
  ]);
  enc.write(206, [
    { num: 0, type: u.uint8, value: 0 }, { num: 1, type: u.uint8, value: 0 }, { num: 2, type: u.uint8, value: u.float32 },
    { num: 3, type: u.string, value: 'ski_flow', size: 16 }, { num: 8, type: u.string, value: 'score', size: 8 },
  ]);
  enc.write(206, [
    { num: 0, type: u.uint8, value: 0 }, { num: 1, type: u.uint8, value: 1 }, { num: 2, type: u.uint8, value: u.sint16 },
    { num: 3, type: u.string, value: 'snow_temp', size: 16 }, { num: 8, type: u.string, value: 'C', size: 8 },
    { num: 6, type: u.uint8, value: 10 },
  ]);
  enc.write(23, [
    { num: 253, type: u.uint32, value: ft(t0) }, { num: 0, type: u.uint8, value: 0 }, { num: 2, type: u.uint16, value: 1 },
    { num: 3, type: u.uint32z, value: 3456789012 }, { num: 4, type: u.uint16, value: 4536 }, { num: 5, type: u.uint16, value: 1408 },
  ]);
  enc.write(21, [{ num: 253, type: u.uint32, value: ft(t0) }, { num: 0, type: u.enum, value: 0 }, { num: 1, type: u.enum, value: 0 }]);
  let dist = 0;
  let prevT = tTrue[0]!;
  for (let i = 0; i < tSrc.length; i++) {
    const T = tTrue[i]!;
    const spd = Math.max(0, sampleAt(truth, truth.speed, T) + gauss(rnd) * 0.15);
    dist += spd * ((T - prevT) / 1000);
    prevT = T;
    const fields: EncField[] = [
      { num: 253, type: u.uint32, value: ft(tSrc[i]!) },
      { num: 0, type: u.sint32, value: degToSemicircles(sampleAt(truth, truth.lat, T) + gauss(rnd) * 1.5e-5) },
      { num: 1, type: u.sint32, value: degToSemicircles(sampleAt(truth, truth.lon, T) + gauss(rnd) * 2e-5) },
      { num: 78, type: u.uint32, value: Math.round((sampleAt(truth, truth.alt, T) + gauss(rnd) * 0.5 + 500) * 5) },
      { num: 3, type: u.uint8, value: Math.round(sampleAt(truth, truth.hr, T)) },
      { num: 73, type: u.uint32, value: Math.round(spd * 1000) },
      { num: 5, type: u.uint32, value: Math.round(dist * 100) },
      { num: 13, type: u.sint8, value: -4 },
      // unknown (undocumented) record field as real Garmin files contain many of them
      { num: 107, type: u.uint16, value: 1000 + (i % 7) },
    ];
    const compressed = compressedEvery > 0 && i % compressedEvery === compressedEvery - 1;
    enc.write(20, fields, [
      { num: 0, devIndex: 0, type: u.float32, value: Math.round(50 + 40 * Math.sin(i / 60)) / 1 + 0.25 },
      { num: 1, devIndex: 0, type: u.sint16, value: -45 + (i % 3) },
    ], compressed ? { compressedTimestampMs: tSrc[i]! } : {});
  }
  // laps per run + split messages (mesg 312, unknown to our profile -> must be preserved raw)
  const toSrcMs = (tr: number) => (tr - clock.originMs - clock.bMs) / clock.a + clock.originMs;
  let li = 0;
  for (const a of truth.actions) {
    const s = toSrcMs(a.start), e = toSrcMs(a.end);
    if (a.type === 'Run') {
      enc.write(19, [
        { num: 253, type: u.uint32, value: ft(e) }, { num: 254, type: u.uint16, value: li++ }, { num: 0, type: u.enum, value: 9 }, { num: 1, type: u.enum, value: 1 },
        { num: 2, type: u.uint32, value: ft(s) }, { num: 7, type: u.uint32, value: Math.round(e - s) }, { num: 8, type: u.uint32, value: Math.round(e - s) },
        { num: 9, type: u.uint32, value: Math.round(a.distance * 100) }, { num: 14, type: u.uint16, value: Math.round(a.maxSpeed * 1000) },
        { num: 22, type: u.uint16, value: Math.round(a.vertical) }, { num: 25, type: u.enum, value: 13 },
      ]);
    }
    enc.write(312, [
      { num: 253, type: u.uint32, value: ft(e) }, { num: 0, type: u.enum, value: a.type === 'Run' ? 1 : 3 },
      { num: 1, type: u.uint32, value: Math.round(e - s) }, { num: 9, type: u.uint32, value: ft(s) },
    ], [], { bigEndian: true });
  }
  const tEnd = tSrc[tSrc.length - 1]!;
  enc.write(18, [
    { num: 253, type: u.uint32, value: ft(tEnd) }, { num: 254, type: u.uint16, value: 0 }, { num: 0, type: u.enum, value: 8 }, { num: 1, type: u.enum, value: 1 },
    { num: 2, type: u.uint32, value: ft(t0) }, { num: 5, type: u.enum, value: 13 }, { num: 6, type: u.enum, value: 0 },
    { num: 7, type: u.uint32, value: Math.round(tEnd - t0) }, { num: 8, type: u.uint32, value: Math.round(tEnd - t0) },
    { num: 9, type: u.uint32, value: Math.round(dist * 100) }, { num: 26, type: u.uint16, value: li },
  ]);
  enc.write(34, [
    { num: 253, type: u.uint32, value: ft(tEnd) }, { num: 0, type: u.uint32, value: Math.round(tEnd - t0) }, { num: 1, type: u.uint16, value: 1 },
    { num: 2, type: u.enum, value: 0 }, { num: 3, type: u.enum, value: 26 }, { num: 4, type: u.enum, value: 1 },
    { num: 5, type: u.uint32, value: ft(tEnd) + 3600 },
  ]);
  return enc.finish();
}

// ---------------------------------------------------------------- Slopes
function slopesDate(ms: number, tzMin = 60): string {
  const d = new Date(ms + tzMin * 60000);
  const p = (n: number) => String(n).padStart(2, '0');
  const sign = tzMin >= 0 ? '+' : '-';
  const tz = `${sign}${p(Math.floor(Math.abs(tzMin) / 60))}${p(Math.abs(tzMin) % 60)}`;
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ${tz}`;
}

export function makeSlopes(truth: TruthDay, clock: ClockSpec, variant: 'pipe-noheader' | 'comma-header', seed = 11): Buffer {
  const rnd = mulberry32(seed);
  const toSrcMs = (tr: number) => (tr - clock.originMs - clock.bMs) / clock.a + clock.originMs;
  const actions = truth.actions.map((a, i) => {
    const s = toSrcMs(a.start), e = toSrcMs(a.end);
    return `    <Action start="${slopesDate(s)}" end="${slopesDate(e)}" type="${a.type}" numberOfType="${a.n}" duration="${((e - s) / 1000).toFixed(1)}" distance="${a.distance.toFixed(1)}" vertical="${a.vertical.toFixed(1)}" maxSpeed="${a.maxSpeed.toFixed(2)}" avgSpeed="${(a.distance / ((e - s) / 1000)).toFixed(2)}" trackIDs="${i}" quality="1"/>`;
  });
  const t0 = toSrcMs(truth.t[0]!), t1 = toSrcMs(truth.t[truth.t.length - 1]!);
  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<Activity identifier="${crypto.randomUUID().toUpperCase()}" start="${slopesDate(t0)}" end="${slopesDate(t1)}" duration="${((t1 - t0) / 1000).toFixed(1)}" device="iPhone16,2" appVersion="2025.11" locationName="${truth.resort.name}" sport="0" timeZoneOffset="3600" conditions="powder" centerLat="${truth.resort.lat0}" centerLong="${truth.resort.lon0}" isFavorite="0" recordingSource="phone">
  <actions>
${actions.join('\n')}
  </actions>
  <Note text="synthetic test activity" created="${slopesDate(t1)}"/>
  <Friends/>
</Activity>
`;
  const { tSrc, tTrue } = deviceClockGrid(truth, { rateHz: 1, ...clock });
  const lines = (raw: boolean) => {
    const out: string[] = [];
    if (variant === 'comma-header') out.push(raw ? 'timestamp,latitude,longitude,altitude,course,speed,horizontalAccuracy,verticalAccuracy,floor' : 'timestamp,latitude,longitude,altitude,course,speed,horizontalAccuracy,verticalAccuracy');
    for (let i = 0; i < tSrc.length; i++) {
      const T = tTrue[i]! + (raw ? (rnd() - 0.5) * 80 : 0);
      const noise = raw ? 1 : 0.3;
      const lat = sampleAt(truth, truth.lat, T) + gauss(rnd) * 2e-5 * noise;
      const lon = sampleAt(truth, truth.lon, T) + gauss(rnd) * 3e-5 * noise;
      const alt = sampleAt(truth, truth.alt, T) + gauss(rnd) * 3 * noise;
      const spd = Math.max(0, sampleAt(truth, truth.speed, T) + gauss(rnd) * 0.3 * noise);
      const course = (Math.atan2(sampleAt(truth, truth.lon, T + 500) - sampleAt(truth, truth.lon, T - 500), sampleAt(truth, truth.lat, T + 500) - sampleAt(truth, truth.lat, T - 500)) * 180) / Math.PI;
      const ts = ((tSrc[i]! + (T - tTrue[i]!)) / 1000).toFixed(3);
      const hacc = raw && i % 997 === 13 ? -1 : 3 + rnd() * 6;
      const cells = [ts, lat.toFixed(7), lon.toFixed(7), alt.toFixed(2), ((course + 360) % 360).toFixed(1), spd.toFixed(2), hacc.toFixed(1), (4 + rnd() * 8).toFixed(1)];
      if (raw && variant === 'comma-header') cells.push('0');
      out.push(cells.join(variant === 'pipe-noheader' ? '|' : ','));
    }
    return out.join('\n') + '\n';
  };
  return writeZip([
    { name: 'Metadata.xml', data: meta },
    { name: 'GPS.csv', data: lines(false) },
    { name: 'RawGPS.csv', data: lines(true) },
    { name: 'Thumbnail.png', data: Buffer.from('89504e470d0a1a0a', 'hex') },
  ]);
}

// ---------------------------------------------------------------- GPX / KML / GeoJSON
function decimate(truth: TruthDay, hz: number): number[] {
  const step = Math.max(1, Math.round(truth.rateHz / hz));
  const idx: number[] = [];
  for (let i = 0; i < truth.t.length; i += step) idx.push(i);
  return idx;
}

export function makeGpx(truth: TruthDay): string {
  const pts = decimate(truth, 1).map((i) => `      <trkpt lat="${truth.lat[i]!.toFixed(7)}" lon="${truth.lon[i]!.toFixed(7)}"><ele>${truth.alt[i]!.toFixed(1)}</ele><time>${new Date(truth.t[i]!).toISOString()}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${Math.round(truth.hr[i]!)}</gpxtpx:hr><gpxtpx:speed>${truth.speed[i]!.toFixed(2)}</gpxtpx:speed></gpxtpx:TrackPointExtension><tmy:snow depth="12">powder</tmy:snow></extensions></trkpt>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="AlpenStudio synth" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v2" xmlns:tmy="urn:alpenstudio:test">
  <metadata><name>synthetic</name><time>${new Date(truth.t[0]!).toISOString()}</time></metadata>
  <wpt lat="${truth.resort.lat0}" lon="${truth.resort.lon0}"><time>${new Date(truth.t[0]!).toISOString()}</time><name>Talstation</name></wpt>
  <trk><name>${truth.resort.name}</name><type>alpine_skiing</type><trkseg>
${pts.join('\n')}
  </trkseg></trk>
</gpx>
`;
}

export function makeKml(truth: TruthDay): string {
  // one gx:Track for the whole day + LineString placemarks per action (Slopes KMZ style, TimeSpan only)
  const idx = decimate(truth, 1);
  const track = `<Placemark><name>Track</name><gx:Track><altitudeMode>absolute</altitudeMode>
${idx.map((i) => `<when>${new Date(truth.t[i]!).toISOString()}</when>`).join('\n')}
${idx.map((i) => `<gx:coord>${truth.lon[i]!.toFixed(7)} ${truth.lat[i]!.toFixed(7)} ${truth.alt[i]!.toFixed(1)}</gx:coord>`).join('\n')}
<ExtendedData><SchemaData schemaUrl="#schema"><gx:SimpleArrayData name="heartrate">${idx.map((i) => `<gx:value>${Math.round(truth.hr[i]!)}</gx:value>`).join('')}</gx:SimpleArrayData><gx:SimpleArrayData name="snowQuality">${idx.map(() => '<gx:value>7</gx:value>').join('')}</gx:SimpleArrayData></SchemaData></ExtendedData>
</gx:Track></Placemark>`;
  const segs = truth.actions.map((a) => {
    const sel = idx.filter((i) => truth.t[i]! >= a.start && truth.t[i]! <= a.end).filter((_, k) => k % 5 === 0);
    return `<Placemark><name>${a.type} ${a.n}</name><styleUrl>#${a.type.toLowerCase()}</styleUrl><TimeSpan><begin>${new Date(a.start).toISOString()}</begin><end>${new Date(a.end).toISOString()}</end></TimeSpan><LineString><coordinates>${sel.map((i) => `${truth.lon[i]!.toFixed(7)},${truth.lat[i]!.toFixed(7)},${truth.alt[i]!.toFixed(1)}`).join(' ')}</coordinates></LineString><slopes:vertical xmlns:slopes="urn:slopes">${a.vertical.toFixed(0)}</slopes:vertical></Placemark>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>${truth.resort.name}</name>
<Style id="run"><LineStyle><color>ff0000ff</color></LineStyle></Style><Style id="lift"><LineStyle><color>ff00ff00</color></LineStyle></Style>
<Folder><name>Day</name>${track}${segs.join('\n')}</Folder></Document></kml>
`;
}

export function makeKmz(truth: TruthDay): Buffer {
  return writeZip([{ name: 'doc.kml', data: makeKml(truth) }, { name: 'files/icon.png', data: Buffer.from('89504e47', 'hex') }]);
}

export function makeGeoJson(truth: TruthDay): string {
  const idx = decimate(truth, 1);
  const fc = {
    type: 'FeatureCollection',
    name: 'synthetic',
    features: [
      { type: 'Feature', properties: { name: 'Day track', coordTimes: idx.map((i) => new Date(truth.t[i]!).toISOString()), coordinateProperties: { heart: idx.map((i) => Math.round(truth.hr[i]!)), snowQuality: idx.map(() => 7) }, device: 'synthetic' }, geometry: { type: 'LineString', coordinates: idx.map((i) => [+truth.lon[i]!.toFixed(7), +truth.lat[i]!.toFixed(7), +truth.alt[i]!.toFixed(1)]) } },
      ...truth.actions.map((a) => ({ type: 'Feature', properties: { name: `${a.type} ${a.n}`, kind: a.type, begin: new Date(a.start).toISOString(), end: new Date(a.end).toISOString(), vertical: a.vertical }, geometry: { type: 'LineString', coordinates: idx.filter((i) => truth.t[i]! >= a.start && truth.t[i]! <= a.end).filter((_, k) => k % 10 === 0).map((i) => [truth.lon[i]!, truth.lat[i]!, truth.alt[i]!]) } })),
      { type: 'Feature', properties: { name: 'Talstation', time: new Date(truth.t[0]!).toISOString(), amenity: 'lift_station' }, geometry: { type: 'Point', coordinates: [truth.resort.lon0, truth.resort.lat0] } },
    ],
  };
  return JSON.stringify(fc);
}

// ---------------------------------------------------------------- GPMF (HERO13-like GPS9)
function klv(key: string, type: string, structSize: number, repeat: number, data: Buffer): Buffer {
  const h = Buffer.alloc(8);
  h.write(key, 0, 'latin1');
  h.write(type, 4, 'latin1');
  h[5] = structSize;
  h.writeUInt16BE(repeat, 6);
  const pad = Buffer.alloc(((data.length + 3) & ~3) - data.length);
  return Buffer.concat([h, data, pad]);
}
function nest(key: string, kids: Buffer[]): Buffer {
  const body = Buffer.concat(kids);
  const h = Buffer.alloc(8);
  h.write(key, 0, 'latin1');
  h[4] = 0;
  h[5] = 1;
  h.writeUInt16BE(body.length, 6);
  return Buffer.concat([h, body]);
}
function strKlv(key: string, s: string): Buffer {
  return klv(key, 'c', 1, s.length, Buffer.from(s, 'latin1'));
}

/**
 * GoPro HERO13-style GPMF payloads (1 s each) with GPS9 @10 Hz, ACCL @200 Hz,
 * an unknown numeric stream (ZZTP) and an unknown complex stream with strings (XCPX).
 * `gaps`: true-time intervals with no GPS fix (fix=0, positions frozen).
 */
export function makeGpmfGps9(truth: TruthDay, opts: { startMs: number; durS: number; clock: ClockSpec; gaps?: [number, number][]; seed?: number }): GpmfPayload[] {
  const rnd = mulberry32(opts.seed ?? 3);
  const out: GpmfPayload[] = [];
  const toTrue = (src: number) => opts.clock.a * (src - opts.clock.originMs) + opts.clock.bMs + opts.clock.originMs;
  let lastFix: number[] | undefined;
  for (let s = 0; s < opts.durS; s++) {
    const rows: Buffer[] = [];
    for (let k = 0; k < 10; k++) {
      const tCam = opts.startMs + s * 1000 + k * 100; // camera clock
      const T = toTrue(tCam);
      const inGap = (opts.gaps ?? []).some(([a, b]) => T >= a && T < b);
      // GPS9 carries GNSS time of the fix = true UTC (independent of the camera clock)
      const days = Math.floor((T - Date.UTC(2000, 0, 1)) / 86400000);
      const secs = (T - Date.UTC(2000, 0, 1) - days * 86400000) / 1000;
      let vals = [
        Math.round((sampleAt(truth, truth.lat, T) + gauss(rnd) * 1e-5) * 1e7),
        Math.round((sampleAt(truth, truth.lon, T) + gauss(rnd) * 1.4e-5) * 1e7),
        Math.round((sampleAt(truth, truth.alt, T) + gauss(rnd) * 1) * 1000),
        Math.round(Math.max(0, sampleAt(truth, truth.speed, T) + gauss(rnd) * 0.1) * 1000),
        Math.round(Math.max(0, sampleAt(truth, truth.speed, T)) * 100),
      ];
      if (inGap) vals = lastFix ?? vals;
      else lastFix = vals;
      const b = Buffer.alloc(32);
      vals.forEach((v, i) => b.writeInt32BE(v, i * 4));
      b.writeInt32BE(days, 20);
      b.writeInt32BE(Math.round(secs * 1000), 24);
      b.writeUInt16BE(inGap ? 9999 : 120 + Math.round(rnd() * 60), 28);
      b.writeUInt16BE(inGap ? 0 : 3, 30);
      rows.push(b);
    }
    const scal = Buffer.alloc(36);
    [10000000, 10000000, 1000, 1000, 100, 1, 1000, 100, 1].forEach((v, i) => scal.writeInt32BE(v, i * 4));
    const accl = Buffer.alloc(200 * 6);
    for (let k = 0; k < 200; k++) {
      accl.writeInt16BE(Math.round((9.81 + gauss(rnd) * 0.5) * 418), k * 6);
      accl.writeInt16BE(Math.round(gauss(rnd) * 0.5 * 418), k * 6 + 2);
      accl.writeInt16BE(Math.round(gauss(rnd) * 0.5 * 418), k * 6 + 4);
    }
    const stmp = Buffer.alloc(8);
    stmp.writeBigUInt64BE(BigInt(s * 1000000 + 12000));
    const xcpx = Buffer.alloc(8 * 2);
    xcpx.write('SNOW', 0, 'latin1');
    xcpx.writeFloatBE(0.9, 4);
    xcpx.write('SKYS', 8, 'latin1');
    xcpx.writeFloatBE(0.1, 12);
    const payload = nest('DEVC', [
      klv('DVID', 'L', 4, 1, Buffer.from([0, 0, 0, 1])),
      strKlv('DVNM', 'HERO13 Black'),
      nest('STRM', [
        klv('STMP', 'J', 8, 1, stmp),
        strKlv('STNM', 'GPS (Lat., Long., Alt., 2D, 3D, days, secs, DOP, fix)'),
        klv('UNIT', 'c', 3, 9, Buffer.from('degdegm\0\0m/sm/s\0\0\0s\0\0\0\0\0\0\0\0', 'latin1').subarray(0, 27)),
        klv('SCAL', 'l', 4, 9, scal),
        strKlv('TYPE', 'lllllllSS'),
        klv('GPSA', 'F', 4, 1, Buffer.from('MSLV', 'latin1')),
        klv('GPS9', '?', 32, 10, Buffer.concat(rows)),
      ]),
      nest('STRM', [
        klv('STMP', 'J', 8, 1, stmp),
        strKlv('STNM', 'Accelerometer'),
        strKlv('ORIN', 'ZXY'),
        strKlv('SIUN', 'm/s²'),
        klv('SCAL', 's', 2, 1, Buffer.from([0x01, 0xa2])),
        klv('TMPC', 'f', 4, 1, (() => { const b = Buffer.alloc(4); b.writeFloatBE(21.5); return b; })()),
        klv('ACCL', 's', 6, 200, accl),
      ]),
      nest('STRM', [
        klv('STMP', 'J', 8, 1, stmp),
        strKlv('STNM', 'Unknown future sensor'),
        klv('ZZTP', 'f', 4, 2, (() => { const b = Buffer.alloc(8); b.writeFloatBE(1.5); b.writeFloatBE(2.5, 4); return b; })()),
      ]),
      nest('STRM', [
        klv('STMP', 'J', 8, 1, stmp),
        strKlv('STNM', 'Unknown complex'),
        strKlv('TYPE', 'Ff'),
        klv('XCPX', '?', 8, 2, xcpx),
      ]),
    ]);
    out.push({ data: payload, startS: s * 1.001, durS: 1.001 });
  }
  return out;
}
