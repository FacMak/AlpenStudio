/** Typed access to the main-process engine via the preload bridge. */
import { useEffect, useRef, useState, useCallback } from 'react';
import type {
  LibraryStatus, MediaDto, SkidayDto, ProjectDto, TelemetrySourceDto, RunDto, SequenceDto, WidgetDto, MapSceneDto, RenderJobDto, ImportResult, ImportProgress,
} from '@alpenstudio/engine/service/engine.ts';
import type { TrackPoint } from '@alpenstudio/engine/service/telemetry.ts';
import type { WidgetDefinition } from '@alpenstudio/engine/widgets/model.ts';
import type { ScanItem } from '@alpenstudio/engine/service/scan.ts';

export type { LibraryStatus, MediaDto, SkidayDto, ProjectDto, TelemetrySourceDto, RunDto, SequenceDto, WidgetDto, MapSceneDto, RenderJobDto, ImportResult, ImportProgress, TrackPoint, WidgetDefinition, ScanItem };

declare global {
  interface Window {
    alpenstudio: {
      engine: (method: string, ...args: unknown[]) => Promise<unknown>;
      app: (method: string, ...args: unknown[]) => Promise<unknown>;
      on: (cb: (channel: string, payload: unknown) => void) => () => void;
      pathForFile: (f: File) => string;
    };
  }
}

const T = () => window.alpenstudio;

export const engine = {
  status: () => T().engine('status') as Promise<LibraryStatus>,
  createLibrary: (dir: string, name: string) => T().engine('createLibrary', dir, name) as Promise<LibraryStatus>,
  openLibrary: (dir: string) => T().engine('openLibrary', dir) as Promise<LibraryStatus>,
  closeLibrary: () => T().engine('closeLibrary') as Promise<void>,
  prepare: (mode: 'size' | 'full') => T().engine('prepareForOtherMachine', mode) as Promise<{ ok: boolean; safeToEject: boolean; blockers: string[]; files: { total: number; bytes: number; missing: string[]; hashMismatch: string[] }; durationMs: number }>,
  scan: (paths: string[]) => T().engine('scan', paths) as Promise<ScanItem[]>,
  importPaths: (paths: string[]) => T().engine('importPaths', paths) as Promise<ImportResult>,
  listMedia: (f: Record<string, unknown> = {}) => T().engine('listMedia', f) as Promise<MediaDto[]>,
  updateMediaOverrides: (id: string, patch: Record<string, unknown>) => T().engine('updateMediaOverrides', id, patch) as Promise<MediaDto>,
  listSkidays: () => T().engine('listSkidays') as Promise<SkidayDto[]>,
  createSkiday: (i: Record<string, unknown>) => T().engine('createSkiday', i) as Promise<SkidayDto>,
  updateSkiday: (id: string, p: Record<string, unknown>) => T().engine('updateSkiday', id, p) as Promise<SkidayDto>,
  suggestSkidays: () => T().engine('suggestSkidays') as Promise<{ localDate: string; mediaCount: number }[]>,
  listProjects: () => T().engine('listProjects') as Promise<ProjectDto[]>,
  createProject: (i: Record<string, unknown>) => T().engine('createProject', i) as Promise<ProjectDto>,
  getProject: (id: string) => T().engine('getProject', id) as Promise<ProjectDto>,
  updateProject: (id: string, p: Record<string, unknown>) => T().engine('updateProject', id, p) as Promise<ProjectDto>,
  addMediaToProject: (id: string, ids: string[]) => T().engine('addMediaToProject', id, ids) as Promise<ProjectDto>,
  removeMediaFromProject: (id: string, ids: string[]) => T().engine('removeMediaFromProject', id, ids) as Promise<ProjectDto>,
  listTelemetrySources: (projectId?: string) => T().engine('listTelemetrySources', projectId) as Promise<TelemetrySourceDto[]>,
  getTrack: (sourceId: string, max = 3000, invalid = false) => T().engine('getTrack', sourceId, max, invalid) as Promise<TrackPoint[]>,
  resolveMetric: (projectId: string, metric: string, opts: Record<string, unknown> = {}) => T().engine('resolveProjectMetric', projectId, metric, opts) as Promise<MetricResolution>,
  setFallbackOverride: (projectId: string, metric: string, a: number, b: number, sourceId: string) => T().engine('setFallbackOverride', projectId, metric, a, b, sourceId) as Promise<void>,
  listNotifications: (projectId?: string) => T().engine('listNotifications', projectId) as Promise<NotificationDto[]>,
  ackNotification: (id: string) => T().engine('ackNotification', id) as Promise<void>,
  estimateSync: (projectId: string, ref: string, tgt: string, opts: Record<string, unknown> = {}) => T().engine('estimateSync', projectId, ref, tgt, opts) as Promise<{ model: { a: number; b: number; originMs: number }; driftPpm: number; residualRmsMs: number; coarse: { lagMs: number; corr: number } }>,
  saveSyncModel: (projectId: string, assetId: string, offsetMs: number, driftPpm: number) => T().engine('saveSyncModel', projectId, assetId, offsetMs, driftPpm, 'manual') as Promise<void>,
  listSync: (projectId: string) => T().engine('listSync', projectId) as Promise<{ assetId: string; offsetMs: number; driftPpm: number; method: string; details: unknown }[]>,
  detectRuns: (projectId: string, sourceId?: string) => T().engine('detectRuns', projectId, sourceId) as Promise<RunDto[]>,
  listRuns: (projectId: string) => T().engine('listRuns', projectId) as Promise<RunDto[]>,
  createSequence: (projectId: string, name?: string) => T().engine('createSequence', projectId, name) as Promise<SequenceDto>,
  listSequences: (projectId: string) => T().engine('listSequences', projectId) as Promise<SequenceDto[]>,
  setSequenceItems: (id: string, items: unknown[]) => T().engine('setSequenceItems', id, items) as Promise<SequenceDto>,
  updateSequence: (id: string, p: Record<string, unknown>) => T().engine('updateSequence', id, p) as Promise<SequenceDto>,
  sequenceFormat: (id: string) => T().engine('sequenceFormat', id) as Promise<{ width: number; height: number; fpsNum: number; fpsDen: number }>,
  listWidgets: (projectId?: string | null) => T().engine('listWidgets', projectId) as Promise<WidgetDto[]>,
  saveWidget: (w: Record<string, unknown>) => T().engine('saveWidget', w) as Promise<WidgetDto>,
  deleteWidget: (id: string) => T().engine('deleteWidget', id) as Promise<void>,
  listWidgetSets: (projectId: string) => T().engine('listWidgetSets', projectId) as Promise<{ id: string; name: string; items: { widgetId: string; z: number; layout: unknown }[] }[]>,
  saveWidgetSet: (i: Record<string, unknown>) => T().engine('saveWidgetSet', i) as Promise<string>,
  listMapScenes: (projectId: string) => T().engine('listMapScenes', projectId) as Promise<MapSceneDto[]>,
  saveMapScene: (s: Record<string, unknown>) => T().engine('saveMapScene', s) as Promise<MapSceneDto>,
  queueRender: (i: Record<string, unknown>) => T().engine('queueRender', i) as Promise<RenderJobDto>,
  listRenderJobs: (projectId?: string) => T().engine('listRenderJobs', projectId) as Promise<RenderJobDto[]>,
  cancelRender: (id: string) => T().engine('cancelRender', id) as Promise<void>,
  libraryEvents: (n = 100) => T().engine('libraryEvents', n) as Promise<{ at: number; host: string; kind: string; details: unknown }[]>,
};

