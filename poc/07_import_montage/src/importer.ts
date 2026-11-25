/**
 * Import orchestrator (copy-first) on top of the engine's Library.importFile():
 *   plan (scan items) -> dedupe -> copy+hash+verify per file -> attach chapters/sidecars to the
 *   item's asset -> write probe metadata/device -> journal -> card verification ("Karte kann
 *   formatiert werden" only if EVERY relevant source file is provably in the library).
 *
 * Resume: a journal (library-relative reports/import-<batchId>.json) records per-file results.
 * After an abort/crash the library is reopened (engine recovery rolls back half-finished
 * imports), resumeImport() reloads the journal, re-validates finished entries against the DB and
 * continues with the rest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { tx, uuidv7, writeJsonAtomic, type Library } from '../../../packages/engine/src/library/index.ts';
import { Deduper, fullSha256, type DedupeHit } from './dedupe.ts';
import type { ImportItem, ScanResult, SourceFile } from './scanner.ts';

export interface ImportProgress {
  phase: 'dedupe' | 'copy' | 'verify' | 'done';
  item: number;
  items: number;
  file?: string;
  bytesDone: number;
  bytesTotal: number;
  /** MB/s averaged over the batch */
  rateMBps: number;
}

export interface FileResult {
  sourceRel: string;
  size: number;
  mtimeMs: number;
  role: 'original' | 'low_res' | 'thumbnail' | 'sidecar';
  status: 'pending' | 'imported' | 'duplicate' | 'failed';
  sha256?: string;
  fileId?: string;
  relPath?: string;
  error?: string;
}

export interface ItemResult {
  key: string;
  status: 'pending' | 'imported' | 'duplicate' | 'same_essence_imported' | 'partial' | 'failed';
  assetId?: string;
  dedupe?: DedupeHit[];
  files: FileResult[];
}

export interface ImportJournal {
  format: 'telemyra-import-journal';
  version: 1;
  batchId: string;
  sourceRoot: string;
  sourceLabel: string;
  startedAt: string;
  items: ItemResult[];
}

export interface ImportOptions {
  onProgress?: (p: ImportProgress) => void;
  signal?: AbortSignal;
  /** enable stage-4 essence hashing (info only) */
  essence?: boolean;
  /** test hook: throw inside the n-th file copy after the bytes are on disk (simulated crash) */
  crashAtFile?: number;
}

export interface CardVerdict {
  safeToFormat: boolean;
  checkedFiles: number;
  reasons: string[];
  notInLibrary: string[];
  ignoredOnCard: string[];
  unknownOnCard: string[];
  verifyMs: number;
}

export class ImportAborted extends Error {}

const journalRel = (batchId: string) => `reports/import-${batchId}.json`;

function allFiles(it: ImportItem): { f: SourceFile; role: FileResult['role'] }[] {
  return [...it.chapters.map((f) => ({ f, role: 'original' as const })), ...it.sidecars.map((s) => ({ f: s.file, role: s.role }))];
}

export function planJournal(scan: ScanResult, batchId: string, label: string): ImportJournal {
  return {
    format: 'telemyra-import-journal', version: 1, batchId, sourceRoot: scan.root, sourceLabel: label,
    startedAt: new Date().toISOString(),
    items: scan.items.map((it) => ({
      key: it.key, status: 'pending',
      files: allFiles(it).map(({ f, role }) => ({ sourceRel: f.rel, size: f.size, mtimeMs: f.mtimeMs, role, status: 'pending' })),
    })),
  };
}

function saveJournal(lib: Library, j: ImportJournal): void {
  writeJsonAtomic(lib.abs(journalRel(j.batchId)), j);
}

export function loadJournal(lib: Library, batchId: string): ImportJournal {
  return JSON.parse(fs.readFileSync(lib.abs(journalRel(batchId)), 'utf8')) as ImportJournal;
}

