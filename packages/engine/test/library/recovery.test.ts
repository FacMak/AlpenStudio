import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tmpDir, makeSourceFiles } from './helpers.ts';
import { createLibrary, openLibrary } from '../../src/library/library.ts';
import { lockPath } from '../../src/library/lock.ts';
import { uuidv7 } from '../../src/library/ids.ts';
import { checkDbFile } from '../../src/library/recovery.ts';

function setup() {
  const base = tmpDir('rec');
  const root = path.join(base, 'AlpenStudio.library');
  createLibrary(root);
  const src = makeSourceFiles(path.join(base, 'card'), 4);
  return { base, root, src };
}

/** Simulate "process died while holding the lock": leave a lock with a dead pid on this host. */
function leaveDeadLock(root: string, libraryId: string) {
  fs.writeFileSync(lockPath(root), JSON.stringify({
    format: 'alpenstudio-lock', version: 1, lockId: uuidv7(), libraryId, hostname: os.hostname(), pid: 999_999,
    platform: process.platform, appVersion: 'x', acquiredAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), mode: 'rw',
  }));
}

test('crash between copy and DB commit -> import rolled back, no orphan, counters ok', async () => {
  const { root, src } = setup();
  const lib = openLibrary(root);
  const batch = lib.beginImportBatch();
  await lib.importFile(src[0]!, { batchId: batch });
  await assert.rejects(lib.importFile(src[1]!, { batchId: batch, beforeCommit: () => { throw new Error('simulated crash'); } }));
  // simulate hard death: no clean close; drop DB handle & leave lock
  lib.db.close();
  lib.lock!.stop();
  leaveDeadLock(root, lib.id);

  const lib2 = openLibrary(root);
  const rep = lib2.recovery!;
  assert.ok(rep, 'recovery should run after takeover');
  assert.equal(rep.rolledBackImports.length, 1);
  assert.equal(rep.abortedBatches, 1);
  assert.deepEqual(rep.counterMismatches, []);
  assert.deepEqual(rep.missingFiles, []);
  assert.ok(rep.ok);
  const files = fs.readdirSync(path.dirname(lib2.abs((lib2.db.prepare('SELECT rel_path FROM media_file').get() as { rel_path: string }).rel_path)));
  assert.equal(files.length, 1, `only the committed original should remain: ${files}`);
  lib2.close();
});

test('leftover *.partial and unreferenced file -> removed / quarantined (never deleted)', async () => {
  const { root, src } = setup();
  const lib = openLibrary(root);
  await lib.importFile(src[0]!, { capturedUtcMs: Date.UTC(2026, 1, 1) });
  const id = lib.id;
  lib.close();
  fs.mkdirSync(path.join(root, 'originals', '2026-02-01'), { recursive: true });
  fs.writeFileSync(path.join(root, 'originals', '2026-02-01', 'GX019999.MP4.partial'), 'half');
  fs.writeFileSync(path.join(root, 'originals', '2026-02-01', 'STRAY.MP4'), 'stray');
  leaveDeadLock(root, id);

  const lib2 = openLibrary(root);
  const rep = lib2.recovery!;
  assert.deepEqual(rep.removedPartials, ['originals/2026-02-01/GX019999.MP4.partial']);
  assert.deepEqual(rep.quarantined, ['originals/2026-02-01/STRAY.MP4']);
  const q = fs.readdirSync(path.join(root, 'quarantine'));
  assert.equal(q.length, 1);
  assert.ok(fs.existsSync(path.join(root, 'quarantine', q[0]!, 'originals', '2026-02-01', 'STRAY.MP4')));
  const ev = lib2.db.prepare("SELECT count(*) n FROM library_event WHERE kind='recovery'").get() as { n: number };
  assert.equal(ev.n, 1);
  lib2.close();
});

test('missing referenced original is reported (offline), not silently dropped', async () => {
  const { root, src } = setup();
  const lib = openLibrary(root);
  const r = await lib.importFile(src[0]!);
  const id = lib.id;
  lib.close();
  const p = path.join(root, ...r.relPath.split('/'));
  fs.chmodSync(p, 0o666);
  fs.rmSync(p);
  leaveDeadLock(root, id);
  const lib2 = openLibrary(root);
  assert.deepEqual(lib2.recovery!.missingFiles, [r.relPath]);
  assert.equal(lib2.recovery!.ok, false);
  lib2.close();
});

test('running render job is marked interrupted', async () => {
  const { root } = setup();
  const lib = openLibrary(root);
  const pid = uuidv7();
  lib.db.prepare("INSERT INTO project(id,name,created_utc_ms,updated_utc_ms) VALUES (?,?,?,?)").run(pid, 'p', 0, 0);
  lib.db.prepare("INSERT INTO render_job(id,project_id,preset_json,status,created_utc_ms) VALUES (?,?,?,?,?)").run(uuidv7(), pid, '{}', 'running', 0);
  const id = lib.id;
  lib.db.close();
  lib.lock!.stop();
  leaveDeadLock(root, id);
  const lib2 = openLibrary(root);
  assert.equal(lib2.recovery!.interruptedRenderJobs, 1);
  lib2.close();
});

test('empty / truncated DB is refused (never re-initialised) and checkDbFile flags partial pages', async () => {
  const { root } = setup();
  const dbf = path.join(root, 'db', 'library.sqlite');
  const size = fs.statSync(dbf).size;
  fs.copyFileSync(dbf, dbf + '.bak');
  fs.truncateSync(dbf, size - 100);
  assert.ok(checkDbFile(dbf).some((m) => /multiple of page size/.test(m)));
  fs.truncateSync(dbf, 0);
  assert.deepEqual(checkDbFile(dbf), ['database file is empty (0 bytes) – truncated?']);
  assert.throws(() => openLibrary(root), /empty or not initialised/);
  assert.equal(fs.statSync(dbf).size, 0, 'must not have created a fresh schema');
  assert.ok(!fs.existsSync(lockPath(root)), 'lock released after refused open');
});
