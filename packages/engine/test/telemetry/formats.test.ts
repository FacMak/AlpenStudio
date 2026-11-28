import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseGpx } from '../../src/telemetry/parsers/gpx.ts';
import { parseKml, parseKmz } from '../../src/telemetry/parsers/kml.ts';
import { parseGeoJson } from '../../src/telemetry/parsers/geojson.ts';
import { parseSlopes, analyzeCsv, parseSlopesTime } from '../../src/telemetry/parsers/slopes.ts';
import { makeGpx, makeKml, makeKmz, makeGeoJson, makeSlopes, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { writeZip } from '../../src/telemetry/util/zip.ts';
import { getStream, Q } from '../../src/telemetry/model.ts';
import { saalbach, flachau, S_START, F_START, REAL_GPX } from './helpers.ts';

test('GPX 1.1 + Garmin TrackPointExtension, unknown extensions kept raw', () => {
  const src = parseGpx(makeGpx(saalbach()), 's.gpx');
  const pos = getStream(src, 'position')!;
  assert.ok(pos.t.length > 6000);
  assert.ok(getStream(src, 'heart_rate'));
  assert.ok(getStream(src, 'speed'));
  assert.ok(src.raw.some((r) => r.path.endsWith('tmy:snow') && r.data.includes('depth="12"')));
  assert.ok(src.raw.some((r) => r.path.startsWith('metadata')));
  assert.equal(src.events.filter((e) => e.type === 'marker').length, 1);
});

test('real Telemetry-Overlay GPX (if present): fix/hdop parsed', { skip: !existsSync(REAL_GPX) }, () => {
  const src = parseGpx(readFileSync(REAL_GPX, 'utf8'), 'real.gpx');
  assert.equal(getStream(src, 'position')!.t.length, 1431);
  assert.equal(getStream(src, 'gps.fix')!.values[0], 0);
  assert.equal(src.device.model, 'HERO10 Black');
});

test('KML gx:Track timed + LineString/TimeSpan -> estimated; KMZ', () => {
  const k = parseKml(makeKml(saalbach()));
  assert.ok(getStream(k, 'position')!.t.length > 6000);
  assert.ok(getStream(k, 'heart_rate'));
  assert.ok(getStream(k, 'native.snowQuality'));
  const runs = k.events.filter((e) => e.type === 'run');
  const lifts = k.events.filter((e) => e.type === 'lift');
  assert.equal(runs.length, 6);
  assert.equal(lifts.length, 6);
  // LineString samples got times interpolated -> ESTIMATED quality
  assert.ok(getStream(k, 'position')!.quality.some((q) => q === Q.ESTIMATED));
  assert.ok(k.raw.some((r) => r.path.includes('slopes:vertical')));
  const kz = parseKmz(makeKmz(saalbach()));
  assert.equal(kz.events.length, k.events.length);
  assert.ok(kz.raw.some((r) => r.path === 'kmz/files/icon.png'));
});

test('GeoJSON: coordTimes, coordinateProperties, Point events', () => {
  const g = parseGeoJson(makeGeoJson(saalbach()));
  assert.ok(getStream(g, 'position')!.t.length > 6000);
  assert.ok(getStream(g, 'heart_rate'));
  assert.ok(getStream(g, 'native.snowQuality'));
  assert.equal(g.events.filter((e) => e.type === 'run').length, 6);
  assert.ok(g.raw.some((r) => r.path === '$' && r.data.includes('synthetic')));
});

test('Slopes: pipe/no-header (Saalbach) and comma/header (Flachau) variants', () => {
  const s = parseSlopes(makeSlopes(saalbach(), IDENTITY_CLOCK(S_START), 'pipe-noheader'), 'saalbach.slopes');
  assert.equal(s.events.filter((e) => e.type === 'lift').length, 6);
  assert.equal(s.events.filter((e) => e.type === 'run').length, 6);
  const pos = getStream(s, 'position')!;
  assert.ok(pos.t.length > 6000);
  assert.ok(pos.quality.some((q) => q === Q.INVALID)); // negative hAccuracy
  assert.ok(getStream(s, 'native.processed.position'));
  assert.ok(s.raw.some((r) => r.path === 'zip/Thumbnail.png'));
  assert.ok(s.raw.some((r) => r.path.includes('Note')));
  assert.equal((s.meta.activity as Record<string, string>).locationName, 'Saalbach Hinterglemm Leogang Fieberbrunn');
  // event times parsed from "yyyy-MM-dd HH:mm:ss +0100"
  assert.ok(Math.abs(s.events[0]!.startMs - saalbach().actions[0]!.start) < 1000);

  const f = parseSlopes(makeSlopes(flachau(), IDENTITY_CLOCK(F_START), 'comma-header'), 'flachau.slopes');
  assert.equal(f.events.filter((e) => e.type === 'run').length, 5);
  assert.ok(getStream(f, 'native.raw.floor')); // unknown extra column preserved
  assert.ok(Math.abs(getStream(f, 'position')!.values[0]! - 47.34) < 0.05);
});

test('Slopes CSV heuristics: shuffled columns, ISO time, unknown text column', () => {
  const csv = ['47.39|12.64|1000|2026-02-14T08:30:00Z|abc', '47.3901|12.6401|1001|2026-02-14T08:30:01Z|def'].join('\n');
  const a = analyzeCsv(csv);
  assert.equal(a.semantics[3], 'time');
  assert.equal(a.semantics[0], 'lat');
  const zip = writeZip([{ name: 'RawGPS.csv', data: csv }]);
  const s = parseSlopes(zip);
  assert.equal(getStream(s, 'position')!.t.length, 2);
  assert.ok(s.raw.some((r) => r.path === 'raw.csv/4'));
  assert.equal(parseSlopesTime('2026-02-14 09:30:00 +0100'), Date.UTC(2026, 1, 14, 8, 30));
});

test('GPX <fix>none</fix> marks positions invalid (rule 9)', async () => {
  const { parseGpx } = await import('../../src/telemetry/parsers/gpx.ts');
  const { getStream } = await import('../../src/telemetry/model.ts');
  const xml = `<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
    <trkpt lat="47.39" lon="12.64"><ele>1000</ele><time>2026-01-17T08:00:00Z</time><fix>none</fix></trkpt>
    <trkpt lat="47.391" lon="12.641"><ele>1001</ele><time>2026-01-17T08:00:01Z</time><fix>3d</fix></trkpt>
  </trkseg></trk></gpx>`;
  const pos = getStream(parseGpx(xml), 'position')!;
  assert.deepEqual(Array.from(pos.quality), [4, 0]);
});
