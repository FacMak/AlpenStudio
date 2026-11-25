/**
 * Telemyra – Electron main process.
 * Hosts the single Engine instance (single writer per library), exposes it to the renderer via a
 * whitelisted IPC bridge, serves media to <video> via the `tmedia://` protocol (range requests),
 * runs proxy generation, the render queue and the local MCP server.
 */
import { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from '@telemyra/engine/service/engine.ts';
import { toolchainStatus } from '@telemyra/engine/service/probe.ts';
import { makeDemoData } from '@telemyra/engine/service/demo.ts';
import { Settings } from './settings.ts';
import { ProxyService } from './proxy.ts';
import { createRenderExecutor } from './render.ts';
import { HostBridge, newBridgeToken } from './bridge.ts';
import { aiService } from './ai.ts';

const isDev = process.argv.includes('--dev');
const engine = new Engine();
const settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
const proxies = new ProxyService(engine);
let win: BrowserWindow | null = null;
let bridge: HostBridge | null = null;

engine.setRenderExecutor(createRenderExecutor({ ai: aiService, onLog: (m) => send('log', m) }));

protocol.registerSchemesAsPrivileged([
  { scheme: 'tmedia', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

function send(channel: string, payload: unknown): void {
  win?.webContents.send('engine:event', channel, payload);
}

for (const ev of ['library', 'media-changed', 'projects-changed', 'widgets-changed', 'render-changed']) {
  engine.on(ev, (p: unknown) => send(ev, p ?? null));
}
proxies.on('progress', (p) => send('proxy', p));

/** Engine methods callable from the renderer (and, with the same list, from MCP). */
const ENGINE_METHODS = new Set([
  'status', 'createLibrary', 'openLibrary', 'closeLibrary', 'prepareForOtherMachine', 'scan', 'importPaths',
  'listMedia', 'getMedia', 'updateMediaOverrides', 'listSkidays', 'createSkiday', 'updateSkiday', 'suggestSkidays',
  'listProjects', 'createProject', 'getProject', 'updateProject', 'addMediaToProject', 'removeMediaFromProject',
  'listTelemetrySources', 'getTrack', 'resolveProjectMetric', 'setFallbackOverride', 'listNotifications', 'ackNotification',
  'estimateSync', 'saveSyncModel', 'listSync', 'detectRuns', 'listRuns',
  'createSequence', 'listSequences', 'getSequence', 'setSequenceItems', 'updateSequence', 'sequenceFormat',
  'listWidgets', 'getWidget', 'saveWidget', 'deleteWidget', 'listWidgetSets', 'saveWidgetSet',
  'listMapScenes', 'saveMapScene', 'queueRender', 'listRenderJobs', 'getRenderJob', 'cancelRender', 'libraryEvents',
]);

ipcMain.handle('engine:call', async (_e, method: string, args: unknown[]) => {
  if (!ENGINE_METHODS.has(method)) return { ok: false, error: `Methode nicht erlaubt: ${method}` };
  try {
    const fn = (engine as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
    let a = args ?? [];
    if (method === 'importPaths') a = [a[0], (p: unknown) => send('import-progress', p), a[1]];
    const result = await fn.apply(engine, a);
    if (method === 'openLibrary' || method === 'createLibrary') rememberLibrary();
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
});

function rememberLibrary(): void {
  const st = engine.status();
  if (st.open && st.root) settings.pushRecent(st.root);
}

ipcMain.handle('app:call', async (_e, method: string, args: unknown[] = []) => {
  try {
    switch (method) {
      case 'info':
        return { ok: true, result: { version: app.getVersion(), platform: process.platform, userData: app.getPath('userData'), isDev } };
      case 'toolchain':
        return { ok: true, result: await toolchainStatus() };
      case 'settings.get':
        return { ok: true, result: settings.all() };
      case 'settings.set':
        settings.set(args[0] as string, args[1]);
        if (args[0] === 'mcp') await restartBridge();
        return { ok: true, result: settings.all() };
      case 'dialog.openDir': {
        const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], title: (args[0] as string) ?? 'Ordner wählen' });
        return { ok: true, result: r.canceled ? null : r.filePaths[0] };
      }
      case 'dialog.openFiles': {
        const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'openDirectory', 'multiSelections'], title: 'Importieren' });
        return { ok: true, result: r.canceled ? [] : r.filePaths };
      }
      case 'dialog.saveFile': {
        const r = await dialog.showSaveDialog(win!, { defaultPath: args[0] as string });
        return { ok: true, result: r.canceled ? null : r.filePath };
      }
      case 'shell.showItem':
        shell.showItemInFolder(args[0] as string);
        return { ok: true, result: null };
      case 'shell.openPath':
        return { ok: true, result: await shell.openPath(args[0] as string) };
      case 'demo.create': {
        const dir = (args[0] as string) ?? path.join(app.getPath('documents'), 'Telemyra Demo-Daten');
        const r = await makeDemoData(dir, { videos: 3, videoSeconds: 8 });
        return { ok: true, result: r };
      }
      case 'proxy.ensure':
        return { ok: true, result: await proxies.ensure(args[0] as string) };
      case 'proxy.status':
        return { ok: true, result: proxies.status(args[0] as string) };
      case 'media.path':
        return { ok: true, result: engine.mediaAbsPath(args[0] as string) };
      case 'ai.status':
        return { ok: true, result: await aiService.status() };
      case 'ai.generateWidget':
        return { ok: true, result: await aiService.generateWidget(args[0] as string, args[1] as string | undefined) };
      case 'bridge.status':
        return { ok: true, result: { ...(bridge?.status() ?? { running: false }), handoffs: bridge?.handoffs() ?? [] } };
      case 'bridge.completeHandoff':
        if (!bridge) throw new Error('Bridge läuft nicht');
        return { ok: true, result: bridge.completeHandoff(args[0] as string, args[1] as Record<string, unknown>) };
      case 'renderOutputDir':
        return { ok: true, result: renderOutputDir() };
      default:
        return { ok: false, error: `unbekannt: ${method}` };
    }
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
});

export function renderOutputDir(): string {
  const d = (settings.get('renderOutputDir') as string | undefined) ?? path.join(app.getPath('videos'), 'Telemyra');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
process.env.TELEMYRA_RENDER_DIR_PROVIDER = '1';
(globalThis as { telemyraRenderDir?: () => string }).telemyraRenderDir = renderOutputDir;

/** tmedia://asset/<id>[?proxy=1] → streams the proxy (if present) or the original, with Range support. */
function registerMediaProtocol(): void {
  protocol.handle('tmedia', async (req) => {
    try {
      const u = new URL(req.url);
      const id = u.pathname.replace(/^\//, '');
      let file: string;
      if (u.hostname === 'asset') {
        const proxy = engine.proxyPath(id);
        file = u.searchParams.get('original') !== '1' && fs.existsSync(proxy) ? proxy : engine.mediaAbsPath(id);
      } else if (u.hostname === 'file') {
        file = decodeURIComponent(u.searchParams.get('p') ?? '');
        const allowed = [engine.isOpen ? engine.cacheDir() : '', renderOutputDir()].filter(Boolean);
        if (!allowed.some((a) => path.resolve(file).startsWith(path.resolve(a)))) return new Response('forbidden', { status: 403 });
      } else return new Response('not found', { status: 404 });
      const st = fs.statSync(file);
      const type = file.toLowerCase().endsWith('.png') ? 'image/png' : file.toLowerCase().endsWith('.jpg') ? 'image/jpeg' : 'video/mp4';
      const range = req.headers.get('range');
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        const start = m?.[1] ? Number(m[1]) : 0;
        const end = m?.[2] ? Math.min(Number(m[2]), st.size - 1) : Math.min(start + (8 << 20) - 1, st.size - 1);
        const stream = fs.createReadStream(file, { start, end });
        return new Response(stream as unknown as ReadableStream, {
          status: 206,
          headers: { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' },
        });
      }
      return new Response(fs.createReadStream(file) as unknown as ReadableStream, { headers: { 'Content-Type': type, 'Content-Length': String(st.size), 'Accept-Ranges': 'bytes' } });
    } catch (e) {
      return new Response(String((e as Error).message), { status: 404 });
    }
  });
}

async function restartBridge(): Promise<void> {
  await bridge?.stop();
  bridge = null;
  const mcp = (settings.get('mcp') as { enabled?: boolean; port?: number; allowWrite?: boolean } | undefined) ?? {};
  let token = settings.get('bridgeToken') as string | undefined;
  if (!token) { token = newBridgeToken(); settings.set('bridgeToken', token); }
  bridge = new HostBridge(engine, {
    port: mcp.port ?? 47831, mcpEnabled: mcp.enabled ?? true, allowWrite: mcp.allowWrite ?? false, token, version: app.getVersion(),
    onLog: (m) => send('log', m),
    onHandoff: (h) => { send('handoff', h); win?.show(); win?.focus(); },
  });
  try { await bridge.start(); } catch (e) { send('log', `Bridge/MCP konnte nicht starten: ${(e as Error).message}`); bridge = null; }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1600, height: 980, minWidth: 1100, minHeight: 700,
    backgroundColor: '#0f1115', title: 'Telemyra', show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.cjs'), contextIsolation: true, sandbox: false, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win?.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  registerMediaProtocol();
  createWindow();
  await restartBridge();
  const last = settings.get('lastLibrary') as string | undefined;
  if (last && fs.existsSync(last) && settings.get('autoOpenLast') !== false) {
    try { engine.openLibrary(last); } catch (e) { send('log', `Letzte Bibliothek konnte nicht geöffnet werden: ${(e as Error).message}`); }
  }
  if (process.env.TELEMYRA_SMOKE) runSmoke();
});

app.on('window-all-closed', () => {
  void bridge?.stop();
  try { engine.closeLibrary(); } catch { /* ignore */ }
  app.quit();
});

/** Automated launch verification: TELEMYRA_SMOKE=<dir> creates a library, imports demo data, writes a report and quits. */
async function runSmoke(): Promise<void> {
  const dir = process.env.TELEMYRA_SMOKE!;
  const report: Record<string, unknown> = { startedAt: new Date().toISOString() };
  try {
    await new Promise((r) => setTimeout(r, 1500));
    report.rendererLoaded = await win!.webContents.executeJavaScript('document.querySelector("#root")?.children.length > 0');
    report.toolchain = await toolchainStatus();
    const demo = await makeDemoData(path.join(dir, 'demo'), { videos: 2, videoSeconds: 3, width: 640, height: 360 });
    engine.createLibrary(path.join(dir, 'lib'), 'Smoke');
    const imp = await engine.importPaths([demo.dir]);
    report.imported = imp.imported.length;
    const day = engine.createSkiday({ localDate: demo.localDate, title: 'Smoke' });
    report.project = engine.getProject(day.projectIds[0]!).mediaIds.length;
    const vid = engine.listMedia({ kind: 'video' })[0]!;
    report.proxy = await proxies.ensure(vid.id);
    report.bridge = bridge?.status();
    await new Promise((r) => setTimeout(r, 1000));
    report.uiText = await win!.webContents.executeJavaScript('document.body.innerText.slice(0, 400)');
    const img = await win!.webContents.capturePage();
    fs.writeFileSync(path.join(dir, 'screenshot.png'), img.toPNG());
    report.ok = true;
  } catch (e) {
    report.ok = false;
    report.error = (e as Error).stack;
  }
  fs.writeFileSync(path.join(dir, 'smoke-report.json'), JSON.stringify(report, null, 2));
  app.quit();
}
