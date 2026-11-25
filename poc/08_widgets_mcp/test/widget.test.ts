import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateWidget, widgetJsonSchema, WidgetDef } from '../src/widget/schema.ts';
import { resolveLayout, rectsOverlap, rectInside } from '../src/widget/layout.ts';
import { evalKeyframes, frameTime } from '../src/widget/animation.ts';
import { sampleBinding, convertUnit } from '../src/widget/data.ts';
import { renderFrame, frameRGBA, prepareImages } from '../src/widget/render.ts';
import { demoTelemetry } from '../src/widget/fixture.ts';
import { skiHud } from '../src/widget/presets.ts';
import { prepareScripts } from '../src/sandbox/runner.ts';

const hash = (b: Uint8ClampedArray) => createHash('sha256').update(b).digest('hex');

test('schema: valid widget gets defaults, invalid rejected with paths, JSON schema exported', () => {
  const ok = validateWidget({ schemaVersion: 1, name: 'g', type: 'speed_gauge', layout: { anchor: 'center', x: 0.5, y: 0.5, size: 0.3 } });
  assert.ok(ok.ok && ok.value.type === 'speed_gauge' && ok.value.props.max === 100 && ok.value.layout.safeArea.left === 0.05);
  const bad = validateWidget({ schemaVersion: 2, name: '', type: 'digital', layout: { anchor: 'x', x: -1, y: 0, size: 5 }, evil: 1 });
  assert.ok(!bad.ok && bad.errors.length >= 4);
  const js = widgetJsonSchema();
  assert.ok(JSON.stringify(js).includes('speed_gauge'));
});

test('layout: same set fits 16:9 and 9:16 without overlap, inside safe area, size relative to short edge', () => {
  const set = skiHud();
  for (const [W, H] of [[1920, 1080], [1080, 1920], [3840, 2160], [2160, 3840]] as const) {
    const sa = { x: 0.05 * W, y: 0.05 * H, w: 0.9 * W, h: 0.9 * H };
    const rects = set.widgets.map((w) => resolveLayout(w.layout, W, H));
    rects.forEach((r) => assert.ok(rectInside(r, sa), `${W}x${H} inside`));
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) assert.ok(!rectsOverlap(rects[i]!, rects[j]!), `${W}x${H} ${set.widgets[i]!.id}~${set.widgets[j]!.id}`);
    assert.ok(Math.abs(rects[0]!.h / Math.min(W, H) - 0.34) < 1e-9);
  }
});

test('layout: clamp shifts then shrinks uniformly (aspect preserved)', () => {
  const r = resolveLayout(WidgetDef.parse({ schemaVersion: 1, name: 't', type: 'progress', layout: { anchor: 'center', x: 1, y: 0.5, size: 0.1, aspect: 30 } }).layout, 1080, 1920);
  assert.ok(Math.abs(r.w / r.h - 30) < 1e-9);
  assert.ok(r.w <= 1080 * 0.9 + 1e-6 && r.x >= 54 - 1e-6);
});

test('animation: time in seconds, easing, frame time with rational fps', () => {
  const a = { property: 'opacity' as const, keyframes: [{ t: 0, v: 0, ease: 'linear' as const }, { t: 1, v: 1, ease: 'linear' as const }] };
  assert.equal(evalKeyframes(a, 0.5), 0.5);
  assert.equal(frameTime(60, 30), 2);
  assert.equal(frameTime(240, 120), 2);
  assert.equal(frameTime(120, 60000, 1001), frameTime(60, 30000, 1001));
});

test('data: units, interpolated/fallback/missing/estimated qualities surface', () => {
  const { view } = demoTelemetry();
  assert.ok(Math.abs(convertUnit(10, 'm/s', 'km/h') - 36) < 1e-9);
  const b = (stream: string) => ({ stream, component: 0, smoothingS: 0, decimals: 0, prefix: '', suffix: '', maxGapS: 2, unit: undefined });
  assert.equal(sampleBinding(view, b('speed'), 5).quality, 'measured');
  assert.equal(sampleBinding(view, b('speed'), 12).quality, 'interpolated');
  assert.equal(sampleBinding(view, b('speed'), 31.5).value, null);
  assert.equal(sampleBinding(view, b('speed'), 31.5).quality, 'missing');
  const hr = sampleBinding(view, b('heart_rate'), 30);
  assert.equal(hr.quality, 'fallback');
  assert.equal(hr.origin, 'garmin');
  assert.equal(sampleBinding(view, b('altitude'), 42).quality, 'estimated');
  assert.equal(sampleBinding(view, b('nonexistent'), 1).quality, 'missing');
});

test('render: frame at t=2.0 s bit-identical at 30/60/120 fps; deterministic incl. script widget', async () => {
  const set = skiHud();
  const { view } = demoTelemetry();
  const images = await prepareImages(set.widgets);
  const scripts = await prepareScripts(set.widgets);
  try {
    for (const [W, H] of [[960, 540], [540, 960]] as const) {
      const hs = [30, 60, 120].map((fps) => hash(frameRGBA(renderFrame(set.widgets, view, frameTime(2 * fps, fps), W, H, { images, scripts }).canvas)));
      assert.equal(new Set(hs).size, 1, `${W}x${H}`);
    }
    // a different time must differ (sanity)
    const a = hash(frameRGBA(renderFrame(set.widgets, view, 2, 960, 540, { images, scripts }).canvas));
    const b = hash(frameRGBA(renderFrame(set.widgets, view, 2 + 1 / 120, 960, 540, { images, scripts }).canvas));
    assert.notEqual(a, b);
    assert.equal(scripts.errors.size, 0);
  } finally { scripts.dispose(); }
});
