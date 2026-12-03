/**
 * Library lock file: `<library>/lock/library.lock` (JSON).
 *
 * - Acquire atomically via O_CREAT|O_EXCL ('wx').
 * - Heartbeat rewrites the lock (temp file + rename) every `heartbeatMs`.
 * - Stale detection:
 *     same host  -> stale if PID is not alive (process.kill(pid, 0)) or heartbeat is too old
 *     other host -> stale if heartbeat older than `staleAfterMs` (a physically moved disk
 *                   cannot be attached to two machines at once, so a foreign lock is
 *                   almost always the leftover of an unclean eject)
 * - If the lock is held by a *live* owner, callers should open the library read-only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uuidv7 } from './ids.ts';

export interface LockInfo {
  format: 'alpenstudio-lock';
  version: 1;
  lockId: string;
  libraryId: string;
  hostname: string;
  pid: number;
  platform: NodeJS.Platform;
  appVersion: string;
  acquiredAt: string;
  heartbeatAt: string;
  mode: 'rw';
}

export interface LockOptions {
  heartbeatMs?: number;
  staleAfterMs?: number;
  appVersion?: string;
  /** For tests: pretend to be another machine. */
  hostname?: string;
  pid?: number;
  /** Disable heartbeat timer (e.g. short-lived CLI or tests). */
  noHeartbeat?: boolean;
}

export type LockState =
  | { kind: 'free' }
  | { kind: 'held-live'; info: LockInfo; reason: string }
  | { kind: 'stale'; info: LockInfo; reason: string }
  | { kind: 'corrupt'; reason: string };

export type AcquireResult =
  | { acquired: true; lock: LibraryLock; tookOver?: { previous: LockInfo | null; reason: string } }
  | { acquired: false; state: LockState };

export const LOCK_DIR = 'lock';
export const LOCK_FILE = 'library.lock';

export function lockPath(libraryRoot: string): string {
  return path.join(libraryRoot, LOCK_DIR, LOCK_FILE);
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // exists but not ours
  }
}

export function readLock(libraryRoot: string): LockInfo | null | 'corrupt' {
  let raw: string;
  try {
    raw = fs.readFileSync(lockPath(libraryRoot), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const j = JSON.parse(raw) as LockInfo;
    // 'telemyra-lock': Locks von Versionen vor der Umbenennung (03.12.2026)
    if ((j.format !== 'alpenstudio-lock' && (j.format as string) !== 'telemyra-lock') || typeof j.hostname !== 'string') return 'corrupt';
    return j;
  } catch {
    return 'corrupt'; // e.g. truncated by an unclean disconnect while being rewritten
  }
}

export function inspectLock(libraryRoot: string, opts: LockOptions = {}): LockState {
  const info = readLock(libraryRoot);
  if (info === null) return { kind: 'free' };
  if (info === 'corrupt') return { kind: 'corrupt', reason: 'lock file unreadable/truncated' };
  const staleAfter = opts.staleAfterMs ?? 120_000;
  const me = opts.hostname ?? os.hostname();
  const age = Date.now() - Date.parse(info.heartbeatAt);
  if (info.hostname.toLowerCase() === me.toLowerCase()) {
    if (!isPidAlive(info.pid)) return { kind: 'stale', info, reason: `same host, pid ${info.pid} not running` };
    if (age > staleAfter) return { kind: 'stale', info, reason: `same host, pid alive but heartbeat ${age} ms old (pid reuse?)` };
    return { kind: 'held-live', info, reason: `held by pid ${info.pid} on this host` };
  }
  if (!(age <= staleAfter)) return { kind: 'stale', info, reason: `foreign host ${info.hostname}, heartbeat ${age} ms old` };
  return { kind: 'held-live', info, reason: `held by ${info.hostname} (heartbeat ${age} ms ago)` };
}

function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export class LibraryLock {
  readonly root: string;
  info: LockInfo;
  private timer: NodeJS.Timeout | null = null;
  private lost = false;
  onLost: ((reason: string) => void) | null = null;

  constructor(root: string, info: LockInfo) {
    this.root = root;
    this.info = info;
  }

  get isLost(): boolean {
    return this.lost;
  }

  startHeartbeat(ms: number): void {
    this.timer = setInterval(() => this.heartbeat(), ms);
    this.timer.unref();
  }

  /** Refresh heartbeat; detects if someone else took the lock over. */
  heartbeat(): boolean {
    if (this.lost) return false;
    const cur = readLock(this.root);
    if (cur === null || cur === 'corrupt' || cur.lockId !== this.info.lockId) {
      this.markLost(cur === null ? 'lock file vanished' : 'lock taken over by another session');
      return false;
    }
    this.info = { ...this.info, heartbeatAt: new Date().toISOString() };
    try {
      writeJsonAtomic(lockPath(this.root), this.info);
    } catch (e) {
      this.markLost(`heartbeat write failed: ${(e as Error).message}`); // e.g. drive removed
      return false;
    }
    return true;
  }

  private markLost(reason: string): void {
    this.lost = true;
    this.stop();
    this.onLost?.(reason);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Release only if we still own it. */
  release(): void {
    this.stop();
    const cur = readLock(this.root);
    if (cur && cur !== 'corrupt' && cur.lockId === this.info.lockId) {
      fs.rmSync(lockPath(this.root), { force: true });
    }
  }
}

export function acquireLock(libraryRoot: string, libraryId: string, opts: LockOptions = {}): AcquireResult {
  const dir = path.join(libraryRoot, LOCK_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  const info: LockInfo = {
    format: 'alpenstudio-lock',
    version: 1,
    lockId: uuidv7(),
    libraryId,
    hostname: opts.hostname ?? os.hostname(),
    pid: opts.pid ?? process.pid,
    platform: process.platform,
    appVersion: opts.appVersion ?? '0.0.0-poc',
    acquiredAt: now,
    heartbeatAt: now,
    mode: 'rw',
  };

  let tookOver: { previous: LockInfo | null; reason: string } | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lockPath(libraryRoot), 'wx');
      try {
        fs.writeSync(fd, JSON.stringify(info, null, 2));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const lock = new LibraryLock(libraryRoot, info);
      if (!opts.noHeartbeat) lock.startHeartbeat(opts.heartbeatMs ?? 15_000);
      return tookOver ? { acquired: true, lock, tookOver } : { acquired: true, lock };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const state = inspectLock(libraryRoot, opts);
    if (state.kind === 'held-live') return { acquired: false, state };
    if (state.kind === 'free') continue; // released meanwhile – retry
    // stale or corrupt: move it aside (rename is atomic; only one contender wins), then retry create.
    const aside = path.join(dir, `library.lock.stale-${Date.now()}-${process.pid}`);
    // Narrow the TOCTOU window: only move the lock aside if it is still the one we judged stale.
    const again = readLock(libraryRoot);
    if (state.kind === 'stale' && (again === null || again === 'corrupt' || again.lockId !== state.info.lockId)) continue;
    try {
      fs.renameSync(lockPath(libraryRoot), aside);
      tookOver = { previous: state.kind === 'stale' ? state.info : null, reason: state.reason };
      // keep at most a few stale locks for diagnostics
      const stale = fs.readdirSync(dir).filter((f) => f.startsWith('library.lock.stale-')).sort();
      for (const f of stale.slice(0, Math.max(0, stale.length - 5))) fs.rmSync(path.join(dir, f), { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return { acquired: false, state: inspectLock(libraryRoot, opts) };
}
