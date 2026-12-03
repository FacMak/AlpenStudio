/**
 * "Für anderen Rechner vorbereiten" (prepare for another machine).
 *
 *  1. preconditions: rw session, lock still owned, no running imports/render jobs
 *  2. DB: integrity_check + foreign_key_check, rolling backup snapshot (db/backups)
 *  3. media: every referenced file exists, size matches, SHA-256 matches (mode 'full')
 *  4. originals/: no unreferenced files, no *.partial leftovers
 *  5. caches: per-machine cache dir is outside the library; no cache-like dirs inside it
 *  6. DB -> single self-contained file (WAL checkpoint / DELETE mode), close, assert no sidecars
 *  7. write report (reports/prepare-<ts>.json, library-relative paths only) + update library.json
 *  8. release lock -> safe to eject
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup } from 'node:sqlite';
import type { Library } from './library.ts';
import { sha256File, sha256FileSync, writeJsonAtomic, MANIFEST } from './library.ts';
import { integrityCheck, foreignKeyCheck, consolidateToSingleFile, sidecarFiles, fsyncPath } from './db.ts';
import { libraryCacheDir, findCacheLikeDirsInLibrary } from './cache.ts';
import { isInside } from './relpath.ts';
import { listFilesRel, checkCounters } from './recovery.ts';

export interface PrepareOptions {
  /** 'full' re-hashes every file (slow for TBs), 'size' only checks existence+size. */
  verify?: 'full' | 'size';
  keepBackups?: number;
  onProgress?: (done: number, total: number, rel: string) => void;
}

export interface PrepareReport {
  format: 'alpenstudio-prepare-report';
  libraryId: string;
  at: string;
  hostname: string;
  platform: string;
  verify: 'full' | 'size';
  durationMs: number;
  db: { integrity: string[]; fkViolations: number; counterMismatches: string[]; backup: string | null; sidecarsAfterClose: string[] };
  files: { total: number; bytes: number; missing: string[]; sizeMismatch: string[]; hashMismatch: string[]; unhashed: string[] };
  originals: { unreferenced: string[]; partials: string[] };
  cache: { outsideLibrary: boolean; cacheLikeDirsInLibrary: string[] };
  blockers: string[];
  ok: boolean;
  safeToEject: boolean;
  manifest: { rel: string; size: number; sha256: string | null }[];
}