export interface MetricResolution {
  metric: string;
  notifications: { id: string; level: string; startMs: number; endMs: number; reason: string; message: string; usedSourceId: string | null; usedKind: string | null; preferredKind: string }[];
  usage: Record<string, number>;
  pairs: { a: string; b: string; n: number; bias: number; meanAbs: number; rms: number; max: number; unit: string }[];
  grid: number[];
  components: string[];
  series: { sourceId: string; kind: string; coverage: number; values: (number | null)[] }[];
  merged: { origins: string[]; origin: number[]; quality: number[] };
}

export interface NotificationDto { id: string; level: string; kind: string; message: string; data: unknown; acknowledged: boolean; createdUtcMs: number }

export const app = {
  info: () => T().app('info') as Promise<{ version: string; platform: string; userData: string; mcpLauncher: string; renderDefault: string }>,
  alpenmeshStart: () => T().app('alpenmesh.start') as Promise<AlpenMeshStatus>,
  toolchain: () => T().app('toolchain') as Promise<{ ffmpeg: string | null; ffprobe: string | null; nvenc: boolean; videotoolbox: boolean; hwEncoder: 'nvenc' | 'videotoolbox' | null }>,
  settings: () => T().app('settings.get') as Promise<Record<string, unknown>>,
  setSetting: (k: string, v: unknown) => T().app('settings.set', k, v) as Promise<Record<string, unknown>>,
  openDir: (title?: string) => T().app('dialog.openDir', title) as Promise<string | null>,
  openFiles: () => T().app('dialog.openFiles') as Promise<string[]>,
  showItem: (p: string) => T().app('shell.showItem', p) as Promise<void>,
  openPath: (p: string) => T().app('shell.openPath', p) as Promise<string>,
  createDemo: (dir?: string) => T().app('demo.create', dir) as Promise<{ dir: string; files: string[]; localDate: string; resort: string }>,
  ensureProxy: (id: string) => T().app('proxy.ensure', id) as Promise<string>,
  proxyStatus: (id: string) => T().app('proxy.status', id) as Promise<{ exists: boolean; running: boolean }>,
  aiStatus: () => T().app('ai.status') as Promise<{ available: boolean; models: { name: string; sizeGb: number; vision: boolean }[]; loaded: string[]; paused: boolean; defaultModel: string | null; error?: string }>,
  aiWidget: (prompt: string, image?: string) => T().app('ai.generateWidget', prompt, image) as Promise<{ definition: WidgetDefinition; model: string; ms: number }>,
  widgetPreview: (projectId: string, defs: WidgetDefinition[], W: number, H: number, tUtcMs: number, tSec: number) => T().app('widgets.preview', projectId, defs, W, H, tUtcMs, tSec) as Promise<string>,
  importTemplate: (projectId: string, file: string) => T().app('widgets.importTemplate', projectId, file) as Promise<{ source: string; format: string; widgets: { name: string }[]; mapped: string[]; approximated: string[]; notImported: string[]; created: string[] }>,
  installResolveTitle: (o: { projectId: string; startUtcMs: number; endUtcMs: number; name?: string }) => T().app('resolve.installTitle', o) as Promise<{ file: string; name: string; samples: number; missing: number }>,
  scriptExample: () => T().app('widgets.scriptExample') as Promise<string>,
  widgetValidate: (d: unknown) => T().app('widgets.validate', d) as Promise<{ ok: boolean; errors?: string[] }>,
  widgetPresets: () => T().app('widgets.presets') as Promise<{ name: string; type: string; definition: WidgetDefinition }[]>,
  widgetDataRange: (projectId: string) => T().app('widgets.dataRange', projectId) as Promise<[number, number] | null>,
  widgetValues: (projectId: string, t: number) => T().app('widgets.values', projectId, t) as Promise<Record<string, { v: number; q: number } | null>>,
  sequenceUtcAt: (seqId: string, ms: number) => T().app('sequence.utcAt', seqId, ms) as Promise<number | null>,
  bridgeStatus: () => T().app('bridge.status') as Promise<{ running: boolean; port?: number; mcp?: boolean; allowWrite?: boolean; handoffs: HandoffDto[] }>,
  completeHandoff: (token: string, preset: Record<string, unknown>) => T().app('bridge.completeHandoff', token, preset) as Promise<HandoffDto>,
  renderDir: () => T().app('renderOutputDir') as Promise<string>,
  installPlugins: (which: string) => T().app('plugins.install', which) as Promise<{ installed: string[]; notes: string[] }>,
  pluginStatus: () => T().app('plugins.status') as Promise<Record<string, unknown>>,
  track360: (assetId: string, target: unknown, corrections: unknown[]) => T().app('x360.track', assetId, target, corrections) as Promise<{ t: number; yaw: number; pitch: number; conf: number; state: string }[]>,
  mapExport: (opts: Record<string, unknown>) => T().app('map.export', opts) as Promise<string>,
};