/** upsert a device row keyed by (kind, serial hash) or (kind, model) */
export function upsertDevice(lib: Library, d: ImportItem['device']): string | null {
  if (d.vendor === 'other') return null;
  const row = lib.db
    .prepare('SELECT id FROM device WHERE kind=? AND coalesce(serial,\'\')=? AND coalesce(model,\'\')=?')
    .get(d.vendor, d.serialHash ?? '', d.model ?? '') as { id: string } | undefined;
  if (row) return row.id;
  const id = uuidv7();
  lib.db.prepare('INSERT INTO device(id,kind,model,serial,label,meta_json) VALUES (?,?,?,?,?,?)')
    .run(id, d.vendor, d.model ?? null, d.serialHash ?? null, null, JSON.stringify({ firmware: d.firmware, confidence: d.confidence, serialIsHash: !!d.serialHash }));
  return id;
}

function writeAssetMeta(lib: Library, assetId: string, it: ImportItem): void {
  const m = it.meta;
  const probe = { scanner: { cls: it.cls, warnings: it.warnings, captured: it.captured, chapters: it.chapters.map((c) => c.name) }, ffprobe: it.probe?.primary, gopro: it.probe?.gopro };
  lib.db.prepare(`UPDATE media_asset SET duration_ms=?, width=?, height=?, fps_num=?, fps_den=?, codec=?, projection=?,
                   time_source=?, probe_json=?, updated_utc_ms=? WHERE id=?`)
    .run(m.durationMs ?? null, m.width ?? null, m.height ?? null, m.fpsNum ?? null, m.fpsDen ?? null, m.codec ?? null,
      m.projection ?? null, it.captured.source, JSON.stringify(probe), Date.now(), assetId);
}

/** Poll the currently copying ".partial" for byte-level progress (importFile has no callback). */
function partialWatcher(lib: Library, onBytes: (n: number) => void): () => void {
  const t = setInterval(() => {
    const r = lib.db.prepare("SELECT f.rel_path FROM media_file f JOIN media_asset a ON a.id=f.asset_id WHERE a.status='importing' LIMIT 1").get() as { rel_path: string } | undefined;
    if (!r) return;
    try {
      onBytes(fs.statSync(lib.abs(r.rel_path) + '.partial').size);
    } catch { /* not yet created / already renamed */ }
  }, 100);
  return () => clearInterval(t);
}

