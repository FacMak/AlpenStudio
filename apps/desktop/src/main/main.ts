/**
 * AlpenStudio – Electron main process.
 * Hosts the single Engine instance (single writer per library), exposes it to the renderer via a
 * whitelisted IPC bridge, serves media to <video> via the `tmedia://` protocol (range requests),
 * runs proxy generation, the render queue and the local MCP server.
 */
import { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu, type MenuItemConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from '@alpenstudio/engine/service/engine.ts';
import { toolchainStatus } from '@alpenstudio/engine/service/probe.ts';
import { makeDemoData } from '@alpenstudio/engine/service/demo.ts';
import { Settings } from './settings.ts';
import { trackTarget } from '@alpenstudio/engine/x360/service.ts';
import { ProxyService } from './proxy.ts';
import { createRenderExecutor, setMapJobRunner } from './render.ts';
import { registerMapProtocols, registerMapIpc, runMapJob } from './maps.ts';
import { HostBridge, newBridgeToken } from './bridge.ts';
import { aiService } from './ai.ts';
import { AlpenMeshSidecar, sidecarCandidates, isAlpenMeshUrl } from './alpenmesh.ts';
import { renderFramePNG, providerFor, sequenceTimeMapper, ScriptHost } from '@alpenstudio/engine/render/widgetRender.ts';
import { importTemplateFile } from '@alpenstudio/engine/widgets/templates/import.ts';
import { installResolveSpeedTitle } from '@alpenstudio/engine/bridge/http.ts';
import { SCRIPT_EXAMPLE } from '@alpenstudio/engine/widgets/sandbox.ts';
import { presetWidgets, validateWidgetDefinition, type WidgetDefinition } from '@alpenstudio/engine/widgets/model.ts';
import type { TelemetryDataProvider } from '@alpenstudio/engine/widgets/data.ts';


const isDev = process.argv.includes('--dev');
const isMac = process.platform === 'darwin';
// macOS: Aus dem Finder gestartete Apps bekommen nur /usr/bin:/bin:/usr/sbin:/sbin. FFmpeg/ffprobe (Homebrew) und
// Ollama liegen unter /opt/homebrew/bin (Apple Silicon) bzw. /usr/local/bin (Intel) – vorne anhängen, falls fehlend.
if (isMac) {
  const have = (process.env.PATH ?? '').split(':').filter(Boolean);
  const add = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'].filter((d) => !have.includes(d));
  process.env.PATH = [...add, ...have].join(':');
}
const engine = new Engine();
// Umbenennung Telemyra -> AlpenStudio (03.12.2026): Einstellungen (Bridge-Token, letzte Bibliothek, MCP, Render-Ordner)
// beim ersten Start einmalig aus dem alten Ordner übernehmen. Der alte Ordner bleibt unverändert.
function migrateLegacySettings(): void {
  const target = path.join(app.getPath('userData'), 'settings.json');
  const legacy = path.join(app.getPath('appData'), 'Telemyra', 'settings.json');
  try {
    if (!fs.existsSync(target) && fs.existsSync(legacy)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(legacy, target);
    }
  } catch { /* best effort: ohne Übernahme startet die App mit Standardeinstellungen */ }
}
migrateLegacySettings();
const settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
const proxies = new ProxyService(engine);
const providers = new Map<string, TelemetryDataProvider>();
function provider(projectId: string): TelemetryDataProvider {
  let p = providers.get(projectId);
  if (!p) { p = providerFor(engine, projectId); providers.set(projectId, p); }
  return p;
}
engine.on('projects-changed', () => providers.clear());
engine.on('library', () => providers.clear());
let win: BrowserWindow | null = null;
let bridge: HostBridge | null = null;
const alpenmesh = new AlpenMeshSidecar(() => sidecarCandidates(process.resourcesPath, app.isPackaged, __dirname), (st) => send('alpenmesh', st));
let previewScripts: ScriptHost | null = null;
let previewScriptKey = '';

engine.setRenderExecutor(createRenderExecutor({ ai: aiService, onLog: (m) => send('log', m) }));
setMapJobRunner(runMapJob);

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
  // nach dem Schließen des Fensters (Beenden) kommen noch Ereignisse, z. B. vom AlpenMesh-Programm: dann verwerfen
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('engine:event', channel, payload);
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
        return { ok: true, result: { version: app.getVersion(), platform: process.platform, userData: app.getPath('userData'), isDev, mcpLauncher: mcpLauncher(), renderDefault: path.join(app.getPath('videos'), 'AlpenStudio') } };
      case 'alpenmesh.start':
        return { ok: true, result: await alpenmesh.start() };
      case 'alpenmesh.status':
        return { ok: true, result: alpenmesh.status() };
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
        // args[0] = übergeordneter Ordner; der Unterordner wird hier plattformgerecht angehängt
        const dir = path.join((args[0] as string | undefined) ?? app.getPath('documents'), 'AlpenStudio Demo-Daten');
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
      case 'widgets.preview': {
        const [projectId, defs, W, H, tUtcMs, tSec] = args as [string, WidgetDefinition[], number, number, number, number];
        const key = defs.filter((d) => d.type === 'script').map((d) => d.script?.code ?? '').join('\u0000');
        if (key !== previewScriptKey) { previewScripts?.dispose(); previewScripts = await ScriptHost.prepare(defs); previewScriptKey = key; }
        const png = renderFramePNG(defs, W, H, provider(projectId), tUtcMs, tSec, previewScripts ?? undefined);
        return { ok: true, result: `data:image/png;base64,${png.toString('base64')}` };
      }
      case 'widgets.importTemplate': {
        const [projectId, file] = args as [string, string];
        const r = importTemplateFile(file);
        const created = r.widgets.map((w) => engine.saveWidget({ projectId, name: `${w.name} (Vorlage)`, type: w.definition.type, definition: w.definition as unknown as Record<string, unknown> }));
        engine.audit('template.import', { file: path.basename(file), format: r.format, widgets: created.length });
        return { ok: true, result: { ...r, created: created.map((c) => c.id) } };
      }
      case 'resolve.installTitle':
        return { ok: true, result: installResolveSpeedTitle(engine, args[0] as { projectId: string; startUtcMs: number; endUtcMs: number; name?: string }) };
      case 'widgets.scriptExample':
        return { ok: true, result: SCRIPT_EXAMPLE };
      case 'widgets.validate':
        return { ok: true, result: validateWidgetDefinition(args[0]) };
      case 'widgets.presets':
        return { ok: true, result: presetWidgets() };
      case 'widgets.dataRange':
        return { ok: true, result: provider(args[0] as string).range() };
      case 'widgets.values': {
        const prov = provider(args[0] as string);
        const t = args[1] as number;
        const out: Record<string, unknown> = {};
        for (const s of ['speed', 'altitude', 'heart_rate', 'gforce', 'vertical_speed', 'distance'] as const) out[s] = prov.value(s, t);
        return { ok: true, result: out };
      }
      case 'sequence.utcAt':
        return { ok: true, result: sequenceTimeMapper(engine, args[0] as string)(args[1] as number) };
      case 'x360.track': {
        const [assetId, target, corrections] = args as [string, { t: number; yaw: number; pitch: number; sizeDeg: number }, { t: number; yaw: number; pitch: number }[]];
        const m = engine.getMedia(assetId);
        const fps = m.fpsNum && m.fpsDen ? m.fpsNum / m.fpsDen : 30;
        const file = fs.existsSync(engine.proxyPath(assetId)) ? engine.proxyPath(assetId) : engine.mediaAbsPath(assetId);
        const res = await trackTarget(file, { fps, target, corrections, durationMs: m.durationMs ?? 0, onProgress: (p) => send('x360-progress', { assetId, progress: p }) });
        return { ok: true, result: res.map((r) => ({ t: r.t, yaw: r.yaw, pitch: r.pitch, conf: r.conf, state: r.state })) };
      }
      case 'plugins.install': {
        const target = (args[0] as string) ?? 'all';
        const uninstall = args[1] === 'uninstall';
        const { execFile } = await import('node:child_process');
        const [cmd, cmdArgs] = isMac
          ? ['/bin/bash', [pluginsDir('install.sh'), target, ...(uninstall ? ['--uninstall'] : [])]]
          : ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', pluginsDir('install.ps1'), '-Target', target, ...(uninstall ? ['-Uninstall'] : [])]];
        const out = await new Promise<string>((ok, fail) => execFile(cmd, cmdArgs, { windowsHide: true }, (e, so, se) => (e ? fail(new Error(se || e.message)) : ok(so))));
        return { ok: true, result: { installed: [target], notes: out.trim().split(/\r?\n/) } };
      }
      case 'plugins.status': {
        const ex = (p: string) => fs.existsSync(p);
        const p = pluginPaths();
        return { ok: true, result: {
          afterEffectsPanel: ex(path.join(p.cep, 'com.alpenstudio.panel')),
          resolveWorkflowIntegration: ex(path.join(p.resolveWi, 'com.alpenstudio.workflow')),
          resolveOGrafTitle: ex(path.join(p.resolveTitles, 'AlpenStudio')),
          pocTestPluginsPresent: ex(path.join(p.cep, 'com.telemyra.poc')) || ex(path.join(p.resolveWi, 'com.telemyra.poc')),
          bridgePort: settings.get('bridgeActivePort') ?? null,
          source: pluginsDir(''),
        } };
      }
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

/** Installationsorte der Host-Plugins (Windows wie install.ps1, macOS wie install.sh). */
function pluginPaths(): { cep: string; resolveWi: string; resolveTitles: string } {
  if (isMac) {
    const home = app.getPath('home');
    return {
      cep: path.join(home, 'Library', 'Application Support', 'Adobe', 'CEP', 'extensions'),
      resolveWi: path.join('/Library', 'Application Support', 'Blackmagic Design', 'DaVinci Resolve', 'Workflow Integration Plugins'),
      resolveTitles: path.join(home, 'Library', 'Application Support', 'Blackmagic Design', 'DaVinci Resolve', 'Fusion', 'Templates', 'Edit', 'Titles'),
    };
  }
  const appdata = process.env.APPDATA ?? '';
  const pd = process.env.ProgramData ?? 'C:\\ProgramData';
  return {
    cep: path.join(appdata, 'Adobe', 'CEP', 'extensions'),
    resolveWi: path.join(pd, 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'Workflow Integration Plugins'),
    resolveTitles: path.join(appdata, 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'Fusion', 'Templates', 'Edit', 'Titles'),
  };
}

/** MCP-stdio-Starter der installierten App (für „claude mcp add“). */
function mcpLauncher(): string {
  const f = isMac ? 'alpenstudio-mcp.sh' : 'alpenstudio-mcp.cmd';
  return app.isPackaged ? path.join(process.resourcesPath, f) : path.join(__dirname, '..', '..', 'build', f);
}

function pluginsDir(f: string): string {
  const packaged = path.join(process.resourcesPath, 'plugins', f);
  return app.isPackaged && fs.existsSync(path.dirname(packaged)) ? packaged : path.join(__dirname, '..', '..', '..', '..', 'plugins', f);
}

export function renderOutputDir(): string {
  const d = (settings.get('renderOutputDir') as string | undefined) ?? path.join(app.getPath('videos'), 'AlpenStudio');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
process.env.ALPENSTUDIO_RENDER_DIR_PROVIDER = '1';
(globalThis as { alpenstudioRenderDir?: () => string }).alpenstudioRenderDir = renderOutputDir;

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
  const base = mcp.port ?? 47831;
  for (let port = base; port < base + 10; port++) {
    bridge = new HostBridge(engine, {
      port, mcpEnabled: mcp.enabled ?? true, allowWrite: mcp.allowWrite ?? false, token, version: app.getVersion(),
      onLog: (m) => send('log', m),
      onHandoff: (h) => { send('handoff', h); win?.show(); win?.focus(); },
    });
    try {
      await bridge.start();
      settings.set('bridgeActivePort', port);
      if (port !== base) send('log', `Port ${base} belegt – Bridge/MCP läuft auf ${port}`);
      return;
    } catch (e) {
      bridge = null;
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') { send('log', `Bridge/MCP konnte nicht starten: ${(e as Error).message}`); return; }
    }
  }
  send('log', 'Bridge/MCP: keine freien Ports');
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1600, height: 980, minWidth: 1100, minHeight: 700,
    backgroundColor: '#0f1115', title: 'AlpenStudio', show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.cjs'), contextIsolation: true, sandbox: false, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win?.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
}

/** macOS braucht ein App-Menü, sonst funktionieren Cmd+C/V/X/A/Z und Cmd+Q nicht. Windows: kein Menü (wie bisher). */
function appMenu(): Menu | null {
  if (!isMac) return null;
  const tpl: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'Darstellung', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(isDev ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions] : [])] },
    { role: 'windowMenu' },
  ];
  return Menu.buildFromTemplate(tpl);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(appMenu());
  registerMediaProtocol();
  registerMapProtocols(engine);
  registerMapIpc(engine, path.join(__dirname, '..', 'renderer', 'index.html'), path.join(__dirname, '..', 'preload', 'preload.cjs'));
  createWindow();
  await restartBridge();
  const last = settings.get('lastLibrary') as string | undefined;
  if (last && fs.existsSync(last) && settings.get('autoOpenLast') !== false) {
    try { engine.openLibrary(last); } catch (e) { send('log', `Letzte Bibliothek konnte nicht geöffnet werden: ${(e as Error).message}`); }
  }
  if (process.env.ALPENSTUDIO_SMOKE) runSmoke();
});

