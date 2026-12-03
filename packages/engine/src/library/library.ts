/**
 * Portable AlpenStudio library.
 *
 *   <anywhere>/AlpenStudio.library/
 *     library.json            manifest: stable libraryId (UUIDv7), format + schema version
 *     db/library.sqlite       single-file SQLite DB (journal_mode=DELETE)
 *     db/backups/             rolling DB snapshots (made by "prepare" / on demand)
 *     originals/YYYY-MM-DD/   copy-first imported media, read-only after import (never modified)
 *     projects/<projectId>/   portable project assets (map snapshots, widget scripts, LUTs, ...)
 *     assets/                 library-wide fonts / SVG / templates
 *     quarantine/             unreferenced files found by recovery (never auto-deleted)
 *     reports/                prepare-for-transfer reports
 *     lock/library.lock       session lock (hostname, pid, heartbeat)
 *
 * All references inside are library-relative POSIX paths. Per-machine caches live outside (cache.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { uuidv7, isUuid } from './ids.ts';
import { openDb, tx, sidecarFiles, fsyncPath, type Db, type JournalMode, type SyncMode } from './db.ts';
import { migrate, getSchemaVersion, SCHEMA_VERSION } from './schema.ts';
import { acquireLock, inspectLock, type LibraryLock, type LockOptions, type LockState, type LockInfo } from './lock.ts';
import { ensureLibraryCache } from './cache.ts';
import { resolveLibraryPath, sanitizeFileName, toLibraryRelative } from './relpath.ts';
import { runRecovery, type RecoveryReport } from './recovery.ts';

export const LIBRARY_DIR_SUFFIX = '.library';
export const MANIFEST = 'library.json';
export const DB_REL = 'db/library.sqlite';
export const LIBRARY_DIRS = ['db', 'db/backups', 'originals', 'projects', 'assets', 'quarantine', 'reports', 'lock', 'derived'];

export interface LibraryManifest {
  format: 'alpenstudio-library';
  formatVersion: 1;
  libraryId: string;
  name: string;
  createdAt: string;
  createdOn: { hostname: string; platform: string };
  db: string; // library-relative
  journalMode: JournalMode;
  lastPrepared?: {
    at: string; hostname: string; report: string; ok: boolean;
    dbSha256?: string; dbSize?: number;
    verifiedAt?: string; verifiedOn?: string; verifyResult?: 'ok' | 'mismatch' | 'not-applicable';
  };
}

export interface OpenLibraryOptions {
  /** true = force read-only; 'auto' = read-only if a live session holds the lock; false = require rw. */
  readOnly?: boolean | 'auto';
  journalMode?: JournalMode;
  synchronous?: SyncMode;
  lock?: LockOptions;
  /** SQLite locking_mode=EXCLUSIVE for rw sessions (default true). */
  exclusive?: boolean;
  /** Skip creating the per-machine cache dir (tests). */
  noCache?: boolean;
  /** Recovery depth: 'fast' (default) only on unclean previous session, 'always' runs it every open. */
  recovery?: 'fast' | 'always' | 'never';
}

export function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function readManifest(root: string): LibraryManifest {
  const m = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), 'utf8')) as LibraryManifest;
  // 'telemyra-library': Bibliotheken vor der Umbenennung in AlpenStudio (03.12.2026) bleiben lesbar
  if (m.format !== 'alpenstudio-library' && (m.format as string) !== 'telemyra-library') throw new Error(`${root} is not an AlpenStudio library`);
  if (m.formatVersion !== 1) throw new Error(`unsupported library format version ${m.formatVersion}`);
  if (!isUuid(m.libraryId)) throw new Error('library.json: invalid libraryId');
  return m;
}

export function isLibraryRoot(dir: string): boolean {
  return fs.existsSync(path.join(dir, MANIFEST));
}

export function createLibrary(root: string, name = 'AlpenStudio', journalMode: JournalMode = 'DELETE'): LibraryManifest {
  if (fs.existsSync(root) && fs.readdirSync(root).length > 0) throw new Error(`target not empty: ${root}`);
  for (const d of LIBRARY_DIRS) fs.mkdirSync(path.join(root, ...d.split('/')), { recursive: true });
  const manifest: LibraryManifest = {
    format: 'alpenstudio-library',
    formatVersion: 1,
    libraryId: uuidv7(),
    name,
    createdAt: new Date().toISOString(),
    createdOn: { hostname: os.hostname(), platform: process.platform },
    db: DB_REL,
    journalMode,
  };
  const db = openDb(path.join(root, ...DB_REL.split('/')), { journalMode });
  try {
    migrate(db);
    db.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run('library_id', manifest.libraryId);
    db.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run('created_at', manifest.createdAt);
  } finally {
    db.close();
  }
  writeJsonAtomic(path.join(root, MANIFEST), manifest);
  return manifest;
}

