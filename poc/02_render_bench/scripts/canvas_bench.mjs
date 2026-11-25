// Micro-benchmark of Node canvas libraries for per-frame RGBA widget rendering.
// Measures draw time and pixel readback time (straight-alpha RGBA needed by FFmpeg 'rgba').
// Output: results/canvas_bench.json
import { drawWidget, WIDGET_W, WIDGET_H } from './widget.mjs';
import { saveResult, percentile } from './lib.mjs';

const N = 600;
const results = [];

async function benchLib(name, make, { skipFull = false } = {}) {
  let lib;
  try { lib = await make(); } catch (e) { results.push({ lib: name, error: String(e.message).split('\n')[0] }); return; }
  for (const [label, w, h, scale] of [['widget 760x420', WIDGET_W, WIDGET_H, 1], ['widget 2x (1520x840, 4K-sized)', WIDGET_W * 2, WIDGET_H * 2, 2], ['full 3840x2160 canvas', 3840, 2160, 2]].filter((c) => !(skipFull && c[1] === 3840))) {
    const { canvas, ctx, read } = lib.create(w, h);
    // premultiplication check: 50 % red pixel must read back as (255,0,0,128) for straight alpha
    ctx.clearRect(0, 0, w, h); ctx.fillStyle = 'rgba(255,0,0,0.5)'; ctx.fillRect(0, 0, 4, 4);
    const px = read(); const probe = [px[0], px[1], px[2], px[3]];
    const draw = [], readT = [];
    for (let i = 0; i < N; i++) {
      const t = i / 119.88;
      const t0 = performance.now();
      drawWidget(ctx, t, { scale });
      const t1 = performance.now();
      const buf = read();
      const t2 = performance.now();
      if (buf.length !== w * h * 4) throw new Error('bad buffer size');
      draw.push(t1 - t0); readT.push(t2 - t1);
    }
    const avg = (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3);
    const total = draw.map((d, i) => d + readT[i]);
    const r = { lib: name, version: lib.version, case: label, w, h, frames: N, drawMs: { avg: avg(draw), p95: +percentile(draw, 95).toFixed(3) }, readMs: { avg: avg(readT), p95: +percentile(readT, 95).toFixed(3) }, totalMs: { avg: avg(total), p95: +percentile(total, 95).toFixed(3) }, maxFps: +(1000 / avg(total)).toFixed(0), alphaProbe: probe, straightAlpha: probe[0] === 255 && probe[3] >= 127 && probe[3] <= 128, readMethod: lib.readMethod };
    results.push(r);
    console.log(`${name.padEnd(16)} ${label.padEnd(32)} draw ${r.drawMs.avg} ms  read ${r.readMs.avg} ms  => ${r.maxFps} fps  probe ${probe}`);
  }
}

await benchLib('@napi-rs/canvas', async () => {
  const m = await import('@napi-rs/canvas');
  const { createRequire } = await import('node:module');
  const version = createRequire(import.meta.url)('@napi-rs/canvas/package.json').version;
  return {
    version, readMethod: 'ctx.getImageData (straight RGBA)',
    create(w, h) { const canvas = m.createCanvas(w, h); const ctx = canvas.getContext('2d'); return { canvas, ctx, read: () => ctx.getImageData(0, 0, w, h).data }; },
  };
});
await benchLib('@napi-rs/canvas (canvas.data)', async () => {
  const m = await import('@napi-rs/canvas');
  return {
    version: 'same', readMethod: 'canvas.data() raw surface (premultiplied?)',
    create(w, h) { const canvas = m.createCanvas(w, h); const ctx = canvas.getContext('2d'); return { canvas, ctx, read: () => canvas.data() }; },
  };
}, { skipFull: true }); // canvas.data() allocates a new 33 MB native buffer per call -> OOM abort at 4K (observed)
await benchLib('skia-canvas', async () => {
  const m = await import('skia-canvas');
  const { createRequire } = await import('node:module');
  const version = JSON.parse((await import('node:fs')).readFileSync(new URL('../node_modules/skia-canvas/package.json', import.meta.url))).version;
  return {
    version, readMethod: 'ctx.getImageData (straight RGBA)',
    create(w, h) { const canvas = new m.Canvas(w, h); const ctx = canvas.getContext('2d'); return { canvas, ctx, read: () => ctx.getImageData(0, 0, w, h).data }; },
  };
});
saveResult('canvas_bench.json', results);