// AlpenMesh-Programm vor dem eigentlichen Beenden stoppen (sonst hängt Electron beim Herunterfahren)
app.on('before-quit', (e) => {
  if (!alpenmesh.isRunning) return;
  e.preventDefault();
  void alpenmesh.stop().then(() => app.quit());
});

app.on('window-all-closed', () => {
  void bridge?.stop();
  try { engine.closeLibrary(); } catch { /* ignore */ }
  app.quit();
});

/** Automated launch verification: ALPENSTUDIO_SMOKE=<dir> creates a library, imports demo data, writes a report and quits. */
async function runSmoke(): Promise<void> {
  const dir = process.env.ALPENSTUDIO_SMOKE!;
  const report: Record<string, unknown> = { startedAt: new Date().toISOString() };
  try {
    await new Promise((r) => setTimeout(r, 1500));
    report.rendererLoaded = await win!.webContents.executeJavaScript('document.querySelector("#root")?.children.length > 0');
    // ohne Bibliothek: Startseite + AlpenMesh Player erreichbar
    report.navWithoutLibrary = await win!.webContents.executeJavaScript('[...document.querySelectorAll("button.nav")].map(b => b.textContent)');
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
    if (process.env.ALPENSTUDIO_SMOKE_MAPS) {
      // map label evidence: render short clips per style with a rotated follow camera, extract frames
      const pid = day.projectIds[0]!;
      const slopes = engine.listTelemetrySources(pid).find((x) => x.format === 'slopes')!;
      const run = engine.detectRuns(pid, slopes.id).find((r) => r.kind === 'run')!;
      const out: Record<string, unknown> = {};
      for (const style of process.env.ALPENSTUDIO_SMOKE_MAPS.split(',')) {
        const j = engine.queueRender({ projectId: pid, preset: { kind: 'map', runId: run.id, resortId: 'saalbach', style, speedup: 40, width: 1280, height: 720, fps: 10, card: false, weather: false,
          camera: { kind: 'follow', follow: { zoom: 14.2, pitch: 62, bearingOffset: 180, lookAheadMs: 2000, centerSmoothMs: 3000 } } } });
        const t0 = Date.now();
        while (Date.now() - t0 < 600_000 && !['done', 'failed'].includes(engine.getRenderJob(j.id).status)) await new Promise((r) => setTimeout(r, 1000));
        const x = engine.getRenderJob(j.id);
        out[style] = { status: x.status, error: x.error, file: x.outputName };
      }
      report.maps = out;
    }
    if (process.env.ALPENSTUDIO_SMOKE_FULL) {
      const pid = day.projectIds[0]!;
      const slopes = engine.listTelemetrySources(pid).find((x) => x.format === 'slopes')!;
      const runs = engine.detectRuns(pid, slopes.id);
      report.runs = runs.length;
      const vids = engine.listMedia({ kind: 'video' });
      const seq = engine.createSequence(pid, 'Smoke');
      engine.setSequenceItems(seq.id, vids.map((v) => ({ assetId: v.id, inMs: 200, outMs: 2600 })));
      const ws = presetWidgets().map((p) => engine.saveWidget({ projectId: pid, name: p.name, type: p.type, definition: p.definition as unknown as Record<string, unknown> }));
      // programmable widget (QuickJS sandbox) must also work in the bundled/packaged app
      ws.push(engine.saveWidget({ projectId: pid, name: 'Skript', type: 'script', definition: { version: 1, type: 'script', layout: { x: 0.05, y: 0.3, w: 0.3, h: 0.1, anchor: 'tl' }, script: { code: SCRIPT_EXAMPLE } } }));
      const setId = engine.saveWidgetSet({ projectId: pid, name: 'Smoke', items: ws.map((w, z) => ({ widgetId: w.id, z, layout: {} })) });
      const run = runs.find((r) => r.kind === 'run')!;
      const jobs = [
        engine.queueRender({ projectId: pid, sequenceId: seq.id, preset: { kind: 'montage+widgets', widgetSetId: setId, codec: 'hevc' } }),
        engine.queueRender({ projectId: pid, preset: { kind: 'widget-alpha', widgetIds: ws.map((w) => w.id), startUtcMs: run.startUtcMs, endUtcMs: run.startUtcMs + 3000, width: 1920, height: 1080, fpsNum: 30, fpsDen: 1, format: 'prores4444' } }),
        engine.queueRender({ projectId: pid, preset: { kind: 'map', runId: run.id, resortId: 'saalbach', style: 'topo-light', speedup: 16, width: 1280, height: 720, fps: 30 } }),
      ];
      const t0 = Date.now();
      while (Date.now() - t0 < 900_000) {
        const st = jobs.map((j) => engine.getRenderJob(j.id));
        if (st.every((j) => ['done', 'failed', 'cancelled'].includes(j.status))) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      {
        const { ScriptHost: SH } = await import('@alpenstudio/engine/widgets/sandbox.ts');
        const host = await SH.prepare([engine.getWidget(ws[ws.length - 1]!.id).definition as unknown as WidgetDefinition]);
        const box = host.get(SCRIPT_EXAMPLE);
        report.scriptSandbox = box instanceof Error ? `FEHLER ${box.message}` : box ? `ok (${box.frame({ speed: { v: 10, q: 0 } }, 0, 300, 100).length} ops)` : 'fehlt';
        host.dispose();
      }
      report.jobs = jobs.map((j) => { const x = engine.getRenderJob(j.id); return { kind: x.preset.kind, status: x.status, error: x.error, out: x.outputName, s: x.finishedUtcMs && x.startedUtcMs ? (x.finishedUtcMs - x.startedUtcMs) / 1000 : null }; });
      const port = settings.get('bridgeActivePort');
      report.bridgeHttp = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    }
    await new Promise((r) => setTimeout(r, 1000));
    report.uiText = await win!.webContents.executeJavaScript('document.body.innerText.slice(0, 400)');
    if (process.env.ALPENSTUDIO_SMOKE_UI) {
      const errors: string[] = [];
      win!.webContents.on('console-message', (e) => { const ev = e as unknown as { level: string; message: string }; if (ev.level === 'error') errors.push(ev.message.slice(0, 300)); });
      const views = ['Übersicht', 'Import-Center', 'Medienpool', 'Skitage & Projekte', 'Telemetrie & Sync', 'Clip-Montage', 'Widgets & KI', '3D-Skikarten', '360° Reframing', 'Render-Queue', 'Einstellungen'];
      const shots: Record<string, string> = {};
      for (const v of views) {
        await win!.webContents.executeJavaScript(`[...document.querySelectorAll('button.nav')].find(b => b.textContent.includes(${JSON.stringify(v)}))?.click()`);
        await new Promise((r) => setTimeout(r, v === '3D-Skikarten' ? 9000 : 2500));
        const img = await win!.webContents.capturePage();
        const f = path.join(dir, `view-${views.indexOf(v)}.png`);
        fs.writeFileSync(f, img.toPNG());
        shots[v] = (await win!.webContents.executeJavaScript('document.querySelector(".content")?.innerText.slice(0, 160) ?? ""')) as string;
      }
      report.views = shots;
      report.consoleErrors = errors;
    }
    if (process.env.ALPENSTUDIO_SMOKE_ALPENMESH) report.alpenmesh = await smokeAlpenMesh(dir);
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

/** Smoke: Bereich „AlpenMesh Player“ öffnen, auf die Verbindung zum Gerät (oder Simulator, AM_PORT) warten. */
async function smokeAlpenMesh(dir: string): Promise<Record<string, unknown>> {
  await win!.webContents.executeJavaScript(`[...document.querySelectorAll('button.nav')].find(b => b.textContent.includes('AlpenMesh'))?.click()`);
  const out: Record<string, unknown> = {};
  const t0 = Date.now();
  let conn = '';
  while (Date.now() - t0 < 20_000) {
    await new Promise((r) => setTimeout(r, 1000));
    const frame = win!.webContents.mainFrame.framesInSubtree.find((f) => isAlpenMeshUrl(f.url));
    if (!frame) continue;
    conn = (await frame.executeJavaScript('document.querySelector("#hConn")?.textContent ?? ""').catch(() => '')) as string;
    if (conn.includes('Verbunden')) {
      await new Promise((r) => setTimeout(r, 2000));
      out.device = await frame.executeJavaScript('({ name: document.querySelector("#hName")?.textContent, state: document.querySelector("#pState")?.textContent, battery: document.querySelector("#bPct")?.textContent, tracks: document.querySelector("#cTracks")?.textContent, embedded: document.documentElement.classList.contains("embed") })');
      break;
    }
  }
  out.connection = conn;
  out.status = alpenmesh.status();
  out.title = await win!.webContents.executeJavaScript('document.querySelector(".topbar h1")?.textContent');
  fs.writeFileSync(path.join(dir, 'alpenmesh.png'), (await win!.webContents.capturePage()).toPNG());
  // Bereich wechseln und zurück: Oberfläche bleibt geladen (kein Neustart der Verbindung)
  await win!.webContents.executeJavaScript(`[...document.querySelectorAll('button.nav')].find(b => b.textContent.includes('Einstellungen'))?.click()`);
  await new Promise((r) => setTimeout(r, 800));
  out.keptAfterSwitch = await win!.webContents.executeJavaScript('!!document.querySelector(".alpenmesh iframe")');
  return out;
}
