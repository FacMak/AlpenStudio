import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFit, parseFit } from '../../src/telemetry/fit/decoder.ts';
import { FitEncoder } from '../../src/telemetry/fit/encoder.ts';
import { BASE } from '../../src/telemetry/fit/profile.ts';
import { makeFenixFit, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { sampleAt } from '../../src/telemetry/synth/skiday.ts';
import { getStream } from '../../src/telemetry/model.ts';
import { haversine } from '../../src/telemetry/parsers/common.ts';
import { saalbach, S_START } from './helpers.ts';

test('FIT round trip: Fenix-8-like activity with dev fields, unknown field/message, compressed timestamps', () => {
  const truth = saalbach();
  const buf = makeFenixFit(truth, IDENTITY_CLOCK(S_START), 7, 5);
  const dec = decodeFit(buf);
  assert.equal(dec.crcOk, true);
  assert.equal(dec.header.headerCrcOk, true);
  const src = parseFit(buf, 'fenix.fit');
  assert.equal(src.device.manufacturer, 'garmin');
  assert.equal(src.meta.sport, 'alpine_skiing');
  const pos = getStream(src, 'position')!;
  const nRec = dec.messages.filter((m) => m.global === 20).length;
  assert.equal(pos.t.length, nRec);
  // 1 Hz incl. compressed-timestamp records
  for (let i = 1; i < pos.t.length; i++) assert.equal(pos.t[i]! - pos.t[i - 1]!, 1000);
  let maxD = 0;
  for (let i = 0; i < pos.t.length; i += 50) maxD = Math.max(maxD, haversine(pos.values[i * 3]!, pos.values[i * 3 + 1]!, sampleAt(truth, truth.lat, pos.t[i]!), sampleAt(truth, truth.lon, pos.t[i]!)));
  assert.ok(maxD < 15, `pos err ${maxD}`);
  // developer fields -> streams with names/units from field_description
  const flow = getStream(src, 'dev.ski_flow')!;
  assert.equal(flow.units[0], 'score');
  assert.equal(getStream(src, 'dev.snow_temp')!.values[0], -4.5); // scale 10
  // unknown record field 107 kept (native stream + raw)
  assert.ok(getStream(src, 'native.record.field_107'));
  assert.ok(src.raw.some((r) => r.path.includes('field_107')));
  // unknown message 312 (split, big endian) preserved raw
  const splits = src.raw.filter((r) => r.path.startsWith('mesg_312'));
  assert.equal(splits.length, truth.actions.length);
  // laps & session as events
  assert.equal(src.events.filter((e) => e.type === 'lap').length, truth.actions.filter((a) => a.type === 'Run').length);
  assert.equal(src.events.filter((e) => e.type === 'session').length, 1);
});

test('FIT CRC detects corruption', () => {
  const buf = makeFenixFit(saalbach(), IDENTITY_CLOCK(S_START));
  const bad = Buffer.from(buf);
  bad[5000] = bad[5000]! ^ 0xff;
  assert.equal(decodeFit(bad).crcOk, false);
});

test('FIT encoder: invalid values decode as null, big-endian + strings', () => {
  const e = new FitEncoder();
  e.write(0, [{ num: 0, type: BASE.enum, value: 4 }, { num: 8, type: BASE.string, value: 'fēnix 8', size: 20 }]);
  e.write(20, [{ num: 253, type: BASE.uint32, value: 1000000000 }, { num: 3, type: BASE.uint8, value: undefined }, { num: 6, type: BASE.uint16, value: 12345 }], [], { bigEndian: true });
  const d = decodeFit(e.finish());
  assert.ok(d.crcOk);
  assert.equal(d.messages[0]!.fields[1]!.raw, 'fēnix 8');
  const rec = d.messages[1]!;
  assert.equal(rec.fields.find((f) => f.num === 3)!.raw, null);
  assert.equal(rec.fields.find((f) => f.num === 6)!.value, 12.345);
});
