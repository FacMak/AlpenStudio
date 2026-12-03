/**
 * Recovery after an unclean session end (crash, power loss, disk yanked).
 * Order matters:
 *   1. SQLite itself rolls back a hot journal on first rw access (done in openLibrary).
 *   2. integrity_check + foreign_key_check  -> if not ok: refuse rw, point user to db/backups.
 *   3. App-level: roll back half-finished imports, drop *.partial copies, quarantine
 *      unreferenced files in originals/, mark running jobs/batches interrupted, verify counters.
 * Never deletes a fully copied, referenced original; unknown files are moved, not deleted.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Library } from './library.ts';
import { tx, integrityCheck, foreignKeyCheck, openDb, type Db } from './db.ts';
import type { LockInfo } from './lock.ts';

export interface RecoveryReport {
  at: string;
  reason: string | null;
  sidecarsBefore: { journal: boolean; wal: boolean; shm: boolean };
  integrity: string[];
  fkViolations: number;
  rolledBackImports: string[];       // rel paths
  removedPartials: string[];
  quarantined: string[];
  missingFiles: string[];
  interruptedRenderJobs: number;
  abortedBatches: number;
  counterMismatches: string[];
  ok: boolean;
}

export function listFilesRel(root: string, sub: string): string[] {
  const out: string[] = [];
  const base = path.join(root, sub);
  if (!fs.existsSync(base)) return out;
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(root, p).split(path.sep).join('/'));
    }
  };
  walk(base);
  return out;
}

function forceRemove(p: string): void {
  try {
    fs.chmodSync(p, 0o666);
  } catch { /* ignore */ }
  fs.rmSync(p, { force: true });
}

export function checkCounters(lib: Library): string[] {
  const rows = lib.db
    .prepare(
      `SELECT b.id, b.file_count, b.byte_count,
              (SELECT count(*) FROM media_asset a JOIN media_file f ON f.asset_id=a.id
                 WHERE a.import_batch_id=b.id AND a.status='ready') AS n,
              (SELECT coalesce(sum(f.size_bytes),0) FROM media_asset a JOIN media_file f ON f.asset_id=a.id
                 WHERE a.import_batch_id=b.id AND a.status='ready') AS bytes
         FROM import_batch b`,
    )
    .all() as { id: string; file_count: number; byte_count: number; n: number; bytes: number }[];
  return rows
    .filter((r) => r.file_count !== r.n || r.byte_count !== r.bytes)
    .map((r) => `batch ${r.id}: counter ${r.file_count}/${r.byte_count} vs actual ${r.n}/${r.bytes}`);
}

/**
 * Check a DB file without taking the library lock (e.g. before opening, or in a repair dialog).
 * Returns [] if healthy, otherwise SQLite messages / error text.
 */
export interface CheckDbOptions {
  /** If a hot journal / WAL is present, the file is a copy we own: open rw so SQLite can recover. */
  allowRecovery?: boolean;
  /** Expected libraryId (meta.library_id) – detects swapped / foreign DB files. */
  expectLibraryId?: string;
}

/**
 * Structural + SQLite + app-level health check of a library DB file.
 * integrity_check alone is NOT enough: an empty (0-byte) file is a valid empty DB, and a file
 * truncated by < 1 page may still pass. Hence the extra size / schema / identity checks.
 */
export function checkDbFile(dbFile: string, opts: CheckDbOptions = {}): string[] {
  let db: Db | null = null;
  const issues: string[] = [];
  try {
    const size = fs.statSync(dbFile).size;
    if (size === 0) return ['database file is empty (0 bytes) – truncated?'];
    const hasSidecar = fs.existsSync(dbFile + '-journal') || fs.existsSync(dbFile + '-wal');
    db = openDb(dbFile, opts.allowRecovery && hasSidecar ? { journalMode: 'DELETE' } : { readOnly: true });
    issues.push(...integrityCheck(db));
    if (issues.length) return issues;
    const ps = (db.prepare('PRAGMA page_size').get() as { page_size: number }).page_size;
    const pc = (db.prepare('PRAGMA page_count').get() as { page_count: number }).page_count;
    const sizeNow = fs.statSync(dbFile).size;
    if (sizeNow % ps !== 0) issues.push(`file size ${sizeNow} is not a multiple of page size ${ps} (partial page – truncated?)`);
    if (pc * ps > sizeNow) issues.push(`header claims ${pc} pages but file holds only ${Math.floor(sizeNow / ps)}`);
    const uv = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (uv === 0) issues.push('schema version 0 – not an initialised AlpenStudio library DB');
    else if (opts.expectLibraryId) {
      const r = db.prepare("SELECT value FROM meta WHERE key='library_id'").get() as { value: string } | undefined;
      if (r?.value !== opts.expectLibraryId) issues.push(`library_id mismatch (${r?.value} != ${opts.expectLibraryId})`);
    }
    return issues;
  } catch (e) {
    return [...issues, `open/read failed: ${(e as Error).message}`];
  } finally {
    db?.close();
  }
}

