import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { generateSkiDay, RESORTS } from '../../src/telemetry/synth/skiday.ts';
import { makeFenixFit, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { parseFit } from '../../src/telemetry/fit/decoder.ts';
import { TelemetryDataProvider } from '../../src/widgets/data.ts';
import { renderFramePNG, renderFrameRGBA } from '../../src/render/widgetRender.ts';
import { presetWidgets, validateWidgetDefinition, resolveLayout, animValue, type WidgetDefinition } from '../../src/widgets/model.ts';

const start = Date.UTC(2026, 0, 17, 8, 30);
const truth = generateSkiDay({ resort: RESORTS.saalbach!, startMs: start, runs: 2, rateHz: 10, seed: 3 });
const src = parseFit(makeFenixFit(truth, IDENTITY_CLOCK(start), 7), 'a.fit');
const prov = new TelemetryDataProvider([src]);
const defs = presetWidgets().map((p) => p.definition);
const run = truth.actions.find((a) => a.type === 'Run')!;
const t = run.start + 60_000;

test('presets validate; invalid definitions are rejected', () => {
  for (const d of defs) assert.equal(validateWidgetDefinition(d).ok, true, JSON.stringify(validateWidgetDefinition(d)));
  const bad = validateWidgetDefinition({ version: 1, type: 'digital', layout: { x: 2, y: 0, w: 0, h: 0.1, anchor: 'zz' } });
  assert.equal(bad.ok, false);
});

test('data provider returns speed/altitude/hr in run', () => {
  const v = prov.value('speed', t)!;
  assert.ok(v && v.v > 1, `speed ${JSON.stringify(v)}`);
  assert.ok(prov.value('altitude', t)!.v > 900);
  assert.ok(prov.value('heart_rate', t)!.v > 60);
  assert.equal(prov.value('speed', start - 3600_000), null);
});

test('frame at t=2.0 s identical at 30 and 120 fps (time-based)', () => {
  const at30 = renderFrameRGBA(defs, 640, 360, prov, t + 2000, (60 * 1) / 30);
  const at120 = renderFrameRGBA(defs, 640, 360, prov, t + 2000, (240 * 1) / 120);
  assert.equal(createHash('sha256').update(at30).digest('hex'), createHash('sha256').update(at120).digest('hex'));
});

test('layout scales 16:9 ↔ 9:16 and stays inside frame', () => {
  for (const d of defs) for (const [W, H] of [[1920, 1080], [1080, 1920]] as const) {
    const r = resolveLayout(d, W, H);
    assert.ok(r.x >= -1 && r.y >= -1 && r.x + r.w <= W + 1 && r.y + r.h <= H + 1, `${d.type} ${W}x${H} ${JSON.stringify(r)}`);
  }
  const out = path.join(os.tmpdir(), 'alpenstudio-widgets');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'landscape.png'), renderFramePNG(defs, 1920, 1080, prov, t, 0));
  fs.writeFileSync(path.join(out, 'portrait.png'), renderFramePNG(defs, 1080, 1920, prov, t, 0));
});

test('keyframe animation is in seconds', () => {
  const d: WidgetDefinition = { ...defs[0]!, animations: [{ property: 'opacity', keyframes: [{ t: 0, value: 0 }, { t: 1, value: 1 }] }] };
  assert.equal(animValue(d, 'opacity', 0.5, 1), 0.5);
  assert.equal(animValue(d, 'opacity', 5, 1), 1);
});