export async function prepareForOtherMachine(lib: Library, opts: PrepareOptions = {}): Promise<PrepareReport> {
  const t0 = Date.now();
  lib.assertWritable();
  if (!lib.lock || !lib.lock.heartbeat()) throw new Error('lock not owned – cannot prepare');
  const verify = opts.verify ?? 'full';
  const blockers: string[] = [];

  const running = lib.db
    .prepare(
      `SELECT (SELECT count(*) FROM render_job WHERE status='running') AS r,
              (SELECT count(*) FROM import_batch WHERE status='running') AS i,
              (SELECT count(*) FROM media_asset WHERE status='importing') AS a`,
    )
    .get() as { r: number; i: number; a: number };
  if (running.r) blockers.push(`${running.r} render job(s) running`);
  if (running.i || running.a) blockers.push(`import in progress (${running.i} batch / ${running.a} assets)`);

  const integrity = integrityCheck(lib.db);
  const fkViolations = foreignKeyCheck(lib.db).length;
  const counterMismatches = checkCounters(lib);
  if (integrity.length) blockers.push('database integrity_check failed');
  if (fkViolations) blockers.push(`${fkViolations} foreign key violation(s)`);
  if (counterMismatches.length) blockers.push('import counters inconsistent');

  // --- media files
  const rows = lib.db
    .prepare(`SELECT f.rel_path, f.size_bytes, f.sha256 FROM media_file f JOIN media_asset a ON a.id=f.asset_id WHERE a.status='ready' ORDER BY f.rel_path`)
    .all() as { rel_path: string; size_bytes: number | null; sha256: string | null }[];
  const files = { total: rows.length, bytes: 0, missing: [] as string[], sizeMismatch: [] as string[], hashMismatch: [] as string[], unhashed: [] as string[] };
  const manifest: PrepareReport['manifest'] = [];
  let i = 0;
  for (const r of rows) {
    opts.onProgress?.(i++, rows.length, r.rel_path);
    const abs = lib.abs(r.rel_path);
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      files.missing.push(r.rel_path);
      continue;
    }
    files.bytes += st.size;
    if (r.size_bytes !== null && st.size !== r.size_bytes) files.sizeMismatch.push(r.rel_path);
    if (!r.sha256) files.unhashed.push(r.rel_path);
    else if (verify === 'full' && (await sha256File(abs)) !== r.sha256) files.hashMismatch.push(r.rel_path);
    manifest.push({ rel: r.rel_path, size: st.size, sha256: r.sha256 });
  }
  if (files.missing.length) blockers.push(`${files.missing.length} referenced file(s) missing`);
  if (files.sizeMismatch.length || files.hashMismatch.length) blockers.push('file content changed/corrupted');

  // --- originals hygiene (reported, not blocking: data is still complete)
  const referenced = new Set(rows.map((r) => r.rel_path.toLowerCase()));
  const all = listFilesRel(lib.root, 'originals');
  const originals = {
    partials: all.filter((f) => f.endsWith('.partial')),
    unreferenced: all.filter((f) => !f.endsWith('.partial') && !referenced.has(f.toLowerCase())),
  };

  // --- caches
  const cache = {
    outsideLibrary: !isInside(lib.root, libraryCacheDir(lib.id)) && (lib.cacheDir === null || !isInside(lib.root, lib.cacheDir)),
    cacheLikeDirsInLibrary: findCacheLikeDirsInLibrary(lib.root).map((p) => lib.rel(p)),
  };
  if (!cache.outsideLibrary) blockers.push('local cache located inside library');
  if (cache.cacheLikeDirsInLibrary.length) blockers.push('cache-like folders inside library');

  // --- DB backup snapshot (consistent online copy via SQLite backup API)
  let backupRel: string | null = null;
  if (integrity.length === 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupRel = `db/backups/library-${stamp}.sqlite`;
    fs.mkdirSync(path.dirname(lib.abs(backupRel)), { recursive: true });
    await backup(lib.db, lib.abs(backupRel));
    fsyncPath(lib.abs(backupRel));
    const keep = opts.keepBackups ?? 3;
    const all = fs.readdirSync(lib.abs('db/backups')).filter((f) => /^library-.*\.sqlite$/.test(f)).sort();
    for (const f of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(lib.abs(`db/backups/${f}`), { force: true });
  }

  const ok = blockers.length === 0;
  const at = new Date().toISOString();
  const reportRel = `reports/prepare-${at.replace(/[:.]/g, '-')}.json`;
  lib.logEvent('prepare_for_transfer', { ok, blockers, report: reportRel });
  lib.db.prepare('INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('last_prepared_at', at);

  // --- single-file DB, close, verify no sidecars
  consolidateToSingleFile(lib.db);
  const dbFile = lib.dbPath;
  lib.close(); // closes DB + releases lock
  fsyncPath(dbFile);
  const sc = sidecarFiles(dbFile);
  const sidecarsAfterClose = Object.entries(sc).filter(([, v]) => v).map(([k]) => k);
  if (sidecarsAfterClose.length) blockers.push(`DB sidecar files remain: ${sidecarsAfterClose.join(',')}`);

  const report: PrepareReport = {
    format: 'alpenstudio-prepare-report',
    libraryId: lib.id,
    at,
    hostname: os.hostname(),
    platform: process.platform,
    verify,
    durationMs: Date.now() - t0,
    db: { integrity, fkViolations, counterMismatches, backup: backupRel, sidecarsAfterClose },
    files,
    originals,
    cache,
    blockers,
    ok: blockers.length === 0,
    safeToEject: blockers.length === 0 && !fs.existsSync(path.join(lib.root, 'lock', 'library.lock')),
    manifest,
  };
  writeJsonAtomic(lib.abs(reportRel), report);
  const m = JSON.parse(fs.readFileSync(path.join(lib.root, MANIFEST), 'utf8'));
  // Hash of the closed, single-file DB: the next rw open (on the other machine) verifies it once.
  m.lastPrepared = { at, hostname: os.hostname(), report: reportRel, ok: report.ok, dbSha256: sha256FileSync(dbFile), dbSize: fs.statSync(dbFile).size };
  writeJsonAtomic(path.join(lib.root, MANIFEST), m);
  return report;
}