/**
 * Restore the newest healthy snapshot from db/backups. The damaged DB (and any sidecars) is kept
 * as db/damaged-<ts>/ for forensics – nothing is deleted. Returns the restored backup's rel path.
 * After restore, run recovery: files imported after the snapshot show up as unreferenced and are
 * quarantined (not lost) so they can be re-adopted.
 */
export function restoreFromBackup(libraryRoot: string, dbRel = 'db/library.sqlite'): string {
  const dbFile = path.join(libraryRoot, ...dbRel.split('/'));
  const bdir = path.join(libraryRoot, 'db', 'backups');
  const candidates = fs.existsSync(bdir)
    ? fs.readdirSync(bdir).filter((f) => /^library-.*\.sqlite$/.test(f)).sort().reverse()
    : [];
  for (const f of candidates) {
    const b = path.join(bdir, f);
    if (checkDbFile(b).length > 0) continue;
    const dmg = path.join(libraryRoot, 'db', `damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(dmg, { recursive: true });
    for (const s of ['', '-journal', '-wal', '-shm']) {
      if (fs.existsSync(dbFile + s)) fs.renameSync(dbFile + s, path.join(dmg, path.basename(dbFile) + s));
    }
    fs.copyFileSync(b, dbFile);
    return `db/backups/${f}`;
  }
  throw new Error('no healthy backup found in db/backups');
}

export function runRecovery(
  lib: Library,
  ctx: { sidecarsBefore: { journal: boolean; wal: boolean; shm: boolean }; tookOver: { previous: LockInfo | null; reason: string } | null },
): RecoveryReport {
  const rep: RecoveryReport = {
    at: new Date().toISOString(),
    reason: ctx.tookOver?.reason ?? (ctx.sidecarsBefore.journal ? 'hot journal present' : null),
    sidecarsBefore: ctx.sidecarsBefore,
    integrity: integrityCheck(lib.db),
    fkViolations: foreignKeyCheck(lib.db).length,
    rolledBackImports: [],
    removedPartials: [],
    quarantined: [],
    missingFiles: [],
    interruptedRenderJobs: 0,
    abortedBatches: 0,
    counterMismatches: [],
    ok: false,
  };
  if (rep.integrity.length > 0) {
    // Do not touch anything else – the DB must be restored from a backup first.
    lib.logEvent('recovery_failed_integrity', { integrity: rep.integrity.slice(0, 20) });
    return rep;
  }

  // 1. half-finished imports
  const importing = lib.db
    .prepare(`SELECT a.id AS asset_id, f.rel_path FROM media_asset a JOIN media_file f ON f.asset_id=a.id WHERE a.status='importing'`)
    .all() as { asset_id: string; rel_path: string }[];
  for (const r of importing) {
    const abs = lib.abs(r.rel_path);
    for (const p of [abs, abs + '.partial']) if (fs.existsSync(p)) forceRemove(p); // copies only; source card untouched
    rep.rolledBackImports.push(r.rel_path);
  }
  if (importing.length) {
    tx(lib.db, () => {
      const del = lib.db.prepare('DELETE FROM media_asset WHERE id=?');
      for (const r of importing) del.run(r.asset_id);
    });
  }

  // 2./3. scan originals
  const referenced = new Set(
    (lib.db.prepare('SELECT rel_path FROM media_file').all() as { rel_path: string }[]).map((r) => r.rel_path.toLowerCase()),
  );
  const qDir = `quarantine/${new Date().toISOString().replace(/[:.]/g, '-')}`;
  for (const rel of listFilesRel(lib.root, 'originals')) {
    if (rel.endsWith('.partial')) {
      forceRemove(lib.abs(rel));
      rep.removedPartials.push(rel);
    } else if (!referenced.has(rel.toLowerCase())) {
      const target = lib.abs(`${qDir}/${rel}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(lib.abs(rel), target);
      rep.quarantined.push(rel);
    }
  }

  // 4. referenced but missing
  for (const r of lib.db.prepare("SELECT f.rel_path FROM media_file f JOIN media_asset a ON a.id=f.asset_id WHERE a.status='ready'").all() as { rel_path: string }[]) {
    if (!fs.existsSync(lib.abs(r.rel_path))) rep.missingFiles.push(r.rel_path);
  }

  // 5. jobs / batches
  tx(lib.db, () => {
    rep.interruptedRenderJobs = Number(
      lib.db.prepare("UPDATE render_job SET status='interrupted' WHERE status='running'").run().changes,
    );
    rep.abortedBatches = Number(
      lib.db.prepare("UPDATE import_batch SET status='aborted', finished_utc_ms=? WHERE status='running'").run(Date.now()).changes,
    );
  });

  rep.counterMismatches = checkCounters(lib);
  rep.ok = rep.integrity.length === 0 && rep.fkViolations === 0 && rep.counterMismatches.length === 0 && rep.missingFiles.length === 0;
  lib.logEvent('recovery', {
    reason: rep.reason,
    rolledBackImports: rep.rolledBackImports.length,
    removedPartials: rep.removedPartials.length,
    quarantined: rep.quarantined.length,
    missing: rep.missingFiles.length,
    ok: rep.ok,
  });
  return rep;
}
