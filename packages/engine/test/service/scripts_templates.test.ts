import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createSandbox, ScriptHost, SandboxError, SCRIPT_EXAMPLE } from '../../src/widgets/sandbox.ts';
import { renderFrameRGBA } from '../../src/render/widgetRender.ts';
import { TelemetryDataProvider } from '../../src/widgets/data.ts';
import { generateSkiDay, RESORTS } from '../../src/telemetry/synth/skiday.ts';
import { makeFenixFit, IDENTITY_CLOCK } from '../../src/telemetry/synth/generators.ts';
import { parseFit } from '../../src/telemetry/fit/decoder.ts';
import { validateWidgetDefinition, type WidgetDefinition } from '../../src/widgets/model.ts';
import { importTemplateBuffer, importTemplateFile } from '../../src/widgets/templates/import.ts';

const start = Date.UTC(2026, 0, 17, 8, 30);
const truth = generateSkiDay({ resort: RESORTS.saalbach!, startMs: start, runs: 1, rateHz: 10, seed: 5 });
const prov = new TelemetryDataProvider([parseFit(makeFenixFit(truth, IDENTITY_CLOCK(start), 7), 'a.fit')]);
const tRun = truth.actions.find((a) => a.type === 'Run')!.start + 30_000;
const scriptDef = (code: string): WidgetDefinition => ({ version: 1, type: 'script', layout: { x: 0.05, y: 0.05, w: 0.4, h: 0.15, anchor: 'tl' }, script: { code } });
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function expectErr(code: string, kind: SandboxError['kind'] | 'any', fn = 'frame') {
  try {
    const sb = await createSandbox(code, { timeoutMs: 50, memoryBytes: 8 << 20, initTimeoutMs: 200 });
    try { sb.frame({}, 0, 100, 50); } finally { sb.dispose(); }
  } catch (e) {
    assert.ok(e instanceof SandboxError, `${fn}: expected SandboxError, got ${e}`);
    if (kind !== 'any') assert.equal((e as SandboxError).kind, kind, (e as Error).message);
    return (e as Error).message;
  }
  assert.fail(`no error for: ${code.slice(0, 60)}`);
}

test('script widget renders through QuickJS sandbox, deterministic', async () => {
  const def = scriptDef(SCRIPT_EXAMPLE);
  assert.equal(validateWidgetDefinition(def).ok, true);
  const host = await ScriptHost.prepare([def]);
  const a = renderFrameRGBA([def], 640, 360, prov, tRun, 1, host);
  const b = renderFrameRGBA([def], 640, 360, prov, tRun, 1, host);
  assert.equal(sha(a), sha(b));
  let opaque = 0;
  for (let i = 3; i < a.length; i += 4) if (a[i]! > 0) opaque++;
  assert.ok(opaque > 5000, `drawn pixels ${opaque}`);
  host.dispose();
});

test('sandbox blocks escapes, loops, memory bombs and invalid draw ops', async () => {
  await expectErr("function draw(){ const p = this.constructor.constructor('return process')(); p.exit(1); }", 'any');
  await expectErr('function draw(){ require("fs").readFileSync("C:/Windows/win.ini"); }', 'script');
  await expectErr('function draw(){ fetch("http://example.com"); }', 'script');
  await expectErr('function draw(){ while(true){} }', 'timeout');
  await expectErr('function draw(){ const a=[]; for(;;) a.push(new Array(1e5).fill(1)); }', 'any');
  await expectErr('function draw(ctx){ ctx.drawImage(1,2,3); }', 'script');
  const m = await expectErr("function draw(ctx){ ctx.fillStyle = 'url(javascript:alert(1))'; }", 'output');
  assert.match(m, /bad color/);
  await expectErr('while(true){}', 'timeout', 'init');
});

test('script error is rendered visibly instead of silently', async () => {
  const def = scriptDef('function draw(){ throw new Error("kaputt"); }');
  const host = await ScriptHost.prepare([def]);
  const px = renderFrameRGBA([def], 640, 360, prov, tRun, 0, host);
  let red = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i]! > 200 && px[i + 1]! < 120 && px[i + 3]! > 0) red++;
  assert.ok(red > 50, `error marker pixels ${red}`);
  host.dispose();
});

test('Telemetry Overlay pattern import (synthetic) → validated widgets + fidelity report', () => {
  const pattern = {
    version: '1.11.7', project: { colors: { text: [255, 255, 255], gauge: [230, 60, 46], back: [0, 0, 0] } },
    gauges: [
      { id: 'g1', type: 'Speedometer', interpretation: { values: ['2D Speed'], smoothing: 1 }, visual: { name: 'Tacho', position: [0.15, 0.8], size: 3, units: { unit: 'km/h' }, shape: { coverage: 200, angle: 0 }, max: { set: true, value: 90 } } },
      { id: 'g2', type: 'GPS Path', visual: { name: 'Karte', position: [0.85, 0.8], size: 3 } },
      { id: 'g3', type: 'Weird Thing', visual: { name: 'X' } },
    ],
  };
  const r = importTemplateBuffer(Buffer.from(JSON.stringify(pattern)), 'test.toptrn');
  assert.equal(r.widgets.length, 2);
  const g = r.widgets.find((w) => w.definition.type === 'speedometer')!;
  assert.equal(g.definition.binding?.max, 90);
  assert.equal(g.definition.binding?.unit, 'km/h');
  assert.ok(r.notImported.some((n) => /Weird Thing/.test(n)));
  for (const w of r.widgets) assert.equal(validateWidgetDefinition(w.definition).ok, true);
});

const REAL_AEP = 'D:/Creative/Adobe/Adobe Vorlagen/Angabe_GTEtemplatesAELite_Gopro Geschwindogkeit_AME';
const REAL_TO = 'F:/gopro alt/GX010021 pattern.toptrn';

test('real After Effects template (read-only, skipped if absent)', (t) => {
  const f = fs.existsSync(REAL_AEP) ? fs.readdirSync(REAL_AEP).find((x) => x.endsWith('.aep')) : undefined;
  if (!f) { t.skip('no real .aep'); return; }
  const r = importTemplateFile(`${REAL_AEP}/${f}`);
  const g = r.widgets.find((w) => w.definition.type === 'speedometer');
  assert.ok(g, JSON.stringify(r.notImported));
  assert.equal(g.definition.binding?.max, 80);
  assert.ok(r.notImported.length > 0 && r.approximated.length > 0);
});

test('real Telemetry Overlay pattern (read-only, skipped if absent)', (t) => {
  if (!fs.existsSync(REAL_TO)) { t.skip('no real .toptrn'); return; }
  const r = importTemplateFile(REAL_TO);
  assert.ok(r.widgets.some((w) => w.definition.type === 'speedometer'));
  assert.ok(r.widgets.some((w) => w.definition.type === 'minimap'));
});
