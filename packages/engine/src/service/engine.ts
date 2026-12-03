/**
 * AlpenStudio production engine – the single writer per library (PoC 1 recommendation).
 * UI (Electron IPC), MCP server and host-plugin bridge all call into one Engine instance.
 * All results are plain JSON-serialisable objects.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { createLibrary, openLibrary, isLibraryRoot, type Library } from '../library/library.ts';
import { prepareForOtherMachine, type PrepareReport } from '../library/prepare.ts';
import { uuidv7 } from '../library/ids.ts';
import { tx } from '../library/db.ts';
import { libraryCacheDir } from '../library/cache.ts';
import { probe, type ProbeInfo } from './probe.ts';
import {
  detectTelemetryFormat, parseTelemetryFile, saveTlmy, loadTlmy, sourceTimeRange, trackOf, detectRuns,
  deviceKindFor, type TelemetryFormat, type TrackPoint,
} from './telemetry.ts';
import type { TelemetrySource, SourceKind } from '../telemetry/model.ts';
import { resolveMetric, type Metric } from '../telemetry/fallback.ts';
import { estimateSync, speedSeries, altitudeSeries, type Anchor } from '../telemetry/sync.ts';
import { scanPaths, classifyFile, type ScanItem } from './scan.ts';

export type MediaKind = 'video' | 'audio' | 'image' | 'telemetry' | 'graphic' | 'font' | 'template' | 'map';

export interface MediaDto {
  id: string;
  kind: MediaKind;
  status: 'importing' | 'ready' | 'missing';
  name: string;
  label: string | null;
  relPath: string;
  capturedUtcMs: number | null;
  tzOffsetMin: number | null;
  timeSource: string | null;
  durationMs: number | null;
  width: number | null; height: number | null; fpsNum: number | null; fpsDen: number | null;
  codec: string | null;
  projection: string | null;
  device: { kind: string; model: string | null } | null;
  sizeBytes: number | null;
  sha256: string | null;
  hasTelemetry: boolean;
  hasAudio: boolean;
  overrides: Record<string, unknown>;
  online: boolean;
}

export interface ImportProgress {
  phase: 'scan' | 'copy' | 'probe' | 'telemetry' | 'done' | 'error';
  index: number; total: number; file?: string; bytesDone?: number; bytesTotal?: number; message?: string;
}

export interface ImportResult {
  batchId: string;
  imported: { assetId: string; name: string; kind: MediaKind }[];
  duplicates: { file: string; existingAssetId: string; reason: string }[];
  skipped: { file: string; reason: string }[];
  errors: { file: string; error: string }[];
  telemetrySources: string[];
  verified: boolean;
}

export interface SkidayDto { id: string; localDate: string; tz: string; title: string; resortId: string | null; notes: string | null; projectIds: string[] }

export interface ProjectDto {
  id: string; skidayId: string | null; name: string; notes: string | null; settings: Record<string, unknown>;
  mediaIds: string[]; telemetrySourceIds: string[];
  createdUtcMs: number; updatedUtcMs: number;
}

export interface TelemetrySourceDto {
  id: string; assetId: string; format: string; kind: SourceKind | null; label: string | null;
  device: { manufacturer?: string; model?: string } | null;
  startUtcMs: number | null; endUtcMs: number | null;
  streams: { key: string; unit: string | null; samples: number; rateHz: number | null; invalidShare: number }[];
  warnings: string[];
  clock: unknown;
}

export interface RunDto { id: string; projectId: string; seq: number; kind: 'run' | 'lift' | 'pause'; startUtcMs: number; endUtcMs: number; name: string | null; origin: string; stats: Record<string, number> }

export interface SequenceItemDto { id: string; position: number; assetId: string; inMs: number; outMs: number; audio: 'original' | 'mute'; widgetSetId: string | null }
export interface SequenceDto {
  id: string; projectId: string; name: string;
  width: number | null; height: number | null; fpsNum: number | null; fpsDen: number | null;
  settings: Record<string, unknown>; items: SequenceItemDto[]; durationMs: number;
}

export interface WidgetDto { id: string; projectId: string | null; name: string; type: string; schemaVersion: number; definition: Record<string, unknown>; updatedUtcMs: number }
export interface MapSceneDto { id: string; projectId: string; style: string; camera: unknown; snapshotRelPath: string | null; updatedUtcMs: number }
export interface RenderJobDto {
  id: string; projectId: string; sequenceId: string | null; preset: Record<string, unknown>; outputName: string | null;
  status: string; progress: number; error: string | null; createdUtcMs: number; startedUtcMs: number | null; finishedUtcMs: number | null;
}

export interface LibraryStatus {
  open: boolean;
  root?: string;
  id?: string;
  name?: string;
  readOnly?: boolean;
  schemaVersion?: number;
  cacheDir?: string | null;
  counts?: Record<string, number>;
  recovery?: unknown;
  tookOver?: unknown;
  transferCheck?: string;
  lastPrepared?: unknown;
}

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.m4v', '.insv', '.lrv', '.avi', '.mts']);

function j<T>(s: string | null | undefined, d: T): T {
  if (!s) return d;
  try { return JSON.parse(s) as T; } catch { return d; }
}

/** GoPro writes creation_time as LOCAL wall clock tagged as UTC ('Z'). Mark accordingly. */
function capturedFromProbe(p: ProbeInfo): { ms: number | null; source: string } {
  if (!p.creationTimeTag) return { ms: null, source: 'file_mtime' };
  const ms = Date.parse(p.creationTimeTag);
  return Number.isFinite(ms) ? { ms, source: 'camera_clock' } : { ms: null, source: 'file_mtime' };
}

export class Engine extends EventEmitter {
  private lib: Library | null = null;
  private renderer: RenderExecutor | null = null;

  get library(): Library {
    if (!this.lib) throw new Error('Keine Bibliothek geöffnet');
    return this.lib;
  }
  get isOpen(): boolean { return this.lib !== null && !this.lib.isClosed; }

  setRenderExecutor(r: RenderExecutor): void { this.renderer = r; }

  // ------------------------------------------------------------------ library

