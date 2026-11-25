// End-to-end demo of the AI pause protocol with VRAM measurement.
// Usage: node scripts/ai_pause/demo.mjs --backend ollama --model gemma4:12b [--compare] [--frames 600]
//        node scripts/ai_pause/demo.mjs --backend ffmpeg
// --compare additionally runs the same render while the AI is loaded AND busy (no pause) for contrast.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { startBroker } from './broker.mjs';
import { startGpuSampler, gpuMemUsed, saveResult, POC_DIR, media } from '../lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const backend = arg('--backend', 'ffmpeg');
const model = arg('--model', 'gemma4:12b');
const frames = arg('--frames', '600');
const compare = process.argv.includes('--compare');
const PORT = 47820;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const events = [];
const mark = (name, extra = {}) => { const e = { t: Date.now(), name, vramMiB: gpuMemUsed(), ...extra }; events.push(e); console.log(`>> ${name} VRAM=${e.vramMiB} MiB`, Object.keys(extra).length ? JSON.stringify(extra) : ''); return e; };

const broker = await startBroker({ port: PORT, runtimeDir: media('runtime'), log: (m) => console.log('   [broker]', m) });
const sampler = startGpuSampler(100);
const t0 = Date.now();
const baseline = mark('baseline (no AI, no render)');

const worker = spawn(process.execPath, [path.join(POC_DIR, 'scripts', 'ai_pause', 'worker.mjs'), '--backend', backend, '--model', model, '--busy'], { stdio: ['ignore', 'inherit', 'inherit'] });
const waitWorker = async (st, timeout = 180000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) {
    if (Object.values(broker.state.workers).some((w) => w.state === st)) return true;
    await sleep(100);
  }
  return false;
};
await waitWorker('loaded');
await sleep(4000); // let it do some inference work
const loaded = mark('AI loaded + busy', { worker: Object.values(broker.state.workers)[0]?.detail });

const runRender = (tag) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(POC_DIR, 'scripts', 'composite.mjs'), '--mode', 'cuda', '--frames', frames, '--tag', tag], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  p.on('close', () => { const line = out.split('\n').find((l) => l.startsWith('{"ok"')); resolve(line ? JSON.parse(line) : { raw: out }); });
});

let contended = null;
if (compare) {
  mark('render WITHOUT pause start (AI loaded + busy)');
  contended = await runRender('ai_demo_contended');
  mark('render WITHOUT pause end', { endToEndFps: contended.endToEndFps, vramMax: contended.vram?.max });
}

// --- render start: signal and wait for ACK
const rs = await fetch(`http://127.0.0.1:${PORT}/render/start`, { method: 'POST', body: JSON.stringify({ jobId: 'demo', timeoutMs: 30000 }) }).then((r) => r.json());
const afterAck = mark('render-start ACKed by all workers', { waitedMs: rs.waitedMs, timedOut: rs.timedOut, ack: Object.values(rs.workers)[0]?.detail });
await sleep(1000);
const settled = mark('1 s after ACK');
const render = await runRender('ai_demo_paused');
mark('render (AI paused) finished', { endToEndFps: render.endToEndFps, vramMax: render.vram?.max });

// --- render end: resume
const tEnd = Date.now();
await fetch(`http://127.0.0.1:${PORT}/render/end`, { method: 'POST' });
await waitWorker('resumed');
const resumed = mark('AI resumed (reloaded)', { resumeMs: Date.now() - tEnd });

broker.close();
await new Promise((r) => worker.on('exit', r));
await sleep(1500);
const final = mark('worker exited');
const g = sampler.stop();
const result = {
  backend, model: backend === 'ollama' ? model : 'SIMULATED (FFmpeg CUDA frame pool)',
  simulatedParts: backend === 'ollama'
    ? 'Model + inference are real (Ollama). Render job is the real composite pipeline. Only the trigger is scripted.'
    : 'GPU consumer is a placeholder FFmpeg process holding CUDA frames, not an AI model.',
  vramMiB: {
    baseline: baseline.vramMiB, aiLoadedBusy: loaded.vramMiB, afterAck: afterAck.vramMiB, afterAck1s: settled.vramMiB,
    freedByPause: loaded.vramMiB - settled.vramMiB, resumed: resumed.vramMiB, final: final.vramMiB,
  },
  ackLatencyMs: rs.waitedMs, ackTimedOut: rs.timedOut, ackDetail: Object.values(rs.workers)[0]?.detail,
  resumeMs: resumed.resumeMs,
  renderPaused: render, renderContended: contended,
  events: events.map((e) => ({ ...e, t: e.t - t0 })),
  timeline: sampler.samples.map((s) => ({ t: s.t - t0, mem: s.mem, gpu: s.gpu, enc: s.enc, dec: s.dec })).filter((_, i) => i % 3 === 0),
  gpuSummary: g,
};
saveResult(`ai_pause_${backend}.json`, result);
console.log(JSON.stringify({ vramMiB: result.vramMiB, ackLatencyMs: result.ackLatencyMs, resumeMs: result.resumeMs, paused: render.endToEndFps, contended: contended?.endToEndFps }, null, 1));
process.exit(0);