export async function runImport(lib: Library, scan: ScanResult, label: string, opts: ImportOptions = {}, journal?: ImportJournal): Promise<ImportJournal> {
  const batchId = journal?.batchId ?? lib.beginImportBatch(label);
  if (journal) lib.db.prepare("UPDATE import_batch SET status='running' WHERE id=?").run(batchId);
  const j = journal ?? planJournal(scan, batchId, label);
  saveJournal(lib, j);
  const dd = new Deduper(lib);
  const items = scan.items;
  const bytesTotal = items.reduce((s, it) => s + it.totalBytes, 0);
  let bytesDone = 0;
  let inFlight = 0;
  const t0 = performance.now();
  const report = (phase: ImportProgress['phase'], i: number, file?: string) =>
    opts.onProgress?.({ phase, item: i, items: items.length, file, bytesDone: bytesDone + inFlight, bytesTotal, rateMBps: (bytesDone + inFlight) / 1e6 / Math.max(1e-3, (performance.now() - t0) / 1000) });
  let fileCounter = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const ir = j.items.find((x) => x.key === it.key)!;
    if (ir.status !== 'pending' && ir.status !== 'partial') {
      bytesDone += it.totalBytes;
      // already handled before the abort -> still register for in-batch dedupe
      for (const c of it.chapters) dd.accept({ path: c.abs, name: c.name, size: c.size, durationMs: it.meta.durationMs });
      continue;
    }
    if (opts.signal?.aborted) {
      saveJournal(lib, j);
      throw new ImportAborted('aborted by user');
    }
    // ---- dedupe on the recording's original chapters
    report('dedupe', i, it.chapters[0]!.rel);
    const hits: DedupeHit[] = [];
    for (const c of it.chapters) {
      hits.push(await dd.check({ path: c.abs, name: c.name, size: c.size, durationMs: it.chapters.length === 1 ? it.meta.durationMs : undefined, creationTag: it.meta.creationTimeTag }, { essence: opts.essence }));
    }
    ir.dedupe = hits;
    if (hits.every((h) => h.verdict === 'duplicate')) {
      ir.status = 'duplicate';
      for (const fr of ir.files) if (fr.role === 'original') {
        const h = hits[ir.files.indexOf(fr)]!;
        fr.status = 'duplicate';
        if (h.against?.kind === 'library') { fr.fileId = h.against.fileId; fr.relPath = h.against.relPath; }
      }
      // sidecars of a duplicate recording: not re-imported (the library copy has its own)
      for (const fr of ir.files) if (fr.role !== 'original') fr.status = 'duplicate';
      bytesDone += it.totalBytes;
      saveJournal(lib, j);
      continue;
    }

    // ---- copy
    const deviceId = upsertDevice(lib, it.device);
    let assetId = ir.assetId;
    const files = allFiles(it);
    for (let k = 0; k < files.length; k++) {
      const { f, role } = files[k]!;
      const fr = ir.files[k]!;
      if (fr.status === 'imported') { bytesDone += f.size; continue; }
      if (opts.signal?.aborted) {
        ir.status = 'partial';
        saveJournal(lib, j);
        throw new ImportAborted('aborted by user');
      }
      report('copy', i, f.rel);
      const stop = partialWatcher(lib, (n) => { inFlight = n; report('copy', i, f.rel); });
      fileCounter++;
      const crashHere = opts.crashAtFile === fileCounter;
      try {
        const r = await lib.importFile(f.abs, {
          kind: it.kind, batchId, deviceId: deviceId ?? undefined,
          capturedUtcMs: it.captured.source === 'file_mtime' ? undefined : it.captured.utcMs,
          verify: true,
          beforeCommit: crashHere ? () => { throw new Error('SIMULATED CRASH before commit'); } : undefined,
        });
        if (!assetId) {
          assetId = r.assetId;
          ir.assetId = assetId;
          writeAssetMeta(lib, assetId, it);
        } else {
          // attach chapter/sidecar to the recording's asset (engine gap: importFile always creates an asset)
          const tmpAsset = r.assetId;
          tx(lib.db, () => {
            lib.db.prepare('UPDATE media_file SET asset_id=?, role=? WHERE id=?').run(assetId!, role, r.fileId);
            lib.db.prepare('DELETE FROM media_asset WHERE id=?').run(tmpAsset);
          });
        }
        if (role !== 'original' && assetId === r.assetId) lib.db.prepare('UPDATE media_file SET role=? WHERE id=?').run(role, r.fileId);
        Object.assign(fr, { status: 'imported', sha256: r.sha256, fileId: r.fileId, relPath: r.relPath });
        dd.accept({ path: f.abs, name: f.name, size: f.size, sha256: r.sha256 });
      } finally {
        stop();
        inFlight = 0;
      }
      bytesDone += f.size;
      saveJournal(lib, j);
    }
    ir.status = hits.some((h) => h.verdict === 'same_essence') ? 'same_essence_imported' : 'imported';
    saveJournal(lib, j);
  }
  lib.finishImportBatch(batchId);
  report('done', items.length);
  saveJournal(lib, j);
  return j;
}

/**
 * Resume after abort/crash. Re-validates every "imported" journal entry against the DB (a crash
 * between copy and DB commit is rolled back by engine recovery -> entry is reset to pending).
 */
