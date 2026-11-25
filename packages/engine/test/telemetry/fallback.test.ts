import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFit } from '../../src/telemetry/fit/decoder.ts';
import { parseSlopes } from '../../src/telemetry/parsers/slopes.ts';
import { decodeGpmf } from '../../src/telemetry/gpmf/decode.ts';
import { makeFenixFit, makeSlopes, makeGpmfGps9, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { resolveMetric } from '../../src/telemetry/fallback.ts';
import { Q } from '../../src/telemetry/model.ts';
import { saalbach, S_START } from './helpers.ts';

function setup() {
  const truth = saalbach();
  const start = truth.actions[1]!.start - 30000;
  const gapA = truth.actions[1]!.start + 60000, gapB = gapA + 35000;
  const gopro = decodeGpmf(makeGpmfGps9(truth, { startMs: start, durS: 240, clock: IDENTITY_CLOCK(S_START), gaps: [[gapA, gapB]] })).source;
  const garmin = parseFit(makeFenixFit(truth, IDENTITY_CLOCK(S_START)), 'fenix.fit');
  const slopes = parseSlopes(makeSlopes(truth, IDENTITY_CLOCK(S_START), 'pipe-noheader'));
  return { truth, gopro, garmin, slopes, gapA, gapB, start };
}

test('"GoPro verwenden": GPS gap falls back to Garmin with notification + comparison', () => {
  const { gopro, garmin, slopes, gapA, gapB } = setup();
  const r = resolveMetric([slopes, garmin, gopro], 'speed', ['gopro', 'garmin', 'slopes'], { minNotifyMs: 1000 });
  assert.equal(r.notifications.length, 1);
  const n = r.notifications[0]!;
  assert.equal(n.reason, 'no-fix');
  assert.equal(n.usedKind, 'garmin');
  assert.ok(Math.abs(n.startMs - gapA) < 300 && Math.abs(n.endMs - gapB) < 300, `${n.startMs - gapA} ${n.endMs - gapB}`);
  assert.match(n.message, /GoPro.*kein GPS-Fix.*Garmin/);
  // samples in the gap flagged FALLBACK with origin = garmin
  const gi = r.merged.origins!.indexOf(garmin.id);
  const mid = Math.round((gapA + 15000 - r.merged.t[0]!) / 100);
  assert.equal(r.merged.quality[mid], Q.FALLBACK);
  assert.equal(r.merged.origin![mid], gi);
  // comparison: side by side, deltas & coverage
  const cov = Object.fromEntries(r.comparison.series.map((s) => [s.kind, s.coverage]));
  assert.ok(cov.gopro! > 0.8 && cov.gopro! < 0.9, `gopro coverage ${cov.gopro}`);
  assert.ok(cov.garmin! > 0.99);
  const gg = r.comparison.pairs.find((p) => (p.a === gopro.id && p.b === garmin.id) || (p.b === gopro.id && p.a === garmin.id))!;
  assert.ok(gg.rms < 0.6, `rms ${gg.rms}`);
  assert.equal(r.comparison.intervals.length, 1);
  assert.ok(r.comparison.intervals[0]!.coverage[garmin.id]! > 0.99);
  assert.ok(r.comparison.intervals[0]!.coverage[gopro.id]! < 0.05);
});

test('position fallback + user override chooses Slopes for the gap', () => {
  const { gopro, garmin, slopes, gapA, gapB } = setup();
  const r = resolveMetric([gopro, garmin, slopes], 'position', ['gopro', 'garmin', 'slopes'], { overrides: [{ startMs: gapA, endMs: gapB, sourceId: slopes.id }], minNotifyMs: 1000 });
  const si = r.merged.origins!.indexOf(slopes.id);
  const mid = Math.round((gapA + 15000 - r.merged.t[0]!) / 100);
  assert.equal(r.merged.origin![mid], si);
  assert.equal(r.notifications[0]!.usedKind, 'slopes');
  const pr = r.comparison.pairs.find((p) => p.a === gopro.id && p.b === garmin.id)!;
  assert.ok(pr.meanAbs < 6, `position mean distance ${pr.meanAbs} m`);
  assert.ok(r.usage[gopro.id]! > 0.8);
});

test('no fallback source -> notification without replacement, values NaN/INVALID', () => {
  const { gopro } = setup();
  const r = resolveMetric([gopro], 'speed', ['gopro'], { minNotifyMs: 1000 });
  assert.equal(r.notifications.length, 1);
  assert.equal(r.notifications[0]!.usedKind, null);
  assert.ok(r.merged.quality.some((q) => q === Q.INVALID));
});
