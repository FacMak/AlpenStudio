// Render-signal broker ("GPU resource broker") – prototype of the AI pause protocol.
//
// Protocol (local only, 127.0.0.1):
//   GET  /state                 -> { renderActive, epoch, workers }
//   GET  /events                -> Server-Sent Events: 'render-start' / 'render-end' {epoch}
//   POST /worker/register {id}  -> worker announces itself (gpu consumer)
//   POST /worker/ack {id, epoch, state, detail}   state: loaded|busy|paused|released|resumed
//   POST /render/start {jobId, timeoutMs?, requireFreeMiB?} -> blocks until all registered workers
//                                 acked 'released' for this epoch, or timeout; returns ack summary
//   POST /render/end            -> workers may resume
// Fallback for workers without HTTP: a flag file <runtimeDir>/render_active.json is written/removed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export function startBroker({ port = 47820, runtimeDir, log = () => {} } = {}) {
  const state = { renderActive: false, epoch: 0, jobId: null, workers: {} };
  const clients = new Set();
  const waiters = [];
  const flagFile = runtimeDir ? path.join(runtimeDir, 'render_active.json') : null;
  if (runtimeDir) fs.mkdirSync(runtimeDir, { recursive: true });

  const broadcast = (event, data) => {
    for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const allReleased = () => Object.values(state.workers).every((w) => w.epoch === state.epoch && (w.state === 'released' || w.state === 'paused'));
  const checkWaiters = () => { for (const w of [...waiters]) if (allReleased()) { waiters.splice(waiters.indexOf(w), 1); w(); } };
  const body = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });
  const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/state') return json(res, 200, state);
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ renderActive: state.renderActive, epoch: state.epoch })}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/worker/register') {
      const b = await body(req);
      state.workers[b.id] = { state: 'registered', epoch: state.epoch, t: Date.now() };
      log(`worker ${b.id} registered`);
      return json(res, 200, { renderActive: state.renderActive, epoch: state.epoch });
    }
    if (req.method === 'POST' && url.pathname === '/worker/ack') {
      const b = await body(req);
      state.workers[b.id] = { state: b.state, epoch: b.epoch, detail: b.detail, t: Date.now() };
      log(`ack ${b.id} ${b.state} epoch=${b.epoch} ${b.detail ? JSON.stringify(b.detail) : ''}`);
      checkWaiters();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/render/start') {
      const b = await body(req);
      const t0 = Date.now();
      state.renderActive = true; state.epoch += 1; state.jobId = b.jobId ?? null;
      if (flagFile) fs.writeFileSync(flagFile, JSON.stringify({ epoch: state.epoch, jobId: state.jobId, since: new Date().toISOString() }));
      broadcast('render-start', { epoch: state.epoch, jobId: state.jobId });
      log(`render-start epoch=${state.epoch}`);
      const timeoutMs = b.timeoutMs ?? 15000;
      const timedOut = await new Promise((resolve) => {
        if (allReleased()) return resolve(false);
        const w = () => { clearTimeout(tm); resolve(false); };
        const tm = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); resolve(true); }, timeoutMs);
        waiters.push(w);
      });
      return json(res, 200, { epoch: state.epoch, waitedMs: Date.now() - t0, timedOut, workers: state.workers });
    }
    if (req.method === 'POST' && url.pathname === '/render/end') {
      state.renderActive = false; state.jobId = null;
      if (flagFile) fs.rmSync(flagFile, { force: true });
      broadcast('render-end', { epoch: state.epoch });
      log(`render-end epoch=${state.epoch}`);
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: 'not found' });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state, close: () => { for (const c of clients) c.end(); server.close(); } })));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const port = Number(process.env.BROKER_PORT ?? 47820);
  await startBroker({ port, log: (m) => console.log(new Date().toISOString(), m) });
  console.log(`render-signal broker on http://127.0.0.1:${port}`);
}