export interface ImportOptions {
  kind?: 'video' | 'audio' | 'image' | 'telemetry' | 'graphic' | 'font' | 'template' | 'map';
  batchId?: string;
  capturedUtcMs?: number;
  deviceId?: string;
  verify?: boolean;
  /** test hook: called after the copy is on disk but before the DB commit */
  beforeCommit?: () => void | Promise<void>;
}

export interface ImportedFile {
  assetId: string;
  fileId: string;
  relPath: string;
  sha256: string;
  size: number;
}

export class Library {
  readonly root: string;
  readonly manifest: LibraryManifest;
  readonly db: Db;
  readonly readOnly: boolean;
  readonly lock: LibraryLock | null;
  readonly lockState: LockState | null;
  readonly tookOver: { previous: LockInfo | null; reason: string } | null;
  readonly recovery: RecoveryReport | null;
  readonly cacheDir: string | null;
  /** Set when a read-only open had to fall back to a local rolled-back snapshot of the DB. */
  readonly snapshotOf: string | null = null;
  /** Result of comparing the DB with the hash written by "prepare for other machine". */
  readonly transferCheck: TransferCheck = 'not-applicable';
  private closed = false;

  constructor(init: {
    root: string; manifest: LibraryManifest; db: Db; readOnly: boolean; lock: LibraryLock | null;
    lockState: LockState | null; tookOver: { previous: LockInfo | null; reason: string } | null;
    recovery: RecoveryReport | null; cacheDir: string | null;
  }) {
    this.root = init.root;
    this.manifest = init.manifest;
    this.db = init.db;
    this.readOnly = init.readOnly;
    this.lock = init.lock;
    this.lockState = init.lockState;
    this.tookOver = init.tookOver;
    this.recovery = init.recovery;
    this.cacheDir = init.cacheDir;
  }

  get id(): string {
    return this.manifest.libraryId;
  }

  get dbPath(): string {
    return resolveLibraryPath(this.root, this.manifest.db);
  }

  abs(rel: string): string {
    return resolveLibraryPath(this.root, rel);
  }

  rel(abs: string): string {
    return toLibraryRelative(this.root, abs);
  }

  assertWritable(): void {
    if (this.closed) throw new Error('library closed');
    if (this.readOnly) throw new Error('library opened read-only');
    if (this.lock?.isLost) throw new Error('library lock lost – reopen required');
  }

  logEvent(kind: string, details: unknown = {}): void {
    if (this.readOnly) return;
    this.db
      .prepare('INSERT INTO library_event(id,at_utc_ms,host,kind,details_json) VALUES (?,?,?,?,?)')
      .run(uuidv7(), Date.now(), os.hostname(), kind, JSON.stringify(details));
  }

  beginImportBatch(sourceLabel?: string): string {
    this.assertWritable();
    const id = uuidv7();
    this.db
      .prepare("INSERT INTO import_batch(id,started_utc_ms,host,source_label,status) VALUES (?,?,?,?, 'running')")
      .run(id, Date.now(), os.hostname(), sourceLabel ?? null);
    return id;
  }

  finishImportBatch(id: string): void {
    this.assertWritable();
    this.db.prepare("UPDATE import_batch SET status='done', finished_utc_ms=? WHERE id=?").run(Date.now(), id);
  }