  createLibrary(parentDir: string, name = 'AlpenStudio'): LibraryStatus {
    const safe = name.replace(/[<>:"/\\|?*]/g, '_').trim() || 'AlpenStudio';
    const root = parentDir.endsWith('.library') ? parentDir : path.join(parentDir, `${safe}.library`);
    createLibrary(root, name);
    return this.openLibrary(root);
  }

  openLibrary(root: string, opts: { readOnly?: boolean | 'auto' } = {}): LibraryStatus {
    if (this.lib && !this.lib.isClosed) this.closeLibrary();
    let r = path.resolve(root);
    if (!isLibraryRoot(r)) {
      const inner = fs.existsSync(r) ? fs.readdirSync(r).find((d) => d.endsWith('.library')) : undefined;
      if (inner && isLibraryRoot(path.join(r, inner))) r = path.join(r, inner);
      else throw new Error(`Keine AlpenStudio-Bibliothek gefunden: ${root}`);
    }
    this.lib = openLibrary(r, { readOnly: opts.readOnly ?? 'auto' });
    this.refreshOnline();
    this.emit('library', this.status());
    return this.status();
  }

  closeLibrary(): void {
    if (!this.lib) return;
    this.lib.close();
    this.lib = null;
    this.emit('library', this.status());
  }

  status(): LibraryStatus {
    if (!this.lib || this.lib.isClosed) return { open: false };
    const l = this.lib;
    const count = (t: string) => (l.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    return {
      open: true, root: l.root, id: l.id, name: l.manifest.name, readOnly: l.readOnly,
      schemaVersion: (l.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      cacheDir: l.cacheDir,
      counts: {
        media: count('media_asset'), telemetry: count('telemetry_source'), skidays: count('skiday'), projects: count('project'),
        sequences: count('sequence'), widgets: count('widget'), renderJobs: count('render_job'),
      },
      recovery: l.recovery, tookOver: l.tookOver, transferCheck: l.transferCheck, lastPrepared: l.manifest.lastPrepared ?? null,
    };
  }

  async prepareForOtherMachine(mode: 'size' | 'full' = 'size'): Promise<PrepareReport> {
    const l = this.library;
    const running = l.db.prepare("SELECT count(*) AS n FROM render_job WHERE status='running'").get() as { n: number };
    if (running.n) throw new Error('Render-Job läuft – bitte erst abwarten oder abbrechen');
    const rep = await prepareForOtherMachine(l, { verify: mode });
    // prepare closes the library session (lock released, single-file DB) → engine is now closed
    this.lib = null;
    this.emit('library', this.status());
    return rep;
  }

  cacheDir(sub = ''): string {
    const d = path.join(this.library.cacheDir ?? libraryCacheDir(this.library.id), sub);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  private refreshOnline(): void {
    const l = this.library;
    if (l.readOnly) return;
    const rows = l.db.prepare("SELECT a.id, a.status, f.rel_path FROM media_asset a JOIN media_file f ON f.asset_id=a.id AND f.role='original'").all() as { id: string; status: string; rel_path: string }[];
    for (const r of rows) {
      if (r.status === 'importing') continue;
      const ok = fs.existsSync(l.abs(r.rel_path));
      if (!ok && r.status === 'ready') l.db.prepare("UPDATE media_asset SET status='missing' WHERE id=?").run(r.id);
      if (ok && r.status === 'missing') l.db.prepare("UPDATE media_asset SET status='ready' WHERE id=?").run(r.id);
    }
  }

  audit(kind: string, details: unknown): void {
    this.library.logEvent(kind, details);
  }

  // ------------------------------------------------------------------ import

  scan(paths: string[]): ScanItem[] {
    return scanPaths(paths);
  }

  /** Copy-first import of files/folders. Duplicates (same SHA-256 already in library) are skipped. */
  async importPaths(paths: string[], onProgress?: (p: ImportProgress) => void, opts: { verify?: boolean } = {}): Promise<ImportResult> {
    const l = this.library;
    l.assertWritable();
    const items = scanPaths(paths).filter((i) => i.kind !== 'ignored');
    const batchId = l.beginImportBatch(paths.length === 1 ? path.basename(paths[0]!) : `${paths.length} Quellen`);
    const res: ImportResult = { batchId, imported: [], duplicates: [], skipped: [], errors: [], telemetrySources: [], verified: true };
    const bytesTotal = items.reduce((a, i) => a + i.size, 0);
    let bytesDone = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      onProgress?.({ phase: 'copy', index: i, total: items.length, file: it.name, bytesDone, bytesTotal });
      try {
        // stage 1+2 duplicate check (size + partial hash) → stage 3 full hash after copy
        const dup = this.findDuplicate(it.path, it.size);
        if (dup) {
          res.duplicates.push({ file: it.path, existingAssetId: dup, reason: 'identischer Inhalt (SHA-256) bereits in Bibliothek' });
          bytesDone += it.size;
          continue;
        }
        const kind = it.kind as MediaKind;
        let captured: number | undefined;
        let p: ProbeInfo | null = null;
        if (kind === 'video' || kind === 'audio') {
          onProgress?.({ phase: 'probe', index: i, total: items.length, file: it.name });
          try { p = await probe(it.path); } catch (e) { p = null; res.errors.push({ file: it.path, error: `ffprobe: ${(e as Error).message}` }); }
          if (p) captured = capturedFromProbe(p).ms ?? undefined;
        }
        const imp = await l.importFile(it.path, { kind, batchId, capturedUtcMs: captured, verify: opts.verify ?? true });
        // post-import: dedupe on full hash (catches same content under different size-identical names)
        const twin = l.db.prepare("SELECT asset_id FROM media_file WHERE sha256=? AND asset_id<>? LIMIT 1").get(imp.sha256, imp.assetId) as { asset_id: string } | undefined;
        if (twin) {
          this.removeImportedTwin(imp.assetId);
          res.duplicates.push({ file: it.path, existingAssetId: twin.asset_id, reason: 'identischer Inhalt (SHA-256)' });
          bytesDone += it.size;
          continue;
        }
        if (p) this.applyProbe(imp.assetId, p);
        res.imported.push({ assetId: imp.assetId, name: it.name, kind });
        bytesDone += it.size;
        // telemetry: dedicated files or GoPro MP4 with GPMF
        if (kind === 'telemetry' || (kind === 'video' && p?.hasGpmf)) {
          onProgress?.({ phase: 'telemetry', index: i, total: items.length, file: it.name });
          try {
            const fmt = detectTelemetryFormat(it.path);
            if (fmt) {
              const sid = this.ingestTelemetry(imp.assetId, fmt);
              res.telemetrySources.push(sid);
            }
          } catch (e) {
            res.errors.push({ file: it.path, error: `Telemetrie: ${(e as Error).message}` });
          }
        }
      } catch (e) {
        res.errors.push({ file: it.path, error: (e as Error).message });
        res.verified = false;
      }
    }
    l.finishImportBatch(batchId);
    l.logEvent('import', { batchId, imported: res.imported.length, duplicates: res.duplicates.length, errors: res.errors.length });
    onProgress?.({ phase: 'done', index: items.length, total: items.length, bytesDone, bytesTotal });
    this.emit('media-changed');
    return res;
  }

  private findDuplicate(file: string, size: number): string | null {
    const l = this.library;
    const cands = l.db.prepare("SELECT asset_id, rel_path, sha256 FROM media_file WHERE size_bytes=? AND sha256 IS NOT NULL").all(size) as { asset_id: string; rel_path: string; sha256: string }[];
    if (!cands.length) return null;
    // partial hash comparison first (cheap), full hash only for partial matches
    const ph = partialHash(file, size);
    for (const c of cands) {
      const other = l.abs(c.rel_path);
      if (!fs.existsSync(other)) continue;
      if (partialHash(other, size) !== ph) continue;
      if (fullHashSync(file) === c.sha256) return c.asset_id;
    }
    return null;
  }

  private removeImportedTwin(assetId: string): void {
    const l = this.library;
    const f = l.db.prepare('SELECT rel_path FROM media_file WHERE asset_id=?').all(assetId) as { rel_path: string }[];
    tx(l.db, () => {
      l.db.prepare('DELETE FROM media_file WHERE asset_id=?').run(assetId);
      l.db.prepare('DELETE FROM media_asset WHERE id=?').run(assetId);
    });
    for (const r of f) {
      const abs = l.abs(r.rel_path);
      try { fs.chmodSync(abs, 0o666); fs.rmSync(abs); } catch { /* recovery will quarantine */ }
    }
  }

  private applyProbe(assetId: string, p: ProbeInfo): void {
    const c = capturedFromProbe(p);
    this.library.db.prepare(`UPDATE media_asset SET duration_ms=?, width=?, height=?, fps_num=?, fps_den=?, codec=?, projection=?,
      probe_json=?, time_source=COALESCE(?, time_source), updated_utc_ms=? WHERE id=?`)
      .run(p.durationMs, p.width, p.height, p.fpsNum, p.fpsDen, p.codec, p.projection, JSON.stringify(p.raw), c.ms ? c.source : null, Date.now(), assetId);
  }

  /** Parse telemetry of an already imported asset, store .tlmy index + metadata rows. */
  ingestTelemetry(assetId: string, format: TelemetryFormat): string {
    const l = this.library;
    const f = l.db.prepare("SELECT rel_path, sha256 FROM media_file WHERE asset_id=? AND role='original'").get(assetId) as { rel_path: string; sha256: string } | undefined;
    if (!f) throw new Error('Asset ohne Originaldatei');
    const src = parseTelemetryFile(l.abs(f.rel_path), format);
    src.file.relPath = f.rel_path;
    src.file.sha256 = f.sha256;
    const id = uuidv7();
    src.id = id;
    const rel = `derived/telemetry/${id}.tlmy`;
    saveTlmy(l.abs(rel), src);
    const range = sourceTimeRange(src);
    const devKind = deviceKindFor(src.kind);
    // Privacy: device serials are stored only as a short hash in the DB (raw value stays lossless in .tlmy).
    const serialHash = src.device.serial ? 'sha256:' + createHash('sha256').update(String(src.device.serial)).digest('hex').slice(0, 16) : undefined;
    const deviceMeta = { ...src.device, serial: serialHash };
    const noFix = src.parser.warnings.some((w) => /without GPS fix|no fix/i.test(w));
    let deviceId: string | null = null;
    if (src.device.model || serialHash) {
      const ex = l.db.prepare('SELECT id FROM device WHERE kind=? AND IFNULL(model,\'\')=? AND IFNULL(serial,\'\')=?').get(devKind, src.device.model ?? '', serialHash ?? '') as { id: string } | undefined;
      deviceId = ex?.id ?? uuidv7();
      if (!ex) l.db.prepare('INSERT INTO device(id,kind,model,serial,label) VALUES (?,?,?,?,?)').run(deviceId, devKind, src.device.model ?? null, serialHash ?? null, src.device.model ?? null);
    }
    const label = `${src.device.model ?? src.kind} · ${src.file.name}`;
    tx(l.db, () => {
      l.db.prepare(`INSERT INTO telemetry_source(id,asset_id,format,device_id,start_utc_ms,end_utc_ms,parser_version,raw_fields_json,status,kind,label,data_rel_path,meta_json)
        VALUES (?,?,?,?,?,?,?,?, 'parsed', ?,?,?,?)`)
        .run(id, assetId, format, deviceId, range ? Math.round(range[0]) : null, range ? Math.round(range[1]) : null,
          `${src.parser.name}@${src.parser.version}`, JSON.stringify({ rawRecords: src.raw.length }), src.kind, label, rel,
          JSON.stringify({ clock: src.clock, warnings: src.parser.warnings, device: deviceMeta, eventCount: src.events.length }));
      for (const s of src.streams) {
        let invalid = 0;
        for (let i = 0; i < s.quality.length; i++) if (s.quality[i] === 4) invalid++;
        l.db.prepare(`INSERT INTO telemetry_stream(id,source_id,channel,unit,sample_count,rate_hz,quality,data_rel_path,stats_json) VALUES (?,?,?,?,?,?, 'measured', ?, ?)`)
          .run(uuidv7(), id, s.key, s.units.join(',') || null, s.t.length, Number.isFinite(s.sampleRate) ? s.sampleRate : null, rel,
            JSON.stringify({ invalidShare: s.t.length ? invalid / s.t.length : 0, nativeKey: s.nativeKey, components: s.components }));
      }
      if (deviceId) l.db.prepare('UPDATE media_asset SET device_id=COALESCE(device_id, ?) WHERE id=?').run(deviceId, assetId);
      // GNSS-derived capture time is better than the camera clock
      if (range && (src.clock.kind === 'gps-derived' || src.clock.kind === 'utc')) {
        const a = l.db.prepare('SELECT kind, time_source FROM media_asset WHERE id=?').get(assetId) as { kind: string; time_source: string };
        if (a.kind === 'telemetry' || src.clock.kind === 'gps-derived') {
          l.db.prepare('UPDATE media_asset SET captured_utc_ms=?, time_source=?, updated_utc_ms=? WHERE id=?').run(Math.round(range[0]), noFix ? 'gps_nofix' : 'gps', Date.now(), assetId);
        }
      }
    });
    return id;
  }

  private srcCache = new Map<string, TelemetrySource>();
  loadSource(sourceId: string): TelemetrySource {
    const hit = this.srcCache.get(sourceId);
    if (hit) return hit;
    const r = this.library.db.prepare('SELECT data_rel_path FROM telemetry_source WHERE id=?').get(sourceId) as { data_rel_path: string } | undefined;
    if (!r?.data_rel_path) throw new Error(`Telemetriequelle ${sourceId} unbekannt`);
    const s = loadTlmy(this.library.abs(r.data_rel_path));
    if (this.srcCache.size > 16) this.srcCache.clear();
    this.srcCache.set(sourceId, s);
    return s;
  }

  // ------------------------------------------------------------------ media pool

  listMedia(filter: { fromUtcMs?: number; toUtcMs?: number; kind?: MediaKind; projectId?: string } = {}): MediaDto[] {
    const l = this.library;
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.fromUtcMs !== undefined) { where.push('a.captured_utc_ms >= ?'); args.push(filter.fromUtcMs); }
    if (filter.toUtcMs !== undefined) { where.push('a.captured_utc_ms <= ?'); args.push(filter.toUtcMs); }
    if (filter.kind) { where.push('a.kind = ?'); args.push(filter.kind); }
    if (filter.projectId) { where.push('a.id IN (SELECT asset_id FROM project_media WHERE project_id=?)'); args.push(filter.projectId); }
    const rows = l.db.prepare(`SELECT a.*, f.rel_path, f.source_name, f.size_bytes, f.sha256, d.kind AS dkind, d.model AS dmodel,
        (SELECT count(*) FROM telemetry_source t WHERE t.asset_id=a.id) AS tcount
      FROM media_asset a JOIN media_file f ON f.asset_id=a.id AND f.role='original' LEFT JOIN device d ON d.id=a.device_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.captured_utc_ms, f.source_name`).all(...args) as Record<string, unknown>[];
    return rows.map((r) => this.mediaRow(r));
  }

  getMedia(id: string): MediaDto {
    const m = this.listMediaById([id])[0];
    if (!m) throw new Error(`Medium ${id} nicht gefunden`);
    return m;
  }

  private listMediaById(ids: string[]): MediaDto[] {
    if (!ids.length) return [];
    const rows = this.library.db.prepare(`SELECT a.*, f.rel_path, f.source_name, f.size_bytes, f.sha256, d.kind AS dkind, d.model AS dmodel,
        (SELECT count(*) FROM telemetry_source t WHERE t.asset_id=a.id) AS tcount
      FROM media_asset a JOIN media_file f ON f.asset_id=a.id AND f.role='original' LEFT JOIN device d ON d.id=a.device_id
      WHERE a.id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Record<string, unknown>[];
    return rows.map((r) => this.mediaRow(r));
  }

  private mediaRow(r: Record<string, unknown>): MediaDto {
    const overrides = j<Record<string, unknown>>(r.overrides_json as string, {});
    const captured = (overrides.capturedUtcMs as number | undefined) ?? (r.captured_utc_ms as number | null);
    return {
      id: r.id as string, kind: r.kind as MediaKind, status: r.status as MediaDto['status'],
      name: r.source_name as string, label: (overrides.label as string | undefined) ?? (r.label as string | null) ?? null,
      relPath: r.rel_path as string, capturedUtcMs: captured, tzOffsetMin: (r.tz_offset_min as number | null) ?? null,
      timeSource: overrides.capturedUtcMs !== undefined ? 'manual' : (r.time_source as string | null),
      durationMs: r.duration_ms as number | null, width: r.width as number | null, height: r.height as number | null,
      fpsNum: r.fps_num as number | null, fpsDen: r.fps_den as number | null, codec: r.codec as string | null,
      projection: (overrides.projection as string | undefined) ?? (r.projection as string | null),
      device: r.dkind ? { kind: r.dkind as string, model: r.dmodel as string | null } : null,
      sizeBytes: r.size_bytes as number | null, sha256: r.sha256 as string | null,
      hasTelemetry: (r.tcount as number) > 0,
      hasAudio: j<{ streams?: { codec_type?: string }[] }>(r.probe_json as string, {}).streams?.some((x) => x.codec_type === 'audio') ?? false,
      overrides, online: r.status !== 'missing',
    };
  }

  /** Manual metadata correction – stored as overrides, never written into the original file. */
  updateMediaOverrides(id: string, patch: Record<string, unknown>): MediaDto {
    const l = this.library;
    l.assertWritable();
    const r = l.db.prepare('SELECT overrides_json FROM media_asset WHERE id=?').get(id) as { overrides_json: string } | undefined;
    if (!r) throw new Error(`Medium ${id} nicht gefunden`);
    const o = { ...j<Record<string, unknown>>(r.overrides_json, {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete o[k]; else o[k] = v;
    }
    l.db.prepare('UPDATE media_asset SET overrides_json=?, updated_utc_ms=? WHERE id=?').run(JSON.stringify(o), Date.now(), id);
    this.emit('media-changed');
    return this.getMedia(id);
  }

  mediaAbsPath(id: string): string {
    const r = this.library.db.prepare("SELECT rel_path FROM media_file WHERE asset_id=? AND role='original'").get(id) as { rel_path: string } | undefined;
    if (!r) throw new Error(`Medium ${id} nicht gefunden`);
    return this.library.abs(r.rel_path);
  }

  proxyPath(id: string): string {
    return path.join(this.cacheDir('proxies'), `${id}.mp4`);
  }

  // ------------------------------------------------------------------ skidays & projects

  listSkidays(): SkidayDto[] {
    const l = this.library;
    const rows = l.db.prepare('SELECT * FROM skiday ORDER BY local_date DESC').all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: r.id as string, localDate: r.local_date as string, tz: r.tz as string, title: r.title as string,
      resortId: r.resort_id as string | null, notes: r.notes as string | null,
      projectIds: (l.db.prepare('SELECT id FROM project WHERE skiday_id=? ORDER BY created_utc_ms').all(r.id as string) as { id: string }[]).map((x) => x.id),
    }));
  }

  createSkiday(input: { localDate: string; title?: string; tz?: string; resortId?: string | null; notes?: string | null; withProject?: boolean; autoAddMedia?: boolean }): SkidayDto {
    const l = this.library;
    l.assertWritable();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.localDate)) throw new Error('localDate muss YYYY-MM-DD sein');
    const id = uuidv7();
    l.db.prepare('INSERT INTO skiday(id,local_date,tz,title,resort_id,notes,created_utc_ms) VALUES (?,?,?,?,?,?,?)')
      .run(id, input.localDate, input.tz ?? 'Europe/Vienna', input.title ?? `Skitag ${input.localDate}`, input.resortId ?? null, input.notes ?? null, Date.now());
    if (input.withProject ?? true) {
      const p = this.createProject({ skidayId: id, name: input.title ?? `Skitag ${input.localDate}` });
      if (input.autoAddMedia ?? true) {
        const [from, to] = localDayRange(input.localDate, input.tz ?? 'Europe/Vienna');
        const ids = this.listMedia({ fromUtcMs: from, toUtcMs: to }).map((m) => m.id);
        if (ids.length) this.addMediaToProject(p.id, ids);
      }
    }
    l.logEvent('skiday.create', { id });
    this.emit('projects-changed');
    return this.listSkidays().find((s) => s.id === id)!;
  }

  updateSkiday(id: string, patch: { title?: string; resortId?: string | null; notes?: string | null }): SkidayDto {
    const l = this.library;
    l.assertWritable();
    const cur = l.db.prepare('SELECT * FROM skiday WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!cur) throw new Error('Skitag nicht gefunden');
    l.db.prepare('UPDATE skiday SET title=?, resort_id=?, notes=? WHERE id=?')
      .run(patch.title ?? (cur.title as string), patch.resortId !== undefined ? patch.resortId : (cur.resort_id as string | null), patch.notes !== undefined ? patch.notes : (cur.notes as string | null), id);
    this.emit('projects-changed');
    return this.listSkidays().find((s) => s.id === id)!;
  }

  /** Suggest ski days from media capture dates that have no skiday yet. */
  suggestSkidays(tz = 'Europe/Vienna'): { localDate: string; mediaCount: number }[] {
    const have = new Set(this.listSkidays().map((s) => s.localDate));
    const counts = new Map<string, number>();
    for (const m of this.listMedia()) {
      if (!m.capturedUtcMs) continue;
      const d = localDate(m.capturedUtcMs, tz);
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    return [...counts].filter(([d]) => !have.has(d)).map(([localDate, mediaCount]) => ({ localDate, mediaCount })).sort((a, b) => b.localDate.localeCompare(a.localDate));
  }

  listProjects(): ProjectDto[] {
    const ids = (this.library.db.prepare('SELECT id FROM project ORDER BY updated_utc_ms DESC').all() as { id: string }[]).map((r) => r.id);
    return ids.map((id) => this.getProject(id));
  }

  createProject(input: { name: string; skidayId?: string | null }): ProjectDto {
    const l = this.library;
    l.assertWritable();
    const id = uuidv7();
    const now = Date.now();
    l.db.prepare('INSERT INTO project(id,skiday_id,name,settings_json,created_utc_ms,updated_utc_ms) VALUES (?,?,?,?,?,?)')
      .run(id, input.skidayId ?? null, input.name, JSON.stringify({ telemetryPreference: ['gopro', 'garmin', 'slopes'] }), now, now);
    l.logEvent('project.create', { id });
    this.emit('projects-changed');
    return this.getProject(id);
  }

  getProject(id: string): ProjectDto {
    const l = this.library;
    const r = l.db.prepare('SELECT * FROM project WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!r) throw new Error(`Projekt ${id} nicht gefunden`);
    const mediaIds = (l.db.prepare(`SELECT pm.asset_id FROM project_media pm JOIN media_asset a ON a.id=pm.asset_id WHERE pm.project_id=? ORDER BY a.captured_utc_ms`).all(id) as { asset_id: string }[]).map((x) => x.asset_id);
    const telemetrySourceIds = mediaIds.length
      ? (l.db.prepare(`SELECT id FROM telemetry_source WHERE asset_id IN (${mediaIds.map(() => '?').join(',')}) ORDER BY start_utc_ms`).all(...mediaIds) as { id: string }[]).map((x) => x.id)
      : [];
    return {
      id, skidayId: r.skiday_id as string | null, name: r.name as string, notes: (r.notes as string | null) ?? null,
      settings: j(r.settings_json as string, {}), mediaIds, telemetrySourceIds,
      createdUtcMs: r.created_utc_ms as number, updatedUtcMs: r.updated_utc_ms as number,
    };
  }

  updateProject(id: string, patch: { name?: string; notes?: string | null; settings?: Record<string, unknown> }): ProjectDto {
    const l = this.library;
    l.assertWritable();
    const p = this.getProject(id);
    l.db.prepare('UPDATE project SET name=?, notes=?, settings_json=?, updated_utc_ms=? WHERE id=?')
      .run(patch.name ?? p.name, patch.notes !== undefined ? patch.notes : p.notes, JSON.stringify({ ...p.settings, ...(patch.settings ?? {}) }), Date.now(), id);
    this.emit('projects-changed');
    return this.getProject(id);
  }

  addMediaToProject(projectId: string, assetIds: string[]): ProjectDto {
    const l = this.library;
    l.assertWritable();
    tx(l.db, () => {
      for (const a of assetIds) l.db.prepare('INSERT OR IGNORE INTO project_media(project_id,asset_id) VALUES (?,?)').run(projectId, a);
      l.db.prepare('UPDATE project SET updated_utc_ms=? WHERE id=?').run(Date.now(), projectId);
    });
    this.emit('projects-changed');
    return this.getProject(projectId);
  }

  removeMediaFromProject(projectId: string, assetIds: string[]): ProjectDto {
    const l = this.library;
    l.assertWritable();
    for (const a of assetIds) l.db.prepare('DELETE FROM project_media WHERE project_id=? AND asset_id=?').run(projectId, a);
    this.emit('projects-changed');
    return this.getProject(projectId);
  }

  // ------------------------------------------------------------------ telemetry

  listTelemetrySources(projectId?: string): TelemetrySourceDto[] {
    const l = this.library;
    const ids = projectId ? this.getProject(projectId).telemetrySourceIds : (l.db.prepare('SELECT id FROM telemetry_source ORDER BY start_utc_ms').all() as { id: string }[]).map((r) => r.id);
    return ids.map((id) => {
      const r = l.db.prepare('SELECT * FROM telemetry_source WHERE id=?').get(id) as Record<string, unknown>;
      const meta = j<{ clock?: unknown; warnings?: string[]; device?: { manufacturer?: string; model?: string } }>(r.meta_json as string, {});
      const streams = (l.db.prepare('SELECT channel, unit, sample_count, rate_hz, stats_json FROM telemetry_stream WHERE source_id=? ORDER BY channel').all(id) as Record<string, unknown>[])
        .map((s) => ({ key: s.channel as string, unit: s.unit as string | null, samples: s.sample_count as number, rateHz: s.rate_hz as number | null, invalidShare: j<{ invalidShare?: number }>(s.stats_json as string, {}).invalidShare ?? 0 }));
      return {
        id, assetId: r.asset_id as string, format: r.format as string, kind: r.kind as SourceKind | null, label: r.label as string | null,
        device: meta.device ?? null, startUtcMs: r.start_utc_ms as number | null, endUtcMs: r.end_utc_ms as number | null,
        streams, warnings: meta.warnings ?? [], clock: meta.clock ?? null,
      };
    });
  }

  getTrack(sourceId: string, maxPoints = 4000, includeInvalid = false): TrackPoint[] {
    return trackOf(this.loadSource(sourceId), maxPoints, includeInvalid);
  }

  /** "GoPro verwenden" + fallback for a project metric. Notifications are persisted. */
  resolveProjectMetric(projectId: string, metric: Metric, opts: { range?: [number, number]; gridHz?: number } = {}) {
    const p = this.getProject(projectId);
    const pref = (p.settings.telemetryPreference as SourceKind[] | undefined) ?? ['gopro', 'garmin', 'slopes'];
    const sources = p.telemetrySourceIds.map((id) => this.loadSource(id));
    if (!sources.length) throw new Error('Projekt hat keine Telemetriequellen');
    const overrides = (this.library.db.prepare('SELECT start_utc_ms, end_utc_ms, source_id FROM fallback_override WHERE project_id=? AND metric=?').all(projectId, metric) as { start_utc_ms: number; end_utc_ms: number; source_id: string }[])
      .map((o) => ({ startMs: o.start_utc_ms, endMs: o.end_utc_ms, sourceId: o.source_id }));
    const r = resolveMetric(sources, metric, [...pref, 'gpx', 'kml', 'geojson'] as SourceKind[], { gridHz: opts.gridHz ?? 2, range: opts.range, overrides, minNotifyMs: 3000 });
    // Preferred source kind (default GoPro) completely absent → explicit notice, the comparison
    // dataset still lets the user pick between the remaining sources.
    const preferredKind = pref[0];
    if (preferredKind && !sources.some((s) => s.kind === preferredKind) && r.merged.t.length) {
      const used = sources.find((s) => s.id === (r.merged.origins ?? [])[0]) ?? sources[0]!;
      const t0 = r.merged.t[0]!;
      const t1 = r.merged.t[r.merged.t.length - 1]!;
      r.notifications.unshift({
        id: `missing-${preferredKind}-${metric}`, level: 'warning', metric, startMs: t0, endMs: t1, durationMs: t1 - t0,
        preferredSourceId: '', preferredKind, usedSourceId: used.id, usedKind: used.kind, reason: 'missing',
        message: `Keine ${preferredKind === 'gopro' ? 'GoPro' : preferredKind}-Telemetrie für ${metric} im Projekt. Ersatzweise ${used.kind} verwendet – bitte Vergleich prüfen und Quelle bestätigen.`,
      });
    }
    if (!this.library.readOnly) {
      for (const n of r.notifications) {
        const exists = this.library.db.prepare("SELECT 1 FROM notification WHERE project_id=? AND kind='fallback' AND json_extract(data_json,'$.startMs')=? AND json_extract(data_json,'$.metric')=?").get(projectId, n.startMs, metric);
        if (!exists) this.library.db.prepare('INSERT INTO notification(id,project_id,level,kind,message,data_json,created_utc_ms) VALUES (?,?,?,?,?,?,?)')
          .run(uuidv7(), projectId, n.level, 'fallback', n.message, JSON.stringify(n), Date.now());
      }
    }
    const series = r.comparison.series.map((s) => ({ sourceId: s.sourceId, kind: s.kind, coverage: s.coverage, values: Array.from(s.values, (v) => (Number.isFinite(v) ? Math.round(v * 1e6) / 1e6 : null)) }));
    return {
      metric, notifications: r.notifications, usage: r.usage, pairs: r.comparison.pairs, intervals: r.comparison.intervals,
      grid: Array.from(r.comparison.grid), components: r.comparison.components, series,
      merged: { origins: r.merged.origins ?? [], origin: Array.from(r.merged.origin ?? []), quality: Array.from(r.merged.quality) },
    };
  }

  setFallbackOverride(projectId: string, metric: Metric, startUtcMs: number, endUtcMs: number, sourceId: string): void {
    const l = this.library;
    l.assertWritable();
    l.db.prepare('INSERT INTO fallback_override(id,project_id,metric,start_utc_ms,end_utc_ms,source_id,created_utc_ms) VALUES (?,?,?,?,?,?,?)')
      .run(uuidv7(), projectId, metric, startUtcMs, endUtcMs, sourceId, Date.now());
    l.logEvent('fallback.override', { projectId, metric, startUtcMs, endUtcMs, sourceId });
  }

  listNotifications(projectId?: string): { id: string; level: string; kind: string; message: string; data: unknown; acknowledged: boolean; createdUtcMs: number }[] {
    const rows = (projectId
      ? this.library.db.prepare('SELECT * FROM notification WHERE project_id=? ORDER BY created_utc_ms DESC').all(projectId)
      : this.library.db.prepare('SELECT * FROM notification ORDER BY created_utc_ms DESC LIMIT 200').all()) as Record<string, unknown>[];
    return rows.map((r) => ({ id: r.id as string, level: r.level as string, kind: r.kind as string, message: r.message as string, data: j(r.data_json as string, {}), acknowledged: !!r.acknowledged, createdUtcMs: r.created_utc_ms as number }));
  }

  ackNotification(id: string): void {
    this.library.db.prepare('UPDATE notification SET acknowledged=1 WHERE id=?').run(id);
  }

  // ------------------------------------------------------------------ sync

  /** Estimate clock offset + linear drift of `targetSourceId` relative to `refSourceId`. */
  estimateSync(projectId: string, refSourceId: string, targetSourceId: string, opts: { signal?: 'speed' | 'altitude'; anchors?: Anchor[] } = {}) {
    const ref = this.loadSource(refSourceId);
    const tgt = this.loadSource(targetSourceId);
    const pick = opts.signal === 'altitude' ? altitudeSeries : speedSeries;
    const a = pick(ref);
    const b = pick(tgt);
    if (!a || !b) throw new Error(`Signal ${opts.signal ?? 'speed'} fehlt in einer der Quellen`);
    const r = estimateSync(a, b, { anchors: opts.anchors });
    const assetId = (this.library.db.prepare('SELECT asset_id FROM telemetry_source WHERE id=?').get(targetSourceId) as { asset_id: string }).asset_id;
    this.saveSyncModel(projectId, assetId, r.model.b, r.driftPpm, opts.anchors?.length ? 'manual' : 'gps', { ...r.model, refSourceId, anchors: opts.anchors ?? [], residualRmsMs: r.residualRmsMs });
    return { model: r.model, driftPpm: r.driftPpm, residualRmsMs: r.residualRmsMs, coarse: { lagMs: r.coarse.lagMs, corr: r.coarse.corr }, windows: r.windows };
  }

  saveSyncModel(projectId: string, assetId: string, offsetMs: number, driftPpm: number, method: 'manual' | 'gps' | 'audio' | 'timecode', extra: Record<string, unknown> = {}): void {
    const l = this.library;
    l.assertWritable();
    l.db.prepare(`INSERT INTO sync_offset(id,project_id,asset_id,offset_ms,drift_ppm,method,anchors_json,updated_utc_ms) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(project_id,asset_id) DO UPDATE SET offset_ms=excluded.offset_ms, drift_ppm=excluded.drift_ppm, method=excluded.method, anchors_json=excluded.anchors_json, updated_utc_ms=excluded.updated_utc_ms`)
      .run(uuidv7(), projectId, assetId, offsetMs, driftPpm, method, JSON.stringify(extra), Date.now());
    l.logEvent('sync.save', { projectId, assetId, offsetMs, driftPpm, method });
    this.emit('projects-changed');
  }

  listSync(projectId: string): { assetId: string; offsetMs: number; driftPpm: number; method: string; details: unknown; updatedUtcMs: number }[] {
    return (this.library.db.prepare('SELECT * FROM sync_offset WHERE project_id=?').all(projectId) as Record<string, unknown>[])
      .map((r) => ({ assetId: r.asset_id as string, offsetMs: r.offset_ms as number, driftPpm: r.drift_ppm as number, method: r.method as string, details: j(r.anchors_json as string, {}), updatedUtcMs: r.updated_utc_ms as number }));
  }

  // ------------------------------------------------------------------ runs

  detectRuns(projectId: string, sourceId?: string): RunDto[] {
    const l = this.library;
    l.assertWritable();
    const p = this.getProject(projectId);
    const sid = sourceId ?? this.bestTrackSource(p);
    if (!sid) throw new Error('Keine Telemetrie mit Positionsdaten im Projekt');
    const runs = detectRuns(this.loadSource(sid));
    tx(l.db, () => {
      l.db.prepare("DELETE FROM run WHERE project_id=? AND origin<>'manual'").run(projectId);
      runs.forEach((r, i) => l.db.prepare('INSERT INTO run(id,project_id,seq,kind,start_utc_ms,end_utc_ms,name,origin,stats_json) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(uuidv7(), projectId, i, r.kind, Math.round(r.startMs), Math.round(r.endMs), r.name ?? null, r.origin, JSON.stringify({ ...r.stats, sourceId: sid })));
    });
    this.emit('projects-changed');
    return this.listRuns(projectId);
  }

  private bestTrackSource(p: ProjectDto): string | null {
    let best: string | null = null;
    let bestN = 0;
    for (const id of p.telemetrySourceIds) {
      const n = trackOf(this.loadSource(id), 100000).length;
      if (n > bestN) { bestN = n; best = id; }
    }
    return best;
  }

  listRuns(projectId: string): RunDto[] {
    return (this.library.db.prepare('SELECT * FROM run WHERE project_id=? ORDER BY start_utc_ms').all(projectId) as Record<string, unknown>[])
      .map((r) => ({ id: r.id as string, projectId, seq: r.seq as number, kind: r.kind as RunDto['kind'], startUtcMs: r.start_utc_ms as number, endUtcMs: r.end_utc_ms as number, name: r.name as string | null, origin: r.origin as string, stats: j(r.stats_json as string, {}) }));
  }

  // ------------------------------------------------------------------ sequences (linear montage)

  createSequence(projectId: string, name = 'Sequenz 1'): SequenceDto {
    const l = this.library;
    l.assertWritable();
    const id = uuidv7();
    l.db.prepare('INSERT INTO sequence(id,project_id,name,settings_json,updated_utc_ms) VALUES (?,?,?,?,?)').run(id, projectId, name, '{}', Date.now());
    this.emit('projects-changed');
    return this.getSequence(id);
  }

  listSequences(projectId: string): SequenceDto[] {
    return (this.library.db.prepare('SELECT id FROM sequence WHERE project_id=? ORDER BY updated_utc_ms DESC').all(projectId) as { id: string }[]).map((r) => this.getSequence(r.id));
  }

  getSequence(id: string): SequenceDto {
    const l = this.library;
    const r = l.db.prepare('SELECT * FROM sequence WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!r) throw new Error(`Sequenz ${id} nicht gefunden`);
    const items = (l.db.prepare('SELECT * FROM sequence_item WHERE sequence_id=? ORDER BY position').all(id) as Record<string, unknown>[])
      .map((i) => ({ id: i.id as string, position: i.position as number, assetId: i.asset_id as string, inMs: i.in_ms as number, outMs: i.out_ms as number, audio: i.audio as 'original' | 'mute', widgetSetId: i.widget_set_id as string | null }));
    return {
      id, projectId: r.project_id as string, name: r.name as string, width: r.width as number | null, height: r.height as number | null,
      fpsNum: r.fps_num as number | null, fpsDen: r.fps_den as number | null, settings: j(r.settings_json as string, {}), items,
      durationMs: items.reduce((a, i) => a + (i.outMs - i.inMs), 0),
    };
  }

  /** Replace all items (order = array order). Validates in/out against clip duration. */
  setSequenceItems(sequenceId: string, items: { assetId: string; inMs: number; outMs: number; audio?: 'original' | 'mute'; widgetSetId?: string | null }[]): SequenceDto {
    const l = this.library;
    l.assertWritable();
    for (const it of items) {
      const m = this.getMedia(it.assetId);
      if (m.kind !== 'video') throw new Error(`${m.name} ist kein Video`);
      if (!(it.outMs > it.inMs) || it.inMs < 0 || (m.durationMs !== null && it.outMs > m.durationMs + 1)) throw new Error(`Ungültige In/Out-Punkte für ${m.name}`);
    }
    tx(l.db, () => {
      l.db.prepare('DELETE FROM sequence_item WHERE sequence_id=?').run(sequenceId);
      items.forEach((it, i) => l.db.prepare('INSERT INTO sequence_item(id,sequence_id,position,asset_id,in_ms,out_ms,audio,widget_set_id) VALUES (?,?,?,?,?,?,?,?)')
        .run(uuidv7(), sequenceId, i, it.assetId, Math.round(it.inMs), Math.round(it.outMs), it.audio ?? 'original', it.widgetSetId ?? null));
      l.db.prepare('UPDATE sequence SET updated_utc_ms=? WHERE id=?').run(Date.now(), sequenceId);
    });
    this.emit('projects-changed');
    return this.getSequence(sequenceId);
  }

  updateSequence(id: string, patch: { name?: string; width?: number | null; height?: number | null; fpsNum?: number | null; fpsDen?: number | null; settings?: Record<string, unknown> }): SequenceDto {
    const l = this.library;
    l.assertWritable();
    const s = this.getSequence(id);
    const pick = <T>(v: T | undefined, d: T) => (v !== undefined ? v : d);
    l.db.prepare('UPDATE sequence SET name=?, width=?, height=?, fps_num=?, fps_den=?, settings_json=?, updated_utc_ms=? WHERE id=?')
      .run(pick(patch.name, s.name), pick(patch.width, s.width), pick(patch.height, s.height), pick(patch.fpsNum, s.fpsNum), pick(patch.fpsDen, s.fpsDen),
        JSON.stringify({ ...s.settings, ...(patch.settings ?? {}) }), Date.now(), id);
    this.emit('projects-changed');
    return this.getSequence(id);
  }

  /** Effective output format: explicit sequence settings or taken from the first clip. */
  sequenceFormat(id: string): { width: number; height: number; fpsNum: number; fpsDen: number } {
    const s = this.getSequence(id);
    const first = s.items[0] ? this.getMedia(s.items[0].assetId) : null;
    return {
      width: s.width ?? first?.width ?? 1920, height: s.height ?? first?.height ?? 1080,
      fpsNum: s.fpsNum ?? first?.fpsNum ?? 30, fpsDen: s.fpsDen ?? first?.fpsDen ?? 1,
    };
  }

  // ------------------------------------------------------------------ widgets

  listWidgets(projectId?: string | null): WidgetDto[] {
    const rows = (projectId === undefined
      ? this.library.db.prepare('SELECT * FROM widget ORDER BY updated_utc_ms DESC').all()
      : projectId === null
        ? this.library.db.prepare('SELECT * FROM widget WHERE project_id IS NULL ORDER BY name').all()
        : this.library.db.prepare('SELECT * FROM widget WHERE project_id=? OR project_id IS NULL ORDER BY updated_utc_ms DESC').all(projectId)) as Record<string, unknown>[];
    return rows.map((r) => this.widgetRow(r));
  }

  getWidget(id: string): WidgetDto {
    const r = this.library.db.prepare('SELECT * FROM widget WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!r) throw new Error(`Widget ${id} nicht gefunden`);
    return this.widgetRow(r);
  }

  private widgetRow(r: Record<string, unknown>): WidgetDto {
    return { id: r.id as string, projectId: r.project_id as string | null, name: r.name as string, type: r.type as string, schemaVersion: r.schema_version as number, definition: j(r.definition_json as string, {}), updatedUtcMs: r.updated_utc_ms as number };
  }

  saveWidget(w: { id?: string; projectId?: string | null; name: string; type: string; schemaVersion?: number; definition: Record<string, unknown> }): WidgetDto {
    const l = this.library;
    l.assertWritable();
    const id = w.id ?? uuidv7();
    l.db.prepare(`INSERT INTO widget(id,project_id,name,type,schema_version,definition_json,updated_utc_ms) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, schema_version=excluded.schema_version, definition_json=excluded.definition_json, project_id=excluded.project_id, updated_utc_ms=excluded.updated_utc_ms`)
      .run(id, w.projectId ?? null, w.name, w.type, w.schemaVersion ?? 1, JSON.stringify(w.definition), Date.now());
    this.emit('widgets-changed');
    return this.getWidget(id);
  }

  deleteWidget(id: string): void {
    const l = this.library;
    l.assertWritable();
    tx(l.db, () => {
      l.db.prepare('DELETE FROM widget_set_item WHERE widget_id=?').run(id);
      l.db.prepare('DELETE FROM widget WHERE id=?').run(id);
    });
    this.emit('widgets-changed');
  }

  listWidgetSets(projectId: string): { id: string; name: string; items: { widgetId: string; z: number; layout: unknown }[] }[] {
    const l = this.library;
    return (l.db.prepare('SELECT * FROM widget_set WHERE project_id=? OR project_id IS NULL ORDER BY name').all(projectId) as Record<string, unknown>[]).map((s) => ({
      id: s.id as string, name: s.name as string,
      items: (l.db.prepare('SELECT * FROM widget_set_item WHERE set_id=? ORDER BY z').all(s.id as string) as Record<string, unknown>[]).map((i) => ({ widgetId: i.widget_id as string, z: i.z as number, layout: j(i.layout_json as string, {}) })),
    }));
  }

  saveWidgetSet(input: { id?: string; projectId: string | null; name: string; items: { widgetId: string; z?: number; layout: unknown }[] }): string {
    const l = this.library;
    l.assertWritable();
    const id = input.id ?? uuidv7();
    tx(l.db, () => {
      l.db.prepare('INSERT INTO widget_set(id,project_id,name) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(id, input.projectId, input.name);
      l.db.prepare('DELETE FROM widget_set_item WHERE set_id=?').run(id);
      input.items.forEach((it, i) => l.db.prepare('INSERT INTO widget_set_item(set_id,widget_id,z,layout_json) VALUES (?,?,?,?)').run(id, it.widgetId, it.z ?? i, JSON.stringify(it.layout)));
    });
    this.emit('widgets-changed');
    return id;
  }

  // ------------------------------------------------------------------ map scenes

  listMapScenes(projectId: string): MapSceneDto[] {
    return (this.library.db.prepare('SELECT * FROM map_scene WHERE project_id=? ORDER BY updated_utc_ms DESC').all(projectId) as Record<string, unknown>[])
      .map((r) => ({ id: r.id as string, projectId, style: r.style as string, camera: j(r.camera_json as string, {}), snapshotRelPath: r.snapshot_rel_path as string | null, updatedUtcMs: r.updated_utc_ms as number }));
  }

  saveMapScene(s: { id?: string; projectId: string; style: string; camera: unknown; snapshotRelPath?: string | null }): MapSceneDto {
    const l = this.library;
    l.assertWritable();
    const id = s.id ?? uuidv7();
    l.db.prepare(`INSERT INTO map_scene(id,project_id,style,camera_json,snapshot_rel_path,updated_utc_ms) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET style=excluded.style, camera_json=excluded.camera_json, snapshot_rel_path=COALESCE(excluded.snapshot_rel_path, map_scene.snapshot_rel_path), updated_utc_ms=excluded.updated_utc_ms`)
      .run(id, s.projectId, s.style, JSON.stringify(s.camera ?? {}), s.snapshotRelPath ?? null, Date.now());
    this.emit('projects-changed');
    return this.listMapScenes(s.projectId).find((m) => m.id === id)!;
  }

  // ------------------------------------------------------------------ render queue

  queueRender(input: { projectId: string; sequenceId?: string | null; preset: Record<string, unknown>; outputName?: string }): RenderJobDto {
    const l = this.library;
    l.assertWritable();
    const id = uuidv7();
    l.db.prepare(`INSERT INTO render_job(id,project_id,sequence_id,preset_json,output_name,status,host,progress,created_utc_ms) VALUES (?,?,?,?,?, 'queued', ?, 0, ?)`)
      .run(id, input.projectId, input.sequenceId ?? null, JSON.stringify(input.preset), input.outputName ?? null, os.hostname(), Date.now());
    l.logEvent('render.queue', { id, preset: input.preset });
    this.emit('render-changed');
    queueMicrotask(() => this.pumpRenderQueue());
    return this.getRenderJob(id);
  }

  listRenderJobs(projectId?: string): RenderJobDto[] {
    const rows = (projectId
      ? this.library.db.prepare('SELECT * FROM render_job WHERE project_id=? ORDER BY created_utc_ms DESC').all(projectId)
      : this.library.db.prepare('SELECT * FROM render_job ORDER BY created_utc_ms DESC LIMIT 200').all()) as Record<string, unknown>[];
    return rows.map((r) => this.jobRow(r));
  }

  getRenderJob(id: string): RenderJobDto {
    const r = this.library.db.prepare('SELECT * FROM render_job WHERE id=?').get(id) as Record<string, unknown> | undefined;
    if (!r) throw new Error(`Render-Job ${id} nicht gefunden`);
    return this.jobRow(r);
  }

  private jobRow(r: Record<string, unknown>): RenderJobDto {
    return {
      id: r.id as string, projectId: r.project_id as string, sequenceId: r.sequence_id as string | null, preset: j(r.preset_json as string, {}),
      outputName: r.output_name as string | null, status: r.status as string, progress: r.progress as number, error: r.error as string | null,
      createdUtcMs: r.created_utc_ms as number, startedUtcMs: r.started_utc_ms as number | null, finishedUtcMs: r.finished_utc_ms as number | null,
    };
  }

  cancelRender(id: string): void {
    const j0 = this.getRenderJob(id);
    if (j0.status === 'queued') this.library.db.prepare("UPDATE render_job SET status='cancelled', finished_utc_ms=? WHERE id=?").run(Date.now(), id);
    else if (j0.status === 'running') this.renderer?.cancel(id);
    this.emit('render-changed');
  }

  updateRenderJob(id: string, patch: { status?: string; progress?: number; error?: string | null; outputName?: string }): void {
    const l = this.library;
    const now = Date.now();
    if (patch.status === 'running') l.db.prepare('UPDATE render_job SET status=?, started_utc_ms=? WHERE id=?').run('running', now, id);
    else if (patch.status) l.db.prepare('UPDATE render_job SET status=?, finished_utc_ms=?, error=? WHERE id=?').run(patch.status, now, patch.error ?? null, id);
    if (patch.progress !== undefined) l.db.prepare('UPDATE render_job SET progress=? WHERE id=?').run(patch.progress, id);
    if (patch.outputName) l.db.prepare('UPDATE render_job SET output_name=? WHERE id=?').run(patch.outputName, id);
    this.emit('render-changed', id);
  }

  private pumping = false;
  async pumpRenderQueue(): Promise<void> {
    if (this.pumping || !this.renderer || !this.isOpen) return;
    this.pumping = true;
    try {
      for (;;) {
        if (!this.isOpen) break;
        const next = this.library.db.prepare("SELECT id FROM render_job WHERE status='queued' ORDER BY created_utc_ms LIMIT 1").get() as { id: string } | undefined;
        if (!next) break;
        const job = this.getRenderJob(next.id);
        this.updateRenderJob(job.id, { status: 'running', progress: 0 });
        try {
          const out = await this.renderer.run(this, job, (p) => this.updateRenderJob(job.id, { progress: p }));
          this.updateRenderJob(job.id, { status: 'done', progress: 1, outputName: out });
        } catch (e) {
          const cancelled = (e as Error).message === 'cancelled';
          this.updateRenderJob(job.id, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? null : (e as Error).message });
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  // ------------------------------------------------------------------ misc

  libraryEvents(limit = 100): { at: number; host: string; kind: string; details: unknown }[] {
    return (this.library.db.prepare('SELECT * FROM library_event ORDER BY at_utc_ms DESC LIMIT ?').all(limit) as Record<string, unknown>[])
      .map((r) => ({ at: r.at_utc_ms as number, host: r.host as string, kind: r.kind as string, details: j(r.details_json as string, {}) }));
  }
}

export interface RenderExecutor {
  run(engine: Engine, job: RenderJobDto, onProgress: (p: number) => void): Promise<string>;
  cancel(jobId: string): void;
}

// ------------------------------------------------------------------ helpers

export function localDate(utcMs: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utcMs));
}

/** UTC range [start, end) of a local calendar day in a timezone. */
export function localDayRange(day: string, tz: string): [number, number] {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const off = tzOffsetMs(guess, tz);
  const start = guess - off;
  const nextGuess = Date.UTC(y, m - 1, d + 1, 0, 0, 0);
  const end = nextGuess - tzOffsetMs(nextGuess, tz);
  return [start, end - 1];
}

function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(utcMs));
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - utcMs;
}

function partialHash(file: string, size: number): string {
  const h = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const n = Math.min(1 << 20, size);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, 0);
    h.update(buf);
    if (size > n) {
      fs.readSync(fd, buf, 0, n, Math.max(0, size - n));
      h.update(buf);
    }
  } finally {
    fs.closeSync(fd);
  }
  h.update(String(size));
  return h.digest('hex');
}

function fullHashSync(file: string): string {
  const h = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(4 << 20);
  try {
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

export { classifyFile, VIDEO_EXT };
export type { ScanItem, TelemetryFormat, TrackPoint, Metric, Anchor };
