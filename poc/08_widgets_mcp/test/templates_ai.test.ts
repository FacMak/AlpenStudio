import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { toptrnToWidgets } from '../src/templates/toptrn.ts';
import { inspectAep, aepToWidgets } from '../src/templates/aep.ts';
import { parseRifx } from '../src/templates/rifx.ts';
import { validateWidget } from '../src/widget/schema.ts';
import { draftToWidget, WidgetDraft, generateWidget } from '../src/ai/generate.ts';

const TOPTRN = 'F:/gopro alt/GX010021 pattern.toptrn';
const AEP = 'D:/Creative/Adobe/Adobe Vorlagen/Angabe_GTEtemplatesAELite_Gopro Geschwindogkeit_AME/tmpAEtoAMEProject-links unten.aep';

test('toptrn: synthetic pattern maps speedometer + path, unknown gauge reported', () => {
  const p = { version: '1.11.7', project: { colors: { gauge: [172, 57, 49], text: [255, 255, 255], back: [0, 0, 0] } }, gauges: [
    { id: 'Speedometer', type: 'Speedometer', interpretation: { values: ['2D Speed'] }, visual: { position: [0.1, 0.9], size: 2.5, units: { unit: 'km/h' }, shape: { coverage: 200, angle: 0 }, labels: { number: 6 }, max: { set: true, value: 120 } } },
    { id: 'Weird', type: 'Compass Rose 3D', visual: {} },
  ] };
  const r = toptrnToWidgets(JSON.stringify(p), 'x.toptrn');
  assert.equal(r.widgets.length, 1);
  const v = validateWidget(r.widgets[0]);
  assert.ok(v.ok && v.value.type === 'speed_gauge' && v.value.props.max === 120 && v.value.style.accent === '#ac3931');
  assert.ok(r.notImported.some((n) => n.includes('Compass Rose 3D')));
});

test('toptrn: real pattern file (if present) imports and validates', { skip: !fs.existsSync(TOPTRN) }, () => {
  const r = toptrnToWidgets(fs.readFileSync(TOPTRN, 'utf8'), 'real.toptrn');
  assert.ok(r.widgets.length >= 1);
  r.widgets.forEach((w) => assert.ok(validateWidget(w).ok));
});

test('rifx: rejects non-RIFX', () => { assert.throws(() => parseRifx(Buffer.from('RIFF0000'))); });

test('aep: real GTE speed template (if present) -> speed_gauge with controls', { skip: !fs.existsSync(AEP) }, () => {
  const ins = inspectAep(fs.readFileSync(AEP));
  assert.ok(ins.comps.some((c) => c.name === 'SPEED' && c.width === 1920));
  assert.ok(ins.effects.some((e) => e.name === 'Maximum Speed' && e.values[0] === 80));
  const r = aepToWidgets(ins, 'links unten.aep');
  const v = validateWidget(r.widgets[0]);
  assert.ok(v.ok && v.value.type === 'speed_gauge' && v.value.props.max === 80 && v.value.binding?.stream === 'speed3d');
  assert.ok(r.notImported.length > 0);
});

test('ai: draft -> widget mapping always validates', () => {
  for (const type of ['speed_gauge', 'digital', 'altitude_graph', 'minimap', 'gforce', 'heart_rate', 'text', 'progress'] as const) {
    const d = WidgetDraft.parse({ name: 'x', type, stream: 'speed', unit: 'km/h', decimals: 0, label: 'L', position: 'bottom-right', size: 'large', color: '#ffffff', accent: '#ff0000', background: '#00000080', gaugeMax: 99999, animation: 'slide-in' });
    const v = validateWidget(draftToWidget(d));
    assert.ok(v.ok, `${type}: ${!v.ok && v.errors.join(';')}`);
  }
});

test('ai: live Ollama generation (TELEMYRA_AI_LIVE=1)', { skip: process.env.TELEMYRA_AI_LIVE !== '1' }, async () => {
  const r = await generateWidget({ prompt: 'small digital speed display top center in km/h', model: process.env.TELEMYRA_AI_MODEL ?? 'qwen3:4b', keepAlive: 0 });
  assert.ok(r.ok, JSON.stringify(r.errors));
});
