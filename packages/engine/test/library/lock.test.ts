import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir } from './helpers.ts';
import { acquireLock, inspectLock, lockPath, readLock, type LockInfo } from '../../src/library/lock.ts';
import { uuidv7 } from '../../src/library/ids.ts';
import os from 'node:os';

const LIB_ID = uuidv7();

function writeFakeLock(root: string, patch: Partial<LockInfo>): void {
  fs.mkdirSync(path.join(root, 'lock'), { recursive: true });
  const now = new Date().toISOString();
  const info: LockInfo = {
    format: 'alpenstudio-lock', version: 1, lockId: uuidv7(), libraryId: LIB_ID, hostname: 'OTHER-PC',
    pid: 4242, platform: 'darwin', appVersion: 'x', acquiredAt: now, heartbeatAt: now, mode: 'rw', ...patch,
  };
  fs.writeFileSync(lockPath(root), JSON.stringify(info));
}

function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
  return Number(r.stdout.toString());
}

test('acquire, second acquire is refused (live owner), release', () => {
  const root = tmpDir('lock1');
  const a = acquireLock(root, LIB_ID, { noHeartbeat: true });
  assert.ok(a.acquired);
  const b = acquireLock(root, LIB_ID, { noHeartbeat: true });
  assert.equal(b.acquired, false);
  if (!b.acquired) assert.equal(b.state.kind, 'held-live');
  if (a.acquired) a.lock.release();
  assert.equal(readLock(root), null);
});

test('same host, dead pid -> stale -> takeover', () => {
  const root = tmpDir('lock2');
  writeFakeLock(root, { hostname: os.hostname(), pid: deadPid() });
  assert.equal(inspectLock(root).kind, 'stale');
  const r = acquireLock(root, LIB_ID, { noHeartbeat: true });
  assert.ok(r.acquired);
  if (r.acquired) {
    assert.match(r.tookOver!.reason, /not running/);
    r.lock.release();
  }
  assert.ok(fs.readdirSync(path.join(root, 'lock')).some((f) => f.startsWith('library.lock.stale-')));
});

test('foreign host with fresh heartbeat -> held-live (read-only)', () => {
  const root = tmpDir('lock3');
  writeFakeLock(root, {});
  const r = acquireLock(root, LIB_ID, { noHeartbeat: true });
  assert.equal(r.acquired, false);
});

test('foreign host with old heartbeat -> stale -> takeover', () => {
  const root = tmpDir('lock4');
  writeFakeLock(root, { heartbeatAt: new Date(Date.now() - 10 * 60_000).toISOString() });
  const r = acquireLock(root, LIB_ID, { noHeartbeat: true, staleAfterMs: 120_000 });
  assert.ok(r.acquired);
  if (r.acquired) r.lock.release();
});

test('truncated/corrupt lock file -> takeover', () => {
  const root = tmpDir('lock5');
  fs.mkdirSync(path.join(root, 'lock'), { recursive: true });
  fs.writeFileSync(lockPath(root), '{"format":"alpenstudio-lo');
  assert.equal(inspectLock(root).kind, 'corrupt');
  const r = acquireLock(root, LIB_ID, { noHeartbeat: true });
  assert.ok(r.acquired);
  if (r.acquired) r.lock.release();
});

test('heartbeat refreshes timestamp and detects takeover', async () => {
  const root = tmpDir('lock6');
  const r = acquireLock(root, LIB_ID, { noHeartbeat: true });
  assert.ok(r.acquired);
  if (!r.acquired) return;
  const before = r.lock.info.heartbeatAt;
  await new Promise((res) => setTimeout(res, 15));
  assert.ok(r.lock.heartbeat());
  assert.notEqual((readLock(root) as LockInfo).heartbeatAt, before);
  // someone else forcibly takes over
  let lostReason = '';
  r.lock.onLost = (why) => (lostReason = why);
  writeFakeLock(root, {});
  assert.equal(r.lock.heartbeat(), false);
  assert.ok(r.lock.isLost);
  assert.match(lostReason, /taken over/);
  r.lock.release(); // must NOT delete the foreign lock
  assert.notEqual(readLock(root), null);
});

test('heartbeat timer runs automatically', async () => {
  const root = tmpDir('lock7');
  const r = acquireLock(root, LIB_ID, { heartbeatMs: 20 });
  assert.ok(r.acquired);
  if (!r.acquired) return;
  const first = r.lock.info.heartbeatAt;
  await new Promise((res) => setTimeout(res, 120));
  assert.notEqual((readLock(root) as LockInfo).heartbeatAt, first);
  r.lock.release();
});