  /**
   * Copy-first import with intent row:
   *  1. tx: insert media_asset(status=importing) + media_file(rel_path, no hash yet)
   *  2. stream-copy source -> <dest>.partial while hashing (source is only ever READ)
   *  3. fsync, optional verify re-hash of the destination, rename .partial -> final, set read-only
   *  4. tx: set sha256/size, asset status=ready, bump batch counters
   * A crash anywhere leaves a state that recovery.ts can deterministically roll back.
   */
  async importFile(srcAbs: string, opts: ImportOptions = {}): Promise<ImportedFile> {
    this.assertWritable();
    const st = fs.statSync(srcAbs);
    const now = Date.now();
    const captured = Math.round(opts.capturedUtcMs ?? st.mtimeMs);
    const day = new Date(captured).toISOString().slice(0, 10);
    const assetId = uuidv7();
    const fileId = uuidv7();
    const base = sanitizeFileName(path.basename(srcAbs));
    let relPath = `originals/${day}/${base}`;
    if (this.db.prepare('SELECT 1 FROM media_file WHERE rel_path=?').get(relPath) || fs.existsSync(this.abs(relPath))) {
      const ext = path.extname(base);
      relPath = `originals/${day}/${base.slice(0, base.length - ext.length)}__${fileId.slice(-8)}${ext}`;
    }
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO media_asset(id,kind,device_id,import_batch_id,status,captured_utc_ms,time_source,created_utc_ms,updated_utc_ms)
           VALUES (?,?,?,?, 'importing', ?, ?, ?, ?)`,
        )
        .run(assetId, opts.kind ?? 'video', opts.deviceId ?? null, opts.batchId ?? null, captured,
          opts.capturedUtcMs ? 'camera_clock' : 'file_mtime', now, now);
      this.db
        .prepare(`INSERT INTO media_file(id,asset_id,role,rel_path,source_name,mtime_ms) VALUES (?,?, 'original', ?, ?, ?)`)
        .run(fileId, assetId, relPath, path.basename(srcAbs), Math.round(st.mtimeMs));
    });

    const dest = this.abs(relPath);
    const partial = dest + '.partial';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const h = createHash('sha256');
    let size = 0;
    await pipeline(
      fs.createReadStream(srcAbs, { highWaterMark: 4 << 20 }),
      new Transform({
        transform(chunk: Buffer, _enc, cb) {
          h.update(chunk);
          size += chunk.length;
          cb(null, chunk);
        },
      }),
      fs.createWriteStream(partial, { flags: 'wx' }),
    );
    fsyncPath(partial);
    const sha256 = h.digest('hex');
    if (opts.verify ?? true) {
      const back = await sha256File(partial);
      if (back !== sha256) throw new Error(`verify failed for ${relPath}`);
    }
    fs.renameSync(partial, dest);
    fs.chmodSync(dest, 0o444); // read-only attribute: originals are immutable
    fsyncPath(path.dirname(dest));
    await opts.beforeCommit?.();

    tx(this.db, () => {
      this.db.prepare('UPDATE media_file SET sha256=?, size_bytes=?, verified_utc_ms=? WHERE id=?').run(sha256, size, Date.now(), fileId);
      this.db.prepare("UPDATE media_asset SET status='ready', updated_utc_ms=? WHERE id=?").run(Date.now(), assetId);
      if (opts.batchId) {
        this.db
          .prepare('UPDATE import_batch SET file_count=file_count+1, byte_count=byte_count+? WHERE id=?')
          .run(size, opts.batchId);
      }
    });
    return { assetId, fileId, relPath, sha256, size };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.readOnly) this.logEvent('close', {});
    } catch { /* drive may be gone */ }
    try {
      this.db.close();
    } finally {
      this.lock?.release();
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file, { highWaterMark: 4 << 20 }), async function* (src) {
    for await (const c of src) h.update(c as Buffer);
  });
  return h.digest('hex');
}

/**
 * Open a library from wherever it is currently mounted. No absolute path from a previous
 * machine/drive letter is ever consulted -> relink-free.
 */
export function openLibrary(root: string, opts: OpenLibraryOptions = {}): Library {
  root = path.resolve(root);
  const manifest = readManifest(root);
  const dbFile = resolveLibraryPath(root, manifest.db);
  if (!fs.existsSync(dbFile)) throw new Error(`database missing: ${manifest.db}`);

  let readOnly = opts.readOnly === true;
  let lock: LibraryLock | null = null;
  let lockState: LockState | null = null;
  let tookOver: { previous: LockInfo | null; reason: string } | null = null;

  if (!readOnly) {
    const r = acquireLock(root, manifest.libraryId, opts.lock);
    if (r.acquired) {
      lock = r.lock;
      tookOver = r.tookOver ?? null;
    } else {
      lockState = r.state;
      if (opts.readOnly === 'auto') readOnly = true;
      else throw new Error(`library is locked: ${r.state.kind === 'held-live' ? r.state.reason : r.state.kind}`);
    }
  } else {
    lockState = inspectLock(root, opts.lock);
  }

  // Must be captured BEFORE SQLite opens the file: the first rw access rolls a hot journal back.
  const sidecarsBefore = sidecarFiles(dbFile);

  // Transfer check: if the library was cleanly prepared and nobody opened it rw since, the DB must
  // be byte-identical to what "prepare" hashed (catches corruption during transport / bad copy).
  let transferCheck: TransferCheck = 'not-applicable';
  const lp = manifest.lastPrepared;
  if (!readOnly && lp?.dbSha256 && !lp.verifiedAt && !sidecarsBefore.journal && !sidecarsBefore.wal) {
    transferCheck = sha256FileSync(dbFile) === lp.dbSha256 ? 'ok' : 'mismatch';
    const m = { ...manifest, lastPrepared: { ...lp, verifiedAt: new Date().toISOString(), verifiedOn: os.hostname(), verifyResult: transferCheck } };
    writeJsonAtomic(path.join(root, MANIFEST), m);
  }
  let db: Db;
  let snapshotOf: string | null = null;
  try {
    db = openDb(dbFile, {
      readOnly,
      journalMode: opts.journalMode ?? manifest.journalMode ?? 'DELETE',
      synchronous: opts.synchronous ?? 'FULL',
      exclusive: !readOnly && (opts.exclusive ?? true),
    });
    if (readOnly) {
      try {
        const v = getSchemaVersion(db); // forces a read -> surfaces hot-journal problems early
        if (v > SCHEMA_VERSION) throw new Error(`library schema v${v} newer than app`);
      } catch (e) {
        // Read-only connections cannot roll back a hot journal ("attempt to write a readonly
        // database"). Fallback: roll it back in a private local snapshot and show that read-only.
        if (!(sidecarsBefore.journal || sidecarsBefore.wal)) throw e;
        db.close();
        db = openReadOnlySnapshot(dbFile, manifest.libraryId);
        snapshotOf = manifest.db;
      }
    } else {
      // An existing library DB always has user_version >= 1. Version 0 means an empty/truncated or
      // foreign file – never silently "migrate" it into a fresh empty library.
      if (getSchemaVersion(db) === 0) throw new Error('library database is empty or not initialised – restore from db/backups');
      migrate(db);
      const idRow = db.prepare("SELECT value FROM meta WHERE key='library_id'").get() as { value: string } | undefined;
      if (idRow?.value !== manifest.libraryId) throw new Error('library_id in database does not match library.json');
    }
  } catch (e) {
    lock?.release();
    throw e;
  }

  let recovery: RecoveryReport | null = null;
  const lib = new Library({ root, manifest, db, readOnly, lock, lockState, tookOver, recovery: null, cacheDir: null });
  if (!readOnly) {
    const unclean = tookOver !== null || sidecarsBefore.journal || sidecarsBefore.wal;
    const mode = opts.recovery ?? 'fast';
    if (mode === 'always' || (mode === 'fast' && unclean)) {
      recovery = runRecovery(lib, { sidecarsBefore, tookOver });
    }
    lib.logEvent('open', { tookOver: tookOver?.reason ?? null, recovered: recovery !== null });
  }
  const cacheDir = opts.noCache ? null : ensureLibraryCache(manifest.libraryId, root);
  // attach late-computed fields
  (lib as { recovery: RecoveryReport | null }).recovery = recovery;
  (lib as { cacheDir: string | null }).cacheDir = cacheDir;
  (lib as { snapshotOf: string | null }).snapshotOf = snapshotOf;
  (lib as { transferCheck: TransferCheck }).transferCheck = transferCheck;
  if (transferCheck === 'mismatch') lib.logEvent('transfer_check_mismatch', { preparedAt: lp?.at, preparedOn: lp?.hostname });
  return lib;
}

export type TransferCheck = 'ok' | 'mismatch' | 'not-applicable';

export function sha256FileSync(file: string): string {
  const h = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(4 << 20);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/** Copy DB + sidecars to a local temp dir, let SQLite recover there, return a read-only handle. */
function openReadOnlySnapshot(dbFile: string, libraryId: string): Db {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `alpenstudio-ro-${libraryId.slice(-8)}-`));
  const snap = path.join(dir, 'library.sqlite');
  fs.copyFileSync(dbFile, snap);
  for (const s of ['-journal', '-wal']) if (fs.existsSync(dbFile + s)) fs.copyFileSync(dbFile + s, snap + s);
  const rw = openDb(snap, { journalMode: 'DELETE' }); // first rw access rolls back / checkpoints
  rw.close();
  return openDb(snap, { readOnly: true });
}
