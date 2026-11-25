/**
 * Task 4: local AI text/image -> widget (Ollama, offline) + render-pause with VRAM release.
 * Uses the PoC-2 broker unchanged (protocol compatibility). Output -> sample_data/08_widgets_mcp/ai/
 *   node scripts/ai_demo.ts [model] [--quick]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
// @ts-expect-error untyped PoC-2 module (reused as-is)
import { startBroker } from '../../02_render_bench/scripts/ai_pause/broker.mjs';
import { AiWidgetService } from '../src/ai/pause.ts';
import { generateWidget, gpuMemUsedMiB, loadedModels, unloadModel } from '../src/ai/generate.ts';
import { renderFrame } from '../src/widget/render.ts';
import { demoTelemetry } from '../src/widget/fixture.ts';

const OUT = path.resolve(import.meta.dirname, '../../sample_data/08_widgets_mcp/ai');
fs.mkdirSync(OUT, { recursive: true });
const MODEL = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'gemma4:12b';
const QUICK = process.argv.includes('--quick');
const PORT = 47821;
const report: Record<string, unknown> = { model: MODEL, ollamaBind: process.env.OLLAMA_HOST ?? '(default 127.0.0.1)' };
const { view } = demoTelemetry();

await unloadModel(MODEL);
report.vramBaselineMiB = gpuMemUsedMiB();
const broker = await startBroker({ port: PORT, log: () => {} });
const svc = new AiWidgetService({ broker: `http://127.0.0.1:${PORT}`, model: MODEL });
await svc.start();

// ---- text -> widget
const prompts = [
  'Ein großer roter Tacho unten links in km/h bis 120, mit Pop-in Animation',
  'Small digital heart rate display top right, white text on dark translucent background, fade in',
  'Altitude profile graph at the bottom, blue accent, label HÖHE',
  'Round minimap of the GPS track in the top left corner',
];
const text: unknown[] = [];
for (const [i, p] of (QUICK ? prompts.slice(0, 2) : prompts).entries()) {
  const r = await svc.generate({ prompt: p });
  text.push({ prompt: p, ok: r.ok, attempts: r.attempts, errors: r.errors, draft: r.draft, metrics: r.metrics });
  if (r.ok && r.widget) {
    for (const [W, H] of [[1920, 1080], [1080, 1920]]) {
      const { canvas } = renderFrame([r.widget], view, 12, W!, H!, { background: '#2b4a63' });
      fs.writeFileSync(path.join(OUT, `${MODEL.replace(/\W+/g, '_')}_text${i}_${W}x${H}.png`), await canvas.encode('png'));
    }
  }
  console.log('text', i, r.ok, r.metrics);
}
report.textToWidget = text;
report.vramLoadedMiB = gpuMemUsedMiB();
report.ollamaPs = (await loadedModels()).map((m) => ({ name: m.name, size_vram: m.size_vram }));

// ---- image -> widget (real Telemetry Overlay export frame, composited on grey)
const caps = await (await fetch('http://127.0.0.1:11434/api/show', { method: 'POST', body: JSON.stringify({ model: MODEL }) })).json() as { capabilities?: string[] };
if (caps.capabilities?.includes('vision')) {
  const src = await loadImage(fs.readFileSync(path.join(OUT, 'to_export_frame450.png')));
  const c = createCanvas(src.width, src.height); const cx = c.getContext('2d');
  cx.fillStyle = '#556070'; cx.fillRect(0, 0, c.width, c.height); cx.drawImage(src, 0, 0);
  const png = await c.encode('png');
  const r = await svc.generate({ prompt: 'Recreate the telemetry overlay widget shown in this image as a Telemyra widget (type, stream, unit, label, colors). The grey is just background.', imagePng: png });
  report.imageToWidget = { ok: r.ok, attempts: r.attempts, errors: r.errors, draft: r.draft, metrics: r.metrics };
  if (r.ok && r.widget) {
    const { canvas } = renderFrame([r.widget], view, 12, 1920, 1080, { background: '#556070' });
    fs.writeFileSync(path.join(OUT, `${MODEL.replace(/\W+/g, '_')}_image2widget.png`), await canvas.encode('png'));
  }
  console.log('image', r.ok, r.metrics);
} else report.imageToWidget = 'model has no vision capability';

// ---- render signal during an in-flight generation
const vramBeforeRender = gpuMemUsedMiB();
const longGen = svc.generate({ prompt: 'Design a very detailed speed gauge widget with a long descriptive name for a ski video' }).then(
  (r) => ({ finished: true, ok: r.ok }), (e: Error) => ({ finished: false, error: e.name === 'AbortError' ? 'aborted by render signal' : e.message }));
await new Promise((r) => setTimeout(r, 1500));
const t0 = performance.now();
const start = await (await fetch(`http://127.0.0.1:${PORT}/render/start`, { method: 'POST', body: JSON.stringify({ jobId: 'poc8-render', timeoutMs: 20000 }) })).json();
const renderGrantedMs = Math.round(performance.now() - t0);
const inflight = await longGen;
const refused = await svc.generate({ prompt: 'tacho' }).then(() => 'NOT refused', (e: Error) => e.message);
const vramDuringRender = gpuMemUsedMiB();
const psDuring = await loadedModels();
await fetch(`http://127.0.0.1:${PORT}/render/end`, { method: 'POST' });
await new Promise((r) => setTimeout(r, 300));
const after = await svc.generate({ prompt: 'small digital speed display top center' });
report.renderPause = {
  vramBeforeRenderMiB: vramBeforeRender, vramDuringRenderMiB: vramDuringRender, freedMiB: vramBeforeRender !== undefined && vramDuringRender !== undefined ? vramBeforeRender - vramDuringRender : null,
  renderGrantedMs, brokerTimedOut: (start as { timedOut: boolean }).timedOut, inflightGeneration: inflight, generateDuringRender: refused,
  modelsLoadedDuringRender: psDuring.map((m) => m.name), afterRenderEnd: { ok: after.ok, loadMs: after.metrics.loadMs, totalMs: after.metrics.totalMs },
  log: svc.log,
};
console.log('pause', report.renderPause);
await svc.stop();
broker.close();
if (process.argv.includes('--unload')) await unloadModel(MODEL);
fs.writeFileSync(path.join(OUT, `ai_report_${MODEL.replace(/\W+/g, '_')}.json`), JSON.stringify(report, null, 2));
console.log('done');
process.exit(0);
