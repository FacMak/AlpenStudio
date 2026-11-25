import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFit } from '../../src/telemetry/fit/decoder.ts';
import { parseSlopes } from '../../src/telemetry/parsers/slopes.ts';
import { decodeGpmf } from '../../src/telemetry/gpmf/decode.ts';
import { makeFenixFit, makeSlopes, makeGpmfGps9, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { estimateSync, speedSeries, applySync, modelError, mapTime } from '../../src/telemetry/sync.ts';
import type { SyncModel } from '../../src/telemetry/model.ts';
import { saalbach, S_START } from './helpers.ts';

const TRUE: SyncModel = { a: 1 + 40e-6, b: 3400, originMs: S_START, method: 'manual' };

test('drift sync: Garmin (+3.4 s, 40 ppm) vs Slopes over a full ski day', () => {
  const truth = saalbach();
  const garmin = parseFit(makeFenixFit(truth, { a: TRUE.a, bMs: TRUE.b, originMs: S_START }), 'skew.fit');
  const slopes = parseSlopes(makeSlopes(truth, IDENTITY_CLOCK(S_START), 'pipe-noheader'));
  const res = estimateSync(speedSeries(slopes)!, speedSeries(garmin)!, { maxOffsetMs: 60000 });
  const g = speedSeries(garmin)!;
  const err = modelError(res.model, TRUE, g.t[0]!, g.t[g.t.length - 1]!);
  assert.equal(res.model.method, 'xcorr+drift');
  assert.ok(Math.abs(res.driftPpm - 40) < 20, `drift ${res.driftPpm} ppm`);
  assert.ok(err < 100, `max model error ${err} ms`);
  // applying the model moves Garmin samples onto the reference clock
  const synced = applySync(garmin, res.model);
  assert.ok(Math.abs(synced.streams[0]!.t[0]! - mapTime(TRUE, garmin.streams[0]!.t[0]!)) < 100);
  assert.notEqual(garmin.streams[0]!.t[0], synced.streams[0]!.t[0]); // original untouched
});

test('offset-only sync of a 4-min GoPro clip against the drifting Garmin', () => {
  const truth = saalbach();
  const start = truth.actions[2]!.start - 20000;
  const gp = decodeGpmf(makeGpmfGps9(truth, { startMs: start, durS: 240, clock: IDENTITY_CLOCK(S_START) })).source;
  const garmin = parseFit(makeFenixFit(truth, { a: TRUE.a, bMs: TRUE.b, originMs: S_START }), 'skew.fit');
  const res = estimateSync(speedSeries(gp)!, speedSeries(garmin)!, { maxOffsetMs: 30000, estimateDrift: false });
  const expectedLag = mapTime(TRUE, start) - start + 0; // lag at clip time (ms)
  assert.ok(Math.abs(res.coarse.lagMs - expectedLag) < 80, `lag ${res.coarse.lagMs} vs ${expectedLag}`);
});

test('manual anchors override automatic estimate', () => {
  const truth = saalbach();
  const garmin = parseFit(makeFenixFit(truth, { a: TRUE.a, bMs: TRUE.b, originMs: S_START }), 'skew.fit');
  const slopes = parseSlopes(makeSlopes(truth, IDENTITY_CLOCK(S_START), 'pipe-noheader'));
  const t1 = S_START + 600000, t2 = S_START + 5400000;
  const toSrc = (tr: number) => (tr - S_START - TRUE.b) / TRUE.a + S_START;
  const anchors = [{ tSrcMs: toSrc(t1), tRefMs: t1, manual: true }, { tSrcMs: toSrc(t2), tRefMs: t2, manual: true }];
  const res = estimateSync(speedSeries(slopes)!, speedSeries(garmin)!, { anchors });
  assert.equal(res.model.method, 'manual');
  assert.ok(modelError(res.model, TRUE, S_START, S_START + 6e6) < 1e-3);
  // single anchor: keeps auto drift, shifts offset
  const one = estimateSync(speedSeries(slopes)!, speedSeries(garmin)!, { anchors: [anchors[0]!] });
  assert.ok(Math.abs(mapTime(one.model, anchors[0]!.tSrcMs) - t1) < 1e-6);
});
