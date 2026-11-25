// Telemyra PoC 5 – minimal engine stub (NOT the real engine).
// Local HTTP API on 127.0.0.1:47830 used by the AE CEP panel, the Resolve
// Workflow Integration plugin and the Python/ExtendScript test drivers.
//
//   GET  /status                 -> { ok, version, scenes }
//   POST /render  {sceneId?, speedKmh?, label?, color?, durationS?, w?, h?, fps?}
//                                -> { sceneId, revision, path, w, h, fps, frames }
//   POST /handoff {sceneId, host, hostRef?}  -> { token, editUrl }
//   GET  /handoff/:token         -> { token, sceneId, status, revision, path }
//   POST /handoff/:token/complete {speedKmh?, label?, color?}
//                                -> simulates "user edited widget in Telemyra",
//                                   re-renders a NEW file (never overwrites the old
//                                   one) and marks the handoff as "updated".
//
// Render: FFmpeg lavfi (transparent canvas + drawbox + drawtext speed counter)
// -> ProRes 4444 (prores_aw, yuva444p10le) with real alpha.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.TELEMYRA_PORT || 47830);
const OUT = process.env.TELEMYRA_OUT || path.resolve('F:/Telemyra/poc/sample_data/05_host_plugins/renders');
fs.mkdirSync(OUT, { recursive: true });

const scenes = new Map();   // sceneId -> { params, revision, path }
const handoffs = new Map(); // token -> { sceneId, host, hostRef, status, revision, path }
const jobs = new Map();        // /api emulation: render jobs
const apiHandoffs = new Map(); // /api emulation: handoffs

