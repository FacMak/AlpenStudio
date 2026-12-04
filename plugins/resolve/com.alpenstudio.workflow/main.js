// AlpenStudio – DaVinci Resolve Studio Workflow Integration plugin (Electron, sandboxed renderer + contextBridge).
// Main process talks to the AlpenStudio desktop bridge (127.0.0.1:47831, header x-alpenstudio-token) and to Resolve
// via WorkflowIntegration.node (BMD binary, copied from Developer\Workflow Integrations\Examples\SamplePlugin
// at install time – not committed).
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const WorkflowIntegration = require('./WorkflowIntegration.node');

const PLUGIN_ID = 'com.alpenstudio';
function appSettings() {
  // Ordner der AlpenStudio-Einstellungen (Electron userData): Windows %APPDATA%, macOS ~/Library/Application Support
  const home = require('os').homedir();
  const base = process.env.APPDATA || (process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.config'));
  for (const rel of ['AlpenStudio', path.join('@alpenstudio', 'desktop'), 'alpenstudio-desktop', 'Telemyra']) { // Telemyra: vor der Umbenennung
    try { const s = JSON.parse(fs.readFileSync(path.join(base, rel, 'settings.json'), 'utf8')); if (s.bridgeToken) return s; } catch { /* next */ }
  }
  return {};
}
const bridgeUrl = () => process.env.ALPENSTUDIO_BRIDGE || `http://127.0.0.1:${appSettings().bridgeActivePort || 47831}`;
const TAG = 'alpenstudio:v1;';
let resolveObj = null;

function readToken() { return appSettings().bridgeToken || ''; }
async function api(method, p, body) {
  const r = await fetch(bridgeUrl() + p, { method, headers: { 'content-type': 'application/json', 'x-alpenstudio-token': readToken(), 'x-alpenstudio-client': 'resolve-workflow' },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${j.error || ''}`);
  return j;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = (o) => TAG + Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${String(v).replace(/[;=]/g, '_')}`).join(';');
const dec = (s) => { const i = String(s || '').indexOf(TAG); if (i < 0) return null; const o = {}; for (const kv of s.slice(i + TAG.length).split(';')) { const [k, ...v] = kv.split('='); if (k) o[k] = v.join('='); } return o; };
function fpsRational(f) {
  for (const b of [24, 25, 30, 48, 50, 60, 100, 120, 240]) {
    if (Math.abs(f - b) < 1e-3) return { fpsNum: b, fpsDen: 1 };
    if (Math.abs(f - (b * 1000) / 1001) < 1e-3) return { fpsNum: b * 1000, fpsDen: 1001 };
  }
  return { fpsNum: Math.round(f * 1000), fpsDen: 1000 };
}

async function getResolve() {
  if (resolveObj) return resolveObj;
  if (!(await WorkflowIntegration.Initialize(PLUGIN_ID))) throw new Error('WorkflowIntegration.Initialize failed');
  resolveObj = await WorkflowIntegration.GetResolve();
  return resolveObj;
}
async function ctx() {
  const resolve = await getResolve();
  const project = await resolve.GetProjectManager().GetCurrentProject();
  if (!project) throw new Error('kein Resolve-Projekt offen');
  const tl = await project.GetCurrentTimeline();
  const w = Number(tl ? await tl.GetSetting('timelineResolutionWidth') : await project.GetSetting('timelineResolutionWidth'));
  const h = Number(tl ? await tl.GetSetting('timelineResolutionHeight') : await project.GetSetting('timelineResolutionHeight'));
  const fps = Number(tl ? await tl.GetSetting('timelineFrameRate') : await project.GetSetting('timelineFrameRate'));
  return { resolve, project, tl, mp: await project.GetMediaPool(), w, h, fps };
}
async function waitJob(id) {
  for (let i = 0; i < 3600; i++) {
    const j = await api('GET', `/api/render-jobs/${id}`);
    if (j.status === 'done' && j.outputPath) return j;
    if (j.status === 'failed' || j.status === 'cancelled') throw new Error(`Render ${j.status}: ${j.error || ''}`);
    await sleep(1000);
  }
  throw new Error('Render-Timeout');
}

// Render widget overlay (ProRes 4444 + alpha) in AlpenStudio, import into the media pool, append to the timeline.
async function renderOverlay(_e, a) {
  const c = await ctx();
  const sel = a.widgetSetId ? { widgetSetId: a.widgetSetId } : { widgetIds: a.widgetIds || [] };
  const job = await api('POST', '/api/render', { projectId: a.projectId, kind: 'widget-alpha', ...sel, startUtcMs: a.startUtcMs, endUtcMs: a.endUtcMs,
    width: c.w, height: c.h, ...fpsRational(c.fps), format: 'prores4444' });
  const done = await waitJob(job.id);
  const items = await c.mp.ImportMedia([done.outputPath]);
  const clip = items && items[0];
  if (!clip) throw new Error('ImportMedia fehlgeschlagen');
  await clip.SetMetadata('Comments', enc({ project: a.projectId, widgets: (sel.widgetIds || []).join(','), set: sel.widgetSetId, start: a.startUtcMs, end: a.endUtcMs, job: job.id, rev: 0 }));
  const appended = c.tl ? !!(await c.mp.AppendToTimeline([clip])) : false;
  return { job: job.id, path: done.outputPath, appended, alphaMode: await clip.GetClipProperty('Alpha mode') };
}

// "In AlpenStudio bearbeiten": Media-Pool selection -> handoff -> poll -> ReplaceClip (timeline items follow).
async function editInAlpenStudio() {
  const c = await ctx();
  const sel = Object.values((await c.mp.GetSelectedClips()) || {});
  const clip = sel[0];
  if (!clip) throw new Error('AlpenStudio-Clip im Media Pool auswählen');
  const t = dec(await clip.GetMetadata('Comments'));
  if (!t) throw new Error('Clip ist kein AlpenStudio-Overlay');
  const frames = Number(await clip.GetClipProperty('Frames')) || 0;
  const h = await api('POST', '/api/handoff', { host: 'resolve', projectId: t.project, widgetIds: t.widgets ? t.widgets.split(',') : [], widgetSetId: t.set || undefined,
    context: { clipName: await clip.GetName(), width: c.w, height: c.h, ...fpsRational(c.fps), durationMs: Math.round((frames / (c.fps || 30)) * 1000),
      startUtcMs: Number(t.start), endUtcMs: Number(t.end), job: t.job } });
  for (let i = 0; i < 7200; i++) {
    await sleep(1000);
    const s = await api('GET', `/api/handoff/${h.token}`);
    if (s.status === 'cancelled') return { cancelled: true };
    if (s.status === 'done' && s.outputPath && s.version > 0) {
      const ok = await clip.ReplaceClip(s.outputPath);
      await clip.SetMetadata('Comments', enc({ ...t, rev: s.version, handoff: h.token }));
      return { replaced: ok, path: s.outputPath, version: s.version };
    }
  }
  throw new Error('Handoff-Timeout');
}

app.whenReady().then(() => {
  ipcMain.handle('tm:status', () => api('GET', '/api/status'));
  ipcMain.handle('tm:projects', () => api('GET', '/api/projects'));
  ipcMain.handle('tm:widgets', (_e, pid) => api('GET', `/api/projects/${encodeURIComponent(pid)}/widgets`));
  ipcMain.handle('tm:product', async () => { const r = await getResolve(); return { product: await r.GetProductName(), version: await r.GetVersionString() }; });
  ipcMain.handle('tm:render', renderOverlay);
  ipcMain.handle('tm:edit', editInAlpenStudio);
  const win = new BrowserWindow({ width: 440, height: 520, webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.on('close', () => app.quit());
  win.loadFile('index.html');
});
app.on('window-all-closed', () => { WorkflowIntegration.CleanUp(); app.quit(); });
