/**
 * Thin wrapper around Node's built-in `node:sqlite` (DatabaseSync).
 * Recommended defaults for a library on removable media: journal_mode=DELETE, synchronous=FULL.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

export type JournalMode = 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'WAL';
export type SyncMode = 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';

export interface OpenDbOptions {
  readOnly?: boolean;
  journalMode?: JournalMode;
  synchronous?: SyncMode;
  busyTimeoutMs?: number;
  /**
   * PRAGMA locking_mode=EXCLUSIVE: keep the SQLite file lock for the whole session. Avoids per-statement
   * lock syscalls + cache invalidation in rollback-journal mode (point reads ~2.7x faster, see FINDINGS),
   * and additionally blocks any foreign process from touching the DB while we own the library lock.
   */
  exclusive?: boolean;
}

export type Db = DatabaseSync;

export function openDb(file: string, opts: OpenDbOptions = {}): Db {
  const readOnly = opts.readOnly ?? false;
  const db = new DatabaseSync(file, {
    readOnly,
    enableForeignKeyConstraints: true,
    timeout: opts.busyTimeoutMs ?? 5000,
  });
  try {
    if (!readOnly) {
      const jm = opts.journalMode ?? 'DELETE';
      const got = (db.prepare(`PRAGMA journal_mode=${jm}`).get() as { journal_mode: string }).journal_mode;
      if (got.toUpperCase() !== jm) throw new Error(`could not set journal_mode=${jm} (got ${got})`);
      db.exec(`PRAGMA synchronous=${opts.synchronous ?? 'FULL'}`);
      if (opts.exclusive) db.exec('PRAGMA locking_mode=EXCLUSIVE');
    }
    // Make SQLite refuse to silently ignore a corrupt schema.
    db.exec('PRAGMA cell_size_check=ON');
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** Run fn inside BEGIN IMMEDIATE … COMMIT; rolls back on throw. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

export function integrityCheck(db: Db, quick = false): string[] {
  const rows = db.prepare(quick ? 'PRAGMA quick_check' : 'PRAGMA integrity_check').all() as Record<string, string>[];
  const msgs = rows.map((r) => Object.values(r)[0]!);
  return msgs.length === 1 && msgs[0] === 'ok' ? [] : msgs;
}

export function foreignKeyCheck(db: Db): unknown[] {
  return db.prepare('PRAGMA foreign_key_check').all();
}

export function journalMode(db: Db): string {
  return (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
}

/** Files SQLite may leave next to the main DB file. */
export function sidecarFiles(dbFile: string): { journal: boolean; wal: boolean; shm: boolean } {
  return {
    journal: fs.existsSync(dbFile + '-journal'),
    wal: fs.existsSync(dbFile + '-wal'),
    shm: fs.existsSync(dbFile + '-shm'),
  };
}

/**
 * Bring the DB into "single self-contained file" state: checkpoint WAL (if any),
 * switch to DELETE journal mode so no -wal/-shm remain after close.
 */
export function consolidateToSingleFile(db: Db): void {
  const jm = journalMode(db).toUpperCase();
  if (jm === 'WAL') {
    const r = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number; log: number; checkpointed: number };
    if (r.busy !== 0) throw new Error('WAL checkpoint busy – another connection is active');
    db.exec('PRAGMA journal_mode=DELETE');
  } else if (jm !== 'DELETE') {
    db.exec('PRAGMA journal_mode=DELETE');
  }
}

/** fsync a file or directory (best effort for directories on Windows). */
export function fsyncPath(p: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, fs.statSync(p).isDirectory() ? 'r' : 'r+');
    fs.fsyncSync(fd);
  } catch {
    /* directories cannot be fsynced on Windows – NTFS metadata is journaled anyway */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