function esc(s) { return String(s).replace(/[\\':]/g, (c) => '\\' + c); }

function renderScene(sceneId, p) {
  const prev = scenes.get(sceneId);
  const revision = prev ? prev.revision + 1 : 1;
  const w = p.w || 1280, h = p.h || 720, fps = p.fps || 30, d = p.durationS || 3;
  const color = (p.color || '#00c8ff').replace('#', '0x');
  const speed = Number(p.speedKmh ?? 42);
  const label = esc(p.label || 'SPEED');
  const file = path.join(OUT, `${sceneId}_r${revision}.mov`);
  // speed animates from 0 -> speedKmh over the clip (time-based, FPS independent)
  const vf = [
    `drawbox=x=40:y=${h - 200}:w=360:h=160:color=black@0.55:t=fill:replace=1`,
    `drawbox=x=40:y=${h - 200}:w=8:h=160:color=${color}@1:t=fill:replace=1`,
    `drawtext=text='${label}':x=70:y=${h - 185}:fontsize=28:fontcolor=white@0.8:fontfile='C\\:/Windows/Fonts/arial.ttf'`,
    `drawtext=text='%{eif\\:min(${speed}\\,t/${d}*${speed}*1.2)\\:d} km/h':x=70:y=${h - 140}:fontsize=72:fontcolor=${color}:fontfile='C\\:/Windows/Fonts/arialbd.ttf'`,
    `drawtext=text='telemyra ${sceneId.slice(0, 8)} r${revision}':x=70:y=${h - 58}:fontsize=16:fontcolor=white@0.5:fontfile='C\\:/Windows/Fonts/arial.ttf'`,
  ].join(',');
  const args = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=black@0.0:s=${w}x${h}:r=${fps}:d=${d},format=rgba`,
    '-vf', vf, '-c:v', 'prores_aw', '-profile:v', '4', '-pix_fmt', 'yuva444p10le',
    '-vendor', 'apl0', '-alpha_bits', '16', file];
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (b) => (err += b));
    const t = setTimeout(() => ff.kill(), 60000);
    ff.on('close', (code) => {
      clearTimeout(t);
      if (code !== 0) return reject(new Error('ffmpeg failed: ' + err));
      const rec = { params: p, revision, path: file, w, h, fps, frames: Math.round(d * fps) };
      scenes.set(sceneId, rec);
      resolve({ sceneId, ...rec, params: undefined });
    });
  });
}

function body(req) {
  return new Promise((res) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => { try { res(s ? JSON.parse(s) : {}); } catch { res(null); } });
  });
}
function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    console.log(new Date().toISOString(), req.method, req.url, '|', (req.headers['user-agent'] || '').slice(0, 120));
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' }); return res.end(); }
    // ---- emulation of the REAL Telemyra bridge API (/api/*, see packages/engine/src/bridge/http.ts) ----
    if (url.pathname.startsWith('/api/')) {
      const parts = url.pathname.split('/').filter(Boolean);
      if (url.pathname === '/api/status') return send(res, 200, { app: 'telemyra', version: 'stub-0.0.1', mcp: false, library: { open: true } });
      if (process.env.TELEMYRA_TOKEN && req.headers['x-telemyra-token'] !== process.env.TELEMYRA_TOKEN) return send(res, 401, { error: 'token required (x-telemyra-token)' });
      if (url.pathname === '/api/projects') return send(res, 200, [{ id: 'proj-stub-1', name: 'Stub Skitag', skidayId: null, media: 0 }]);
      if (parts[1] === 'projects' && parts[3] === 'widgets') return send(res, 200, { widgets: [{ id: 'w-speed', name: 'Speed', type: 'speed' }], sets: [{ id: 'set-1', name: 'Standard-Set' }] });
      if (req.method === 'POST' && url.pathname === '/api/render') {
        const b = (await body(req)) || {};
        const id = randomUUID();
        const fps = (b.fpsNum || 30) / (b.fpsDen || 1);
        const r = await renderScene(id, { w: b.width, h: b.height, fps, durationS: Math.max(0.5, ((b.endUtcMs || 3000) - (b.startUtcMs || 0)) / 1000), speedKmh: 57 });
        jobs.set(id, { id, projectId: b.projectId, status: 'done', progress: 1, outputPath: r.path, sceneId: id });
        return send(res, 202, { id, projectId: b.projectId, status: 'queued', progress: 0 });
      }
      if (parts[1] === 'render-jobs' && parts[2]) { const j = jobs.get(parts[2]); return j ? send(res, 200, j) : send(res, 404, { error: 'unknown job' }); }
      if (req.method === 'POST' && url.pathname === '/api/handoff') {
        const b = (await body(req)) || {};
        const h = { token: randomUUID(), host: b.host || 'other', projectId: b.projectId || null, widgetIds: b.widgetIds || [], widgetSetId: b.widgetSetId || null,
          context: b.context || {}, status: 'open', version: 0, outputPath: null, jobId: null };
        apiHandoffs.set(h.token, h); return send(res, 201, h);
      }
      if (req.method === 'GET' && parts[1] === 'handoff' && parts[2]) { const h = apiHandoffs.get(parts[2]); return h ? send(res, 200, h) : send(res, 404, { error: 'unbekannter Handoff' }); }
      // stub-only: simulates the user finishing the edit in the Telemyra app (real app: completeHandoff())
      if (req.method === 'POST' && parts[1] === 'handoff' && parts[3] === '_complete') {
        const h = apiHandoffs.get(parts[2]); if (!h) return send(res, 404, { error: 'unbekannter Handoff' });
        const c = h.context; const fps = (c.fpsNum || 30) / (c.fpsDen || 1);
        const r = await renderScene(h.token, { w: c.width, h: c.height, fps, durationS: (c.durationMs || 3000) / 1000, speedKmh: 67, color: '#ff8800', label: 'SPEED (edited)' });
        Object.assign(h, { status: 'done', version: h.version + 1, outputPath: r.path }); return send(res, 200, h);
      }
      return send(res, 404, { error: 'not found' });
    }
    if (req.method === 'GET' && url.pathname === '/status') return send(res, 200, { ok: true, engine: 'telemyra-poc5-stub', version: '0.0.1', scenes: scenes.size, out: OUT });
    if (req.method === 'POST' && url.pathname === '/render') {
      const b = await body(req); if (!b) return send(res, 400, { error: 'invalid json' });
      const sceneId = b.sceneId || randomUUID();
      const prev = scenes.get(sceneId);
      return send(res, 200, await renderScene(sceneId, { ...(prev?.params || {}), ...b }));
    }
    if (req.method === 'POST' && url.pathname === '/handoff') {
      const b = await body(req); if (!b?.sceneId || !scenes.has(b.sceneId)) return send(res, 404, { error: 'unknown sceneId' });
      const token = randomUUID(); const s = scenes.get(b.sceneId);
      handoffs.set(token, { token, sceneId: b.sceneId, host: b.host || '?', hostRef: b.hostRef || null, status: 'editing', revision: s.revision, path: s.path });
      return send(res, 200, { token, editUrl: `telemyra://edit/${b.sceneId}?handoff=${token}` });
    }
    let m = url.pathname.match(/^\/handoff\/([\w-]+)$/);
    if (req.method === 'GET' && m) { const h = handoffs.get(m[1]); return h ? send(res, 200, h) : send(res, 404, { error: 'unknown token' }); }
    m = url.pathname.match(/^\/handoff\/([\w-]+)\/complete$/);
    if (req.method === 'POST' && m) {
      const h = handoffs.get(m[1]); if (!h) return send(res, 404, { error: 'unknown token' });
      const b = (await body(req)) || {};
      const r = await renderScene(h.sceneId, { ...scenes.get(h.sceneId).params, ...b });
      Object.assign(h, { status: 'updated', revision: r.revision, path: r.path });
      return send(res, 200, h);
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { send(res, 500, { error: String(e.message || e) }); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`telemyra stub on http://127.0.0.1:${PORT} -> ${OUT}`));
