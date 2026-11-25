// AI worker prototype that obeys the render signal and releases GPU memory.
//
// Backends:
//   --backend ollama  (REAL local model via Ollama HTTP API; release = keep_alive:0 unload, verified via /api/ps)
//   --backend ffmpeg  (SIMULATION: an idle FFmpeg CUDA process holding a pool of 8K frames in VRAM;
//                      release = terminate process)
// Usage: node scripts/ai_pause/worker.mjs --backend ollama --model gemma4:12b [--busy] [--broker http://127.0.0.1:47820]
//
// Why unload/terminate instead of "pause": suspending a process (or just stopping inference)
// does NOT return VRAM. Only freeing allocations (model unload / process exit) does.
import { spawn } from 'node:child_process';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const BROKER = arg('--broker', 'http://127.0.0.1:47820');
const backendName = arg('--backend', 'ffmpeg');
const MODEL = arg('--model', 'gemma4:12b');
const OLLAMA = arg('--ollama', 'http://127.0.0.1:11434');
const BUSY = process.argv.includes('--busy');
const ID = `ai-${backendName}-${process.pid}`;
const log = (...m) => console.log(new Date().toISOString(), `[${ID}]`, ...m);
const post = (p, b) => fetch(BROKER + p, { method: 'POST', body: JSON.stringify(b), headers: { 'content-type': 'application/json' } }).then((r) => r.json());

// ---------------------------------------------------------------- backends
const backends = {
  ollama: {
    abort: null,
    async load() {
      const t0 = Date.now();
      const r = await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: MODEL, prompt: '', keep_alive: '30m' }) });
      await r.text();
      const ps = await (await fetch(`${OLLAMA}/api/ps`)).json();
      const m = ps.models.find((x) => x.name.startsWith(MODEL.split(':')[0]));
      return { loadMs: Date.now() - t0, sizeVram: m?.size_vram, size: m?.size };
    },
    async work() {
      this.abort = new AbortController();
      try {
        const r = await fetch(`${OLLAMA}/api/generate`, {
          method: 'POST', signal: this.abort.signal,
          body: JSON.stringify({ model: MODEL, stream: false, keep_alive: '30m', prompt: 'Entwirf ein JSON fuer ein Tacho-Widget (Farben, Groesse).', options: { num_predict: 48 } }),
        });
        const j = await r.json();
        return { tokens: j.eval_count, tokPerS: j.eval_count && j.eval_duration ? +(j.eval_count / (j.eval_duration / 1e9)).toFixed(1) : null };
      } catch (e) { return { aborted: e.name === 'AbortError' }; }
    },
    async release() {
      const t0 = Date.now();
      this.abort?.abort();
      await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: MODEL, keep_alive: 0 }) }).then((r) => r.text());
      // verify unload (Ollama unloads asynchronously)
      for (let i = 0; i < 200; i++) {
        const ps = await (await fetch(`${OLLAMA}/api/ps`)).json();
        if (!ps.models.some((x) => x.name.startsWith(MODEL.split(':')[0]))) return { releaseMs: Date.now() - t0, verified: true };
        await new Promise((r) => setTimeout(r, 100));
      }
      return { releaseMs: Date.now() - t0, verified: false };
    },
  },
  ffmpeg: {
    proc: null,
    async load() {
      const t0 = Date.now();
      // ~8 x 8K yuv444p16 frames (~200 MB each) in a CUDA frame pool, ~2 fps idle loop. SIMULATED model weights.
      this.proc = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-init_hw_device', 'cuda=cu', '-filter_hw_device', 'cu',
        '-re', '-f', 'lavfi', '-i', 'color=c=black:s=7680x4320:r=2', '-vf', 'format=yuv444p16le,hwupload=extra_hw_frames=8', '-f', 'null', '-'], { stdio: 'ignore', windowsHide: true });
      await new Promise((r) => setTimeout(r, 2500));
      return { loadMs: Date.now() - t0, simulated: true };
    },
    async work() { await new Promise((r) => setTimeout(r, 200)); return { simulated: true }; },
    async release() {
      const t0 = Date.now();
      if (!this.proc) return { releaseMs: 0 };
      const exited = new Promise((r) => this.proc.once('exit', r));
      this.proc.kill();
      await exited; this.proc = null;
      return { releaseMs: Date.now() - t0, verified: true, simulated: true };
    },
  },
};
const backend = backends[backendName];

// ---------------------------------------------------------------- state machine
let renderActive = false, epoch = 0, loaded = false, busyLoop = null;

async function ensureLoaded() {
  if (loaded) return;
  const d = await backend.load(); loaded = true;
  log('loaded', d); await post('/worker/ack', { id: ID, epoch, state: 'loaded', detail: d });
  if (BUSY) busyLoop = runBusy();
}
async function runBusy() {
  while (loaded && !renderActive) {
    const r = await backend.work();
    if (r.aborted) break;
    log('work', r);
  }
}
async function onRenderStart(e) {
  renderActive = true; epoch = e.epoch;
  log('render-start received, releasing GPU');
  const d = loaded ? await backend.release() : { releaseMs: 0, alreadyReleased: true };
  loaded = false;
  await post('/worker/ack', { id: ID, epoch, state: 'released', detail: d });
  log('released', d);
}
async function onRenderEnd(e) {
  renderActive = false; epoch = e.epoch;
  log('render-end received, resuming');
  await ensureLoaded();
  await post('/worker/ack', { id: ID, epoch, state: 'resumed' });
}

const reg = await post('/worker/register', { id: ID });
epoch = reg.epoch; renderActive = reg.renderActive;
if (!renderActive) await ensureLoaded();

// SSE subscription
const res = await fetch(`${BROKER}/events`);
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = '';
let chain = Promise.resolve();
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const block = buf.slice(0, i); buf = buf.slice(i + 2);
    const ev = /event: (.*)/.exec(block)?.[1];
    const data = JSON.parse(/data: (.*)/.exec(block)?.[1] ?? '{}');
    if (ev === 'render-start') chain = chain.then(() => onRenderStart(data));
    if (ev === 'render-end') chain = chain.then(() => onRenderEnd(data));
  }
}
log('broker closed, exiting');
if (loaded) await backend.release();
process.exit(0);