export async function resumeImport(lib: Library, scan: ScanResult, batchId: string, opts: ImportOptions = {}): Promise<ImportJournal> {
  const j = loadJournal(lib, batchId);
  let reset = 0;
  for (const ir of j.items) {
    for (const fr of ir.files) {
      if (fr.status !== 'imported') continue;
      const row = lib.db.prepare("SELECT f.sha256 FROM media_file f JOIN media_asset a ON a.id=f.asset_id WHERE f.id=? AND a.status='ready'").get(fr.fileId!) as { sha256: string } | undefined;
      if (!row || row.sha256 !== fr.sha256) {
        Object.assign(fr, { status: 'pending', fileId: undefined, relPath: undefined, sha256: undefined });
        reset++;
      }
    }
    if (ir.assetId && !lib.db.prepare("SELECT 1 FROM media_asset WHERE id=? AND status='ready'").get(ir.assetId)) {
      ir.assetId = undefined;
      for (const fr of ir.files) if (fr.status === 'imported') { fr.status = 'pending'; reset++; }
    }
    if (ir.files.some((f) => f.status === 'pending') && ir.status !== 'pending') ir.status = 'partial';
  }
  lib.logEvent('import_resume', { batchId, reset });
  return runImport(lib, scan, j.sourceLabel, opts, j);
}

/**
 * "Karte kann formatiert werden": every importable source file must be (a) unchanged on the card,
 * (b) present in the library with a recorded SHA-256 and (c) the library copy must re-hash to the
 * same value. Ignored system files are listed; unknown files block (user must acknowledge).
 */
export async function verifyCard(lib: Library, scan: ScanResult, j: ImportJournal, opts: { rehashSource?: boolean; acknowledgeUnknown?: boolean } = {}): Promise<CardVerdict> {
  const t0 = performance.now();
  const reasons: string[] = [];
  const notInLibrary: string[] = [];
  let checked = 0;
  const batch = lib.db.prepare('SELECT status FROM import_batch WHERE id=?').get(j.batchId) as { status: string } | undefined;
  if (batch?.status !== 'done') reasons.push(`import batch not finished (status=${batch?.status})`);
  for (const it of scan.items) {
    for (const { f } of allFiles(it)) {
      checked++;
      const st = fs.statSync(f.abs, { throwIfNoEntry: false });
      if (!st || st.size !== f.size || Math.round(st.mtimeMs) !== Math.round(f.mtimeMs)) {
        reasons.push(`source changed since scan: ${f.rel}`);
        continue;
      }
      const srcSha = opts.rehashSource ?? true ? await fullSha256(f.abs) : undefined;
      const fr = j.items.find((x) => x.key === it.key)?.files.find((x) => x.sourceRel === f.rel);
      const sha = srcSha ?? fr?.sha256;
      const rows = sha ? (lib.db.prepare("SELECT f.rel_path FROM media_file f JOIN media_asset a ON a.id=f.asset_id WHERE f.sha256=? AND a.status='ready'").all(sha) as { rel_path: string }[]) : [];
      // a duplicate sidecar (LRV/THM of an already imported recording) is not required to be in the library
      if (!rows.length) {
        if (fr?.status === 'duplicate' && fr.role !== 'original') continue;
        notInLibrary.push(f.rel);
        continue;
      }
      let ok = false;
      for (const r of rows) {
        if ((await fullSha256(lib.abs(r.rel_path))) === sha) { ok = true; break; }
      }
      if (!ok) notInLibrary.push(`${f.rel} (library copy fails re-hash)`);
    }
  }
  if (notInLibrary.length) reasons.push(`${notInLibrary.length} file(s) not provably in library`);
  if (scan.unknown.length && !opts.acknowledgeUnknown) reasons.push(`${scan.unknown.length} unknown file(s) on card not imported – acknowledge first`);
  if (scan.orphanSidecars.length) reasons.push(`${scan.orphanSidecars.length} orphan sidecar(s) (LRV/THM without recording) – acknowledge first`);
  const verdict: CardVerdict = {
    safeToFormat: reasons.length === 0, checkedFiles: checked, reasons, notInLibrary,
    ignoredOnCard: scan.ignored, unknownOnCard: scan.unknown, verifyMs: performance.now() - t0,
  };
  lib.logEvent('card_verify', { batchId: j.batchId, safeToFormat: verdict.safeToFormat, reasons });
  return verdict;
}

export function sourceLabelOf(root: string): string {
  return `${path.basename(root)}#${createHash('sha256').update(root).digest('hex').slice(0, 6)}`;
}
