// Electron main: deterministic offscreen MapLibre frame export -> FFmpeg.
// Usage: electron scripts/render_main.mjs <preset> [<preset> ...]
import { app, BrowserWindow, ipcMain, protocol, session } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, normalize, sep, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { TileCache } from '../src/tilecache.ts';
import { SOURCES, attributionFor } from '../src/styles.ts';
import { PRESETS } from '../src/jobs.ts';
import { ffmpegArgs } from '../src/exporter.ts';
import { frameCount, defaultKeyframes } from '../src/scene.ts';

const POC = normalize(join(dirname(fileURLToPath(import.meta.url)), '..'));
const SAMPLE = 'F:/Telemyra/poc/sample_data/04_maps_3d';
const OUT = join(SAMPLE, 'out');
const RESULTS = join(POC, 'results');
mkdirSync(OUT, { recursive: true });
mkdirSync(RESULTS, { recursive: true });

app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
protocol.registerSchemesAsPrivileged([{ scheme: 'tlmy', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

const ALLOWED_PREFIXES = ['renderer/', 'src/', 'node_modules/maplibre-gl/dist/'];
const MIME = { '.html': 'text/html', '.ts': 'text/javascript', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json' };

function serveApp(req) {
  const u = new URL(req.url);
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (!ALLOWED_PREFIXES.some((p) => rel.startsWith(p)) || rel.includes('..')) return new Response('forbidden', { status: 403 });
  const file = normalize(join(POC, rel));
  if (!file.startsWith(POC + sep) || !existsSync(file)) return new Response('not found', { status: 404 });
  const ext = extname(file);
  let body = readFileSync(file);
  if (ext === '.ts') body = stripTypeScriptTypes(body.toString('utf8'), { mode: 'strip' });
  return new Response(body, { headers: { 'content-type': MIME[ext] ?? 'application/octet-stream' } });
}

const presetNames = process.argv.slice(2).filter((a) => PRESETS[a]);
if (presetNames.length === 0) { console.error('presets:', Object.keys(PRESETS).join(', ')); app.exit(2); }

const cache = new TileCache(join(SAMPLE, 'snapshot'));
for (const s of Object.values(SOURCES)) cache.registerSource(s.id, s.tiles[0], s.licence, s.attribution);
let blockedFetches = 0;
const realFetch = globalThis.fetch;

function setOffline(off) {
  cache.offline = off;
  globalThis.fetch = off ? async () => { blockedFetches++; throw new Error('network blocked (offline snapshot mode)'); } : realFetch;
}

let current = null; // { job, data, ff, hashes, verify, timings, resolve }

ipcMain.handle('job', () => current.data);
ipcMain.handle('log', (_e, msg) => { console.log('[renderer]', msg); });
ipcMain.handle('frame', async (_e, meta, buf) => {
  const c = current;
  const bytes = Buffer.from(buf);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const st = cache.stats;
  const fetchedNow = st.fetched - c.lastFetched; c.lastFetched = st.fetched;
  const missNow = st.offlineMisses - c.lastOfflineMiss; c.lastOfflineMiss = st.offlineMisses;
  if (meta.verify) {
    const ref = c.keep.get(meta.i);
    let diffBytes = 0, maxDiff = 0;
    if (ref) for (let k = 0; k < bytes.length; k++) { const d = Math.abs(bytes[k] - ref[k]); if (d) { diffBytes++; if (d > maxDiff) maxDiff = d; } }
    c.verify.push({ i: meta.i, same: c.hashes[meta.i] === hash, diffBytes, maxDiff });
    return;
  }
  c.hashes[meta.i] = hash;
  if ((c.job.verifyFrames ?? []).includes(meta.i)) c.keep.set(meta.i, Buffer.from(bytes));
  c.timings.push({ i: meta.i, waitMs: meta.waitMs, captureMs: meta.captureMs, totalMs: meta.totalMs, tilesFetched: fetchedNow, offlineMisses: missNow });
  const t0 = performance.now();
  if (!c.ff.stdin.write(bytes)) await new Promise((ok) => c.ff.stdin.once('drain', ok));
  c.writeMs += performance.now() - t0;
});
ipcMain.handle('done', (_e, info) => current.resolve(info));

async function runJob(job) {
  const track = JSON.parse(readFileSync(join(SAMPLE, `${job.resort}.run.json`), 'utf8'));
  if (job.camera.kind === 'keyframes' && job.camera.keys.length === 0) job.camera.keys = defaultKeyframes(track, job.durationS);
  const pistes = JSON.parse(readFileSync(join(SAMPLE, 'osm', `${job.resort}.pistes.geojson`), 'utf8'));
  const lifts = JSON.parse(readFileSync(join(SAMPLE, 'osm', `${job.resort}.lifts.geojson`), 'utf8'));
  const wPath = join(SAMPLE, 'weather', `${job.resort}.weather.json`);
  const weather = existsSync(wPath) ? JSON.parse(readFileSync(wPath, 'utf8')) : null;
  setOffline(!!job.offline);
  const stillName = job.outputs.includes('jpg-still') ? join(POC, 'screens', `${job.id.replace(/^screen_/, '')}.jpg`) : undefined;
  if (job.outputs.includes('png')) mkdirSync(join(OUT, `${job.id}_png`), { recursive: true });
  const args = ffmpegArgs({ width: job.width, height: job.height, fps: job.fps, outDir: OUT, base: job.id, outputs: job.outputs, stillName });
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = new Promise((ok) => ff.on('close', ok));
  const startStats = { ...cache.stats };
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  current = { job, data: { job, track, pistes, lifts, weather, attribution: attributionFor(job.style) }, ff, hashes: {}, verify: [], keep: new Map(), timings: [], resolve, lastFetched: cache.stats.fetched, lastOfflineMiss: cache.stats.offlineMisses, writeMs: 0 };
  const win = new BrowserWindow({
    width: job.width, height: job.height, show: false, transparent: true, frame: false, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(POC, 'scripts', 'preload.cjs') },
  });
  win.webContents.setFrameRate(60);
  win.webContents.on('console-message', (e) => { if (e.level !== 'info' && e.level !== 'debug') console.log('[console]', e.message?.slice?.(0, 300)); });
  const t0 = performance.now();
  await win.loadURL('tlmy://app/renderer/index.html');
  const info = await done;
  const wallMs = performance.now() - t0;
  ff.stdin.end();
  const ffCode = await ffDone;
  win.destroy();
  const n = current.timings.length;
  const avg = (k) => current.timings.reduce((s, t) => s + t[k], 0) / Math.max(1, n);
  const p95 = (k) => { const v = current.timings.map((t) => t[k]).sort((a, b) => a - b); return v[Math.floor(0.95 * (v.length - 1))] ?? 0; };
  const res = {
    id: job.id, style: job.style, mode: job.mode, offline: !!job.offline, frames: n, wallMs: Math.round(wallMs), ffmpegExit: ffCode,
    gl: info?.gl, mapLoadMs: info?.loadMs, settleIterations: info?.settleIterations, warmupMs: info?.warmupMs, profile: { antialias: job.antialias, supersample: job.supersample, warmup: job.warmup, settle: job.settle }, error: info?.error,
    msPerFrame: { avgTotal: +avg('totalMs').toFixed(1), avgWait: +avg('waitMs').toFixed(1), p95Wait: +p95('waitMs').toFixed(1), maxWait: +Math.max(...current.timings.map((t) => t.waitMs)).toFixed(1), avgCapture: +avg('captureMs').toFixed(1), avgPipeWrite: +(current.writeMs / Math.max(1, n)).toFixed(1) },
    stalls: { framesWaitOver100ms: current.timings.filter((t) => t.waitMs > 100).length, framesWithTileFetch: current.timings.filter((t) => t.tilesFetched > 0).length },
    tiles: { fetched: cache.stats.fetched - startStats.fetched, hits: cache.stats.hits - startStats.hits, offlineMisses: cache.stats.offlineMisses - startStats.offlineMisses, errors: cache.stats.errors - startStats.errors, bytes: cache.stats.bytesFetched - startStats.bytesFetched },
    blockedNetworkFetches: blockedFetches,
    determinism: current.verify,
    hashes: current.hashes,
    timings: current.timings,
  };
  writeFileSync(join(RESULTS, `${job.id}.json`), JSON.stringify(res));
  const { hashes, timings, ...brief } = res;
  console.log(JSON.stringify(brief));
  cache.saveManifest();
}

app.whenReady().then(async () => {
  protocol.handle('tlmy', serveApp);
  session.defaultSession.protocol.handle('https', async (req) => {
    const r = await cache.get(req.url);
    if (!r) return new Response(null, { status: cache.offline ? 504 : 404 });
    return new Response(r.body, { headers: { 'content-type': r.contentType, 'access-control-allow-origin': '*' } });
  });
  session.defaultSession.protocol.handle('http', () => new Response(null, { status: 403 }));
  try {
    for (const name of presetNames) for (const job of PRESETS[name]()) await runJob(job);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
  app.quit();
});
app.on('window-all-closed', () => {});
