/**
 * 3D ski maps (PoC 4): tiles via an allow-listed read-through cache that lives INSIDE the project
 * (projects/<id>/maps/snapshot → portable, reproducible re-render, offline mode), OSM pistes/lifts
 * via Overpass (cached in the library), Open-Meteo weather (marked "modelliert"), and deterministic
 * export in a hidden offscreen window (antialias off, 2× supersampling, warm-up, settle loop).
 */
import { BrowserWindow, ipcMain, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { Engine, RenderJobDto } from '@alpenstudio/engine/service/engine.ts';
import { TileCache, DEFAULT_ALLOWED_HOSTS } from '@alpenstudio/engine/maps/tilecache.ts';
import { SOURCES, attributionFor, type StyleId } from '@alpenstudio/engine/maps/styles.ts';
import { overpassQuery, overpassToGeoJSON } from '@alpenstudio/engine/maps/osm.ts';
import { openMeteoArchiveUrl, parseOpenMeteo } from '@alpenstudio/engine/maps/weather.ts';
import { ffmpegArgs } from '@alpenstudio/engine/maps/exporter.ts';
import type { Track } from '@alpenstudio/engine/maps/camera.ts';
import type { RenderJob } from '@alpenstudio/engine/maps/scene.ts';
import { ffmpegBin, toolchainStatus, type HwEncoder } from '@alpenstudio/engine/service/probe.ts';
import { isAlpenMeshUrl } from './alpenmesh.ts';

export const RESORT_BBOX: Record<string, { name: string; bbox: [number, number, number, number]; center: [number, number] }> = {
  saalbach: { name: 'Skicircus Saalbach Hinterglemm Leogang Fieberbrunn', bbox: [47.36, 12.48, 47.48, 12.82], center: [12.6364, 47.3913] },
  flachau: { name: 'Salzburger Sportwelt (Flachau/Zauchensee)', bbox: [47.26, 13.2, 47.41, 13.52], center: [13.3922, 47.3434] },
  zauchensee: { name: 'Salzburger Sportwelt (Flachau/Zauchensee)', bbox: [47.26, 13.2, 47.41, 13.52], center: [13.4566, 47.2853] },
};

const caches = new Map<string, TileCache>();
let activeProject: string | null = null;

function cacheFor(engine: Engine, projectId: string): TileCache {
  const root = engine.library.abs(`projects/${projectId}/maps/snapshot`);
  let c = caches.get(root);
  if (!c) {
    c = new TileCache(root, {
      allowedHosts: DEFAULT_ALLOWED_HOSTS,
      fetcher: (u) => fetch(u, { headers: { 'User-Agent': 'AlpenStudio/0.1 (private, non-commercial)' } }),
    });
    for (const s of Object.values(SOURCES)) c.registerSource(s.id, s.tiles[0]!, s.licence, s.attribution);
    caches.set(root, c);
  }
  const p = engine.getProject(projectId);
  c.offline = (p.settings.mapsOffline as boolean | undefined) === true;
  return c;
}

export function registerMapProtocols(engine: Engine): void {
  // All https from renderers goes through the allow-listed tile cache; nothing else reaches the internet.
  session.defaultSession.protocol.handle('https', async (req) => {
    if (!engine.isOpen || !activeProject) return new Response(null, { status: 409 });
    const c = cacheFor(engine, activeProject);
    const r = await c.get(req.url);
    if (!r) return new Response(null, { status: c.offline ? 504 : 404 });
    if (r.status === 'fetched' && (c.stats.fetched % 50 === 0)) c.saveManifest();
    return new Response(r.body as unknown as BodyInit, { headers: { 'content-type': r.contentType, 'access-control-allow-origin': '*' } });
  });
  // Plain http: blocked, except the local AlpenMesh Player (Go program on 127.0.0.1, token-protected). It is reached
  // natively (not via a protocol handler) so uploads/downloads of music files stream without detour through JS.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*'] }, (d, cb) => cb({ cancel: !isAlpenMeshUrl(d.url) }));
}

async function osmData(engine: Engine, resortId: string): Promise<{ pistes: unknown; lifts: unknown; cached: boolean }> {
  const r = RESORT_BBOX[resortId] ?? RESORT_BBOX.saalbach!;
  const key = resortId === 'zauchensee' ? 'flachau' : resortId;
  const file = engine.library.abs(`assets/maps/osm/${key}.geojson.json`);
  if (fs.existsSync(file)) return { ...(JSON.parse(fs.readFileSync(file, 'utf8')) as { pistes: unknown; lifts: unknown }), cached: true };
  // Public Overpass instances are frequently overloaded (502/504/429) → retry + mirrors, polite pacing.
  const endpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
  let json: { elements?: never[] } | null = null;
  let lastErr = '';
  for (let attempt = 0; attempt < 6 && !json; attempt++) {
    const url = endpoints[attempt % endpoints.length]!;
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'User-Agent': 'AlpenStudio/0.1 (private, non-commercial)' },
        body: 'data=' + encodeURIComponent(overpassQuery(r.bbox)), signal: AbortSignal.timeout(150_000),
      });
      if (res.ok) json = (await res.json()) as { elements?: never[] };
      else lastErr = `${new URL(url).host} ${res.status}`;
    } catch (e) { lastErr = `${new URL(url).host}: ${(e as Error).message}`; }
    if (!json) await new Promise((ok) => setTimeout(ok, 3000 * (attempt + 1)));
  }
  if (!json) throw new Error(`Pisten/Lifte (Overpass) nicht abrufbar: ${lastErr}`);
  const gj = overpassToGeoJSON(json);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...gj, fetchedAt: new Date().toISOString(), attribution: '© OpenStreetMap contributors (ODbL)' }));
  return { ...gj, cached: false };
}