export interface AlpenMeshStatus { running: boolean; url: string | null; error: string | null; binary: string | null }

export interface HandoffDto { token: string; host: string; projectId: string | null; widgetSetId: string | null; widgetIds: string[]; status: string; version: number; outputPath: string | null; createdUtcMs: number; context: Record<string, unknown> }

export const mediaUrl = (id: string, original = false) => `tmedia://asset/${id}${original ? '?original=1' : ''}`;
export const fileUrl = (p: string) => `tmedia://file/x?p=${encodeURIComponent(p)}`;

/** Subscribe to engine events. */
export function useEngineEvent(channels: string[], cb: (channel: string, payload: unknown) => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  const key = channels.join(',');
  useEffect(() => window.alpenstudio.on((ch, p) => { if (key.split(',').includes(ch)) ref.current(ch, p); }), [key]);
}

/** Load data and reload on given engine events. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[], events: string[] = []): { data: T | undefined; error: string | null; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn().then((d) => { if (alive) { setData(d); setError(null); } }).catch((e: Error) => { if (alive) setError(e.message); }).finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  useEngineEvent(events, reload);
  return { data, error, reload, loading };
}

export const fmt = {
  date: (ms: number | null | undefined, tz = 'Europe/Vienna') => (ms ? new Intl.DateTimeFormat('de-AT', { timeZone: tz, dateStyle: 'medium' }).format(new Date(ms)) : '–'),
  time: (ms: number | null | undefined, tz = 'Europe/Vienna') => (ms ? new Intl.DateTimeFormat('de-AT', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(ms)) : '–'),
  dateTime: (ms: number | null | undefined, tz = 'Europe/Vienna') => (ms ? new Intl.DateTimeFormat('de-AT', { timeZone: tz, dateStyle: 'short', timeStyle: 'medium' }).format(new Date(ms)) : '–'),
  dur: (ms: number | null | undefined) => {
    if (ms === null || ms === undefined) return '–';
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
  },
  bytes: (b: number | null | undefined) => {
    if (!b) return '–';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
  },
  fps: (n: number | null, d: number | null) => (n && d ? `${(n / d).toFixed(n % d === 0 ? 0 : 2)} fps` : '–'),
  kmh: (ms: number | null | undefined) => (ms === null || ms === undefined ? '–' : `${(ms * 3.6).toFixed(1)} km/h`),
};
