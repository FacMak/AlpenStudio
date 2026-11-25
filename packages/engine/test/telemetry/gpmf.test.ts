import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { parseKlv, expandTypeString, parseGpmfUtc, decodeKlv } from '../../src/telemetry/gpmf/klv.ts';
import { decodeGpmf, parseGoProMp4 } from '../../src/telemetry/gpmf/decode.ts';
import { makeGpmfGps9, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { sampleAt } from '../../src/telemetry/synth/skiday.ts';
import { getStream, component, Q } from '../../src/telemetry/model.ts';
import { haversine } from '../../src/telemetry/parsers/common.ts';
import { saalbach, S_START, REAL_MP4, REAL_SMALL } from './helpers.ts';

test('KLV basics: type expansion, UTC parsing, padding', () => {
  assert.deepEqual(expandTypeString('f[3]Ll'), ['f', 'f', 'f', 'L', 'l']);
  assert.equal(parseGpmfUtc('240204135112.199'), Date.UTC(2024, 1, 4, 13, 51, 12, 199));
  const b = Buffer.alloc(16);
  b.write('TEST', 0, 'latin1');
  b.write('s', 4, 'latin1');
  b[5] = 2;
  b.writeUInt16BE(3, 6);
  b.writeInt16BE(-5, 8);
  b.writeInt16BE(7, 10);
  b.writeInt16BE(9, 12);
  const [k] = parseKlv(b);
  assert.equal(k!.key, 'TEST');
  const v = decodeKlv(k!);
  assert.equal(v.kind, 'numeric');
  assert.deepEqual(v.kind === 'numeric' && v.rows, [[-5], [7], [9]]);
});

test('synthetic HERO13 GPS9: per-sample UTC, fix flags, unknown streams preserved', () => {
  const truth = saalbach();
  const start = truth.actions[1]!.start - 30000;
  const gapA = truth.actions[1]!.start + 60000, gapB = gapA + 35000;
  const pls = makeGpmfGps9(truth, { startMs: start, durS: 240, clock: IDENTITY_CLOCK(S_START), gaps: [[gapA, gapB]] });
  const r = decodeGpmf(pls, { fileName: 'synthetic' });
  assert.equal(r.accounting.failedLeaves, 0);
  assert.equal(r.timing.utcMethod, 'GPS9');
  assert.equal(r.source.device.model, 'HERO13 Black');
  const pos = getStream(r.source, 'position')!;
  assert.equal(pos.t.length, 2400);
  // time of GPS9 samples = true UTC; positions match truth within noise
  let maxErr = 0;
  for (let i = 0; i < pos.t.length; i += 37) {
    if (pos.quality[i] !== Q.MEASURED) continue;
    const d = haversine(pos.values[i * 3]!, pos.values[i * 3 + 1]!, sampleAt(truth, truth.lat, pos.t[i]!), sampleAt(truth, truth.lon, pos.t[i]!));
    maxErr = Math.max(maxErr, d);
  }
  assert.ok(maxErr < 8, `position error ${maxErr} m`);
  // gap samples flagged invalid
  const inGap = [...pos.t].map((t, i) => ({ t, q: pos.quality[i] })).filter((x) => x.t >= gapA + 200 && x.t < gapB - 200);
  assert.ok(inGap.length > 300 && inGap.every((x) => x.q === Q.INVALID));
  // ACCL with ORIN components + temperature; unknown numeric stream; unknown complex kept raw
  const accl = getStream(r.source, 'accl')!;
  assert.deepEqual(accl.components, ['Z', 'X', 'Y']);
  assert.ok(Math.abs(component(accl, 0).reduce((a, b) => a + b, 0) / accl.t.length - 9.81) < 0.1);
  assert.ok(getStream(r.source, 'temperature'));
  const zz = getStream(r.source, 'native.ZZTP')!;
  assert.equal(zz.values[0], 1.5);
  assert.ok(r.source.raw.some((x) => x.path.endsWith('/XCPX') && x.meta?.typeStr === 'Ff'));
  // descriptor change-only raw records (STNM etc.) exist once per stream
  assert.equal(r.source.raw.filter((x) => x.path.endsWith('STRM[1/GPS9]/STNM')).length, 1);
});

test('real GoPro clip (if present): HERO10, GPS5, IMU, timing', { skip: !existsSync(REAL_MP4) }, () => {
  const r = parseGoProMp4(REAL_MP4);
  assert.equal(r.source.device.model, 'HERO10 Black');
  assert.equal(r.accounting.failedLeaves, 0);
  const pos = getStream(r.source, 'position')!;
  assert.equal(pos.t.length, 1814);
  assert.ok(Math.abs(pos.sampleRate - 10) < 0.1);
  const accl = getStream(r.source, 'accl')!;
  assert.ok(accl.sampleRate > 190 && accl.sampleRate < 205);
  assert.equal(r.timing.method, 'STMP');
  assert.equal(r.timing.utcMethod, 'GPSU-nofix');
  assert.ok(r.timing.utcOffsetSpreadMs! < 100);
  // clip starts 2024-02-04 ~13:51 UTC
  assert.ok(Math.abs(pos.t[0]! - Date.UTC(2024, 1, 4, 13, 51, 13)) < 5000);
});

test('real small gps.mp4 (if present): GPMF-only track, MP4 timing', { skip: !existsSync(REAL_SMALL) }, () => {
  const r = parseGoProMp4(REAL_SMALL);
  assert.equal(r.timing.method, 'MP4');
  assert.equal(r.timing.utcMethod, 'GPSU');
  assert.equal(getStream(r.source, 'position')!.t.length, 1116);
});