async function weatherFor(engine: Engine, projectId: string, lat: number, lon: number, date: string): Promise<unknown> {
  const file = engine.library.abs(`projects/${projectId}/maps/weather-${date}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const url = openMeteoArchiveUrl(lat, lon, date);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const w = parseOpenMeteo(await res.json(), url, lat, lon);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(w));
  return w;
}

/** Telemetry run → map track (quality flags preserved). */
export function runTrack(engine: Engine, projectId: string, runId: string): Track {
  const run = engine.listRuns(projectId).find((r) => r.id === runId);
  if (!run) throw new Error('Run nicht gefunden');
  const sourceId = (run.stats as { sourceId?: string }).sourceId ?? engine.getProject(projectId).telemetrySourceIds[0];
  if (!sourceId) throw new Error('Keine Telemetrie für Run');
  const pts = engine.getTrack(sourceId as string, 40000).filter((p) => p.t >= run.startUtcMs && p.t <= run.endUtcMs);
  if (pts.length < 5) throw new Error('Zu wenige GPS-Punkte im Run');
  return {
    points: pts.map((p) => ({ tMs: p.t, lat: p.lat, lon: p.lon, ele: p.ele ?? 0, speed: p.speed ?? 0 })),
    quality: pts.map((p) => p.q),
    meta: { piste: run.name ?? 'Abfahrt', difficulty: 'unknown', runId },
  };
}

// ------------------------------------------------------------------ export

interface Current { data: unknown; ff: ReturnType<typeof spawn>; frames: number; done: number; onProgress: (p: number) => void; resolve: (info: { error?: string }) => void }
let current: Current | null = null;

export function registerMapIpc(engine: Engine, rendererIndex: string, preload: string): void {
  ipcMain.handle('map:call', async (_e, method: string, args: unknown[] = []) => {
    try {
      switch (method) {
        case 'setProject': activeProject = (args[0] as string) ?? null; return { ok: true, result: null };
        case 'osm': return { ok: true, result: await osmData(engine, args[0] as string) };
        case 'weather': return { ok: true, result: await weatherFor(engine, args[0] as string, args[1] as number, args[2] as number, args[3] as string) };
        case 'track': return { ok: true, result: runTrack(engine, args[0] as string, args[1] as string) };
        case 'resorts': return { ok: true, result: RESORT_BBOX };
        case 'attribution': return { ok: true, result: attributionFor(args[0] as StyleId) };
        case 'snapshot': {
          const c = cacheFor(engine, args[0] as string);
          c.saveManifest();
          const v = args[1] === 'verify' ? c.verify() : null;
          return { ok: true, result: { ...c.totals(), offline: c.offline, stats: c.stats, verify: v } };
        }
        default: return { ok: false, error: `unbekannt: ${method}` };
      }
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  ipcMain.handle('mapexport:job', () => current?.data ?? null);
  ipcMain.handle('mapexport:frame', async (_e, _meta: unknown, buf: ArrayBuffer) => {
    const c = current;
    if (!c) return;
    const bytes = Buffer.from(buf);
    if (!c.ff.stdin!.write(bytes)) await new Promise((ok) => c.ff.stdin!.once('drain', ok));
    c.done++;
    if (c.done % 5 === 0) c.onProgress(Math.min(0.99, c.done / c.frames));
  });
  ipcMain.handle('mapexport:done', (_e, info: { error?: string }) => current?.resolve(info));
  ipcMain.handle('mapexport:log', (_e, m: string) => console.log('[map-export]', m));

  rendererPaths = { index: rendererIndex, preload };
}

let rendererPaths = { index: '', preload: '' };

let mapHw: HwEncoder | undefined;

export async function runMapJob(engine: Engine, job: RenderJobDto, out: string, onProgress: (p: number) => void, signal: AbortSignal): Promise<string> {
  const p = job.preset as Record<string, unknown>;
  const pid = job.projectId;
  activeProject = pid;
  const track = runTrack(engine, pid, p.runId as string);
  const resortId = (p.resortId as string) ?? 'saalbach';
  const { pistes, lifts } = await osmData(engine, resortId);
  const durTrackMs = track.points[track.points.length - 1]!.tMs - track.points[0]!.tMs;
  const speedup = (p.speedup as number) ?? 1;
  const fps = (p.fps as number) ?? 30;
  const alpha = p.alpha === true;
  let weather: unknown = null;
  if (p.weather !== false) {
    try {
      const date = new Date(track.points[0]!.tMs).toISOString().slice(0, 10);
      weather = await weatherFor(engine, pid, track.points[0]!.lat, track.points[0]!.lon, date);
    } catch { weather = null; }
  }
  const rj: RenderJob = {
    id: job.id, resort: resortId, style: ((p.style as StyleId) ?? 'topo-light'), mode: alpha ? 'alpha' : 'full',
    width: (p.width as number) ?? 1920, height: (p.height as number) ?? 1080, fps, durationS: Math.max(1, durTrackMs / 1000 / speedup),
    trackOffsetMs: 0, speedup, exaggeration: (p.exaggeration as number) ?? 1.5,
    camera: (p.camera as RenderJob['camera']) ?? { kind: 'follow', follow: { zoom: 14.9, pitch: 60, lookAheadMs: 2000, centerSmoothMs: 3000 } },
    outputs: [alpha ? 'prores4444' : 'mp4'], card: p.card !== false, antialias: false, supersample: 2, warmup: true, settle: true,
  };
  const cache = cacheFor(engine, pid);
  const frames = Math.round(rj.durationS * rj.fps);
  const outDir = path.dirname(out);
  const base = path.basename(out).replace(/(\.prores4444)?\.(mov|mp4)$/, '');
  // Karten-MP4: NVENC wie bisher (Windows), sonst x264 – der WebGL-Renderer ist der Engpass, nicht der Encoder
  // (VideoToolbox bewusst nicht: ein Fehlstart ließe sich hier nicht wiederholen, ohne alle Frames neu zu rendern).
  if (mapHw === undefined) mapHw = (await toolchainStatus()).hwEncoder === 'nvenc' ? 'nvenc' : null;
  const args = ffmpegArgs({ width: rj.width, height: rj.height, fps: rj.fps, outDir, base, outputs: rj.outputs, hw: mapHw });
  const ff = spawn(ffmpegBin(), args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let err = '';
  ff.stderr!.on('data', (d) => { err = (err + d).slice(-3000); });
  const ffDone = new Promise<number>((ok) => ff.on('close', (c) => ok(c ?? 1)));
  let resolve!: (i: { error?: string }) => void;
  const done = new Promise<{ error?: string }>((r) => { resolve = r; });
  current = { data: { job: rj, track, pistes, lifts, weather, attribution: attributionFor(rj.style) }, ff, frames, done: 0, onProgress, resolve };
  const win = new BrowserWindow({
    width: rj.width, height: rj.height, show: false, transparent: true, frame: false, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: false, preload: rendererPaths.preload },
  });
  win.webContents.setFrameRate(60);
  const onAbort = () => resolve({ error: 'cancelled' });
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    await win.loadFile(rendererPaths.index, { hash: 'map-export' });
    const info = await done;
    ff.stdin!.end();
    const code = await ffDone;
    cache.saveManifest();
    if (info.error === 'cancelled') { ff.kill('SIGKILL'); throw new Error('cancelled'); }
    if (info.error) throw new Error(`Karten-Export: ${info.error}`);
    if (code !== 0) throw new Error(`ffmpeg ${code}: ${err.split('\n').slice(-3).join(' | ')}`);
  } finally {
    signal.removeEventListener('abort', onAbort);
    win.destroy();
    current = null;
  }
  return alpha ? path.join(outDir, `${base}.prores4444.mov`) : path.join(outDir, `${base}.mp4`);
}
