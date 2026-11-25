/**
 * Task 1 demo: render the Ski HUD at 1920x1080 and 1080x1920, at 30 and 120 fps.
 * Verifies frame(t=2.0s) is bit-identical across fps, layout stays inside safe area without overlaps,
 * saves PNGs + measures render time. Output -> poc/sample_data/08_widgets_mcp/render/
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { renderFrame, frameRGBA, prepareImages } from '../src/widget/render.ts';
import { frameTime } from '../src/widget/animation.ts';
import { demoTelemetry } from '../src/widget/fixture.ts';
import { skiHud } from '../src/widget/presets.ts';
import { prepareScripts } from '../src/sandbox/runner.ts';
import { rectsOverlap, rectInside, type Rect } from '../src/widget/layout.ts';

const OUT = path.resolve(import.meta.dirname, '../../sample_data/08_widgets_mcp/render');
fs.mkdirSync(OUT, { recursive: true });

const set = skiHud();
const { view } = demoTelemetry();
const images = await prepareImages(set.widgets);
const scripts = await prepareScripts(set.widgets);
const opts = { images, scripts, background: '#2b4a63' };
const sha = (b: Uint8ClampedArray) => createHash('sha256').update(b).digest('hex').slice(0, 16);

const report: Record<string, unknown> = {};
for (const [W, H] of [[1920, 1080], [1080, 1920]] as const) {
  const hashes: Record<string, string> = {};
  for (const fps of [30, 120]) {
    const f = Math.round(2.0 * fps);
    const t = frameTime(f, fps, 1);
    const { canvas, stats } = renderFrame(set.widgets, view, t, W, H, opts);
    hashes[`${fps}fps_f${f}`] = sha(frameRGBA(canvas));
    fs.writeFileSync(path.join(OUT, `hud_${W}x${H}_${fps}fps_t2.0.png`), await canvas.encode('png'));
    if (fps === 30) {
      const sa = { x: 0.05 * W, y: 0.05 * H, w: 0.9 * W, h: 0.9 * H };
      const rects = Object.entries(stats.rects) as [string, Rect][];
      const overlaps: string[] = [];
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (rectsOverlap(rects[i]![1], rects[j]![1])) overlaps.push(`${rects[i]![0]}~${rects[j]![0]}`);
      const outside = rects.filter(([, r]) => !rectInside(r, sa)).map(([k]) => k);
      const gauge = stats.rects.gauge!;
      report[`${W}x${H}_layout`] = { overlaps, outside, gaugeRelMinDim: +(gauge.h / Math.min(W, H)).toFixed(4), gaugePx: [Math.round(gauge.w), Math.round(gauge.h)] };
    }
  }
  report[`${W}x${H}_hashes`] = hashes;
  report[`${W}x${H}_identical_30_vs_120`] = new Set(Object.values(hashes)).size === 1;

  // data-quality showcase frames
  for (const t of [12, 25, 31.5, 42]) {
    const { canvas, stats } = renderFrame(set.widgets, view, t, W, H, opts);
    fs.writeFileSync(path.join(OUT, `hud_${W}x${H}_t${t}.png`), await canvas.encode('png'));
    report[`${W}x${H}_quality_t${t}`] = stats.qualities;
  }
  // timing: 120 frames of 1 s @120 fps (full-frame canvas incl. getImageData)
  const t0 = performance.now();
  for (let f = 0; f < 120; f++) frameRGBA(renderFrame(set.widgets, view, 5 + f / 120, W, H, opts).canvas);
  report[`${W}x${H}_ms_per_frame`] = +((performance.now() - t0) / 120).toFixed(2);
}
report.scriptErrors = Object.fromEntries(scripts.errors);
scripts.dispose();
fs.writeFileSync(path.join(OUT, 'render_report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
