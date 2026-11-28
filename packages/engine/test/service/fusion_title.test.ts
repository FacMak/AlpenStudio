import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFusionSpeedTitle, speedSeries } from '../../src/hosts/fusionTitle.ts';
import { TelemetryDataProvider } from '../../src/widgets/data.ts';
import { generateSkiDay, RESORTS } from '../../src/telemetry/synth/skiday.ts';
import { makeFenixFit, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { parseFit } from '../../src/telemetry/fit/decoder.ts';

test('Resolve Fusion title: single Text+ template, embedded series, missing data as "--"', () => {
  const start = Date.UTC(2026, 0, 17, 8, 30);
  const truth = generateSkiDay({ resort: RESORTS.saalbach!, startMs: start, runs: 1, rateHz: 10, seed: 9 });
  const prov = new TelemetryDataProvider([parseFit(makeFenixFit(truth, IDENTITY_CLOCK(start), 7), 'a.fit')]);
  const t0 = truth.actions.find((a) => a.type === 'Run')!.start;
  const s = speedSeries(prov, { name: 'x', startUtcMs: t0 - 2000_000_000, endUtcMs: t0 - 2000_000_000 + 2000 });
  assert.ok(s.every((v) => v === -1), 'no telemetry outside recording → all missing');
  const ok = speedSeries(prov, { name: 'x', startUtcMs: t0 + 20_000, endUtcMs: t0 + 24_000 });
  assert.equal(ok.length, 40);
  assert.ok(ok.every((v) => v > 0 && v < 150));
  const setting = makeFusionSpeedTitle([12.4, -1, 30], { name: 'Test "Q"', startUtcMs: 0, endUtcMs: 300 });
  assert.match(setting, /Template = TextPlus \{/);
  assert.doesNotMatch(setting, /MacroOperator/);
  assert.match(setting, /local s=\{12\.4,-1,30\}/);
  assert.match(setting, /SPEED -- km\/h/);
  assert.match(setting, /StyledText = Input \{ Expression = ":/);
});
