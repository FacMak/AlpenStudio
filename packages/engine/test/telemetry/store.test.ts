import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFit } from '../../src/telemetry/fit/decoder.ts';
import { decodeGpmf } from '../../src/telemetry/gpmf/decode.ts';
import { parseSlopes } from '../../src/telemetry/parsers/slopes.ts';
import { makeFenixFit, makeGpmfGps9, makeSlopes, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { writeTlmy, readTlmy, writeJson, readJson, compareSources, type Codec } from '../../src/telemetry/store.ts';
import { resolveMetric } from '../../src/telemetry/fallback.ts';
import { saalbach, S_START } from './helpers.ts';

test('.tlmy round trip is bit-exact for all codecs (incl. NaN, raw, events, merged origin)', () => {
  const truth = saalbach();
  const gp = decodeGpmf(makeGpmfGps9(truth, { startMs: truth.actions[1]!.start, durS: 60, clock: IDENTITY_CLOCK(S_START), gaps: [[truth.actions[1]!.start + 10000, truth.actions[1]!.start + 20000]] }), { rawMode: 'full' }).source;
  const fit = parseFit(makeFenixFit(truth, IDENTITY_CLOCK(S_START)));
  const sl = parseSlopes(makeSlopes(truth, IDENTITY_CLOCK(S_START), 'comma-header'));
  const merged = resolveMetric([gp, fit], 'speed', ['gopro', 'garmin']).merged;
  fit.streams.push(merged); // contains origin + NaN-free; add NaN explicitly:
  fit.streams[0]!.values[1] = NaN;
  for (const src of [gp, fit, sl]) {
    for (const c of ['none', 'zstd', 'shuffle+zstd'] as Codec[]) {
      const back = readTlmy(writeTlmy(src, c));
      const cmp = compareSources(src, back);
      assert.ok(cmp.equal, `${src.kind}/${c}: ${cmp.diffs.join('; ')}`);
    }
    const j = compareSources(src, readJson(writeJson(src)));
    assert.ok(j.equal, `json ${src.kind}: ${j.diffs.join('; ')}`);
  }
});
