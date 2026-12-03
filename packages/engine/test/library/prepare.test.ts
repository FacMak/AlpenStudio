import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, makeSourceFiles } from './helpers.ts';
import { createLibrary, openLibrary, readManifest } from '../../src/library/library.ts';
import { prepareForOtherMachine } from '../../src/library/prepare.ts';
import { sidecarFiles, integrityCheck, openDb } from '../../src/library/db.ts';
import { isInside } from '../../src/library/relpath.ts';

async function seeded(journalMode: 'DELETE' | 'WAL' = 'DELETE', n = 6) {
  const base = tmpDir('prep');
  const root = path.join(base, 'AlpenStudio.library');
  createLibrary(root, 'T', journalMode);
  const lib = openLibrary(root, { journalMode });
  const b = lib.beginImportBatch();
  for (const s of makeSourceFiles(path.join(base, 'card'), n, 256 * 1024)) await lib.importFile(s, { batchId: b });
  lib.finishImportBatch(b);
  return { root, lib };
}

test('prepare: ok report, single-file DB, lock released, caches outside, manifest updated', async () => {
  const { root, lib } = await seeded();
  const cacheDir = lib.cacheDir!;
  const rep = await prepareForOtherMachine(lib);
  assert.ok(rep.ok, JSON.stringify(rep.blockers));
  assert.ok(rep.safeToEject);
  assert.equal(rep.files.total, 6);
  assert.equal(rep.manifest.length, 6);
  assert.deepEqual(rep.db.sidecarsAfterClose, []);
  assert.ok(rep.cache.outsideLibrary);
  assert.ok(!isInside(root, cacheDir));
  assert.ok(fs.existsSync(cacheDir), 'local cache stays on this machine');
  assert.ok(!fs.existsSync(path.join(root, 'lock', 'library.lock')));
  assert.ok(lib.isClosed);
  assert.ok(rep.db.backup && fs.existsSync(path.join(root, ...rep.db.backup.split('/'))));
  const m = readManifest(root);
  assert.equal(m.lastPrepared?.ok, true);
  assert.ok(fs.existsSync(path.join(root, ...m.lastPrepared!.report.split('/'))));
  // report must not contain absolute paths of this machine
  const txt = fs.readFileSync(path.join(root, ...m.lastPrepared!.report.split('/')), 'utf8');
  assert.ok(!txt.includes(path.dirname(root).replace(/\\/g, '\\\\')), 'absolute path in report');
  // backup DB is valid
  const bdb = openDb(path.join(root, ...rep.db.backup!.split('/')), { readOnly: true });
  assert.deepEqual(integrityCheck(bdb), []);
  bdb.close();
});

test('prepare on a WAL library leaves no -wal/-shm and switches to DELETE', async () => {
  const { root, lib } = await seeded('WAL');
  assert.ok(sidecarFiles(lib.dbPath).wal);
  const dbFile = lib.dbPath;
  const rep = await prepareForOtherMachine(lib);
  assert.ok(rep.ok, JSON.stringify(rep.blockers));
  assert.deepEqual(sidecarFiles(dbFile), { journal: false, wal: false, shm: false });
  // DB file alone holds all data
  const copy = path.join(path.dirname(root), 'only-main-file.sqlite');
  fs.copyFileSync(dbFile, copy);
  const db = openDb(copy, { readOnly: true });
  assert.equal((db.prepare('SELECT count(*) n FROM media_file').get() as { n: number }).n, 6);
  db.close();
});

test('prepare detects corrupted original (hash mismatch) and missing file', async () => {
  const { lib } = await seeded();
  const rows = lib.db.prepare('SELECT rel_path FROM media_file ORDER BY rel_path').all() as { rel_path: string }[];
  const a = lib.abs(rows[0]!.rel_path);
  fs.chmodSync(a, 0o666);
  const fd = fs.openSync(a, 'r+');
  fs.writeSync(fd, Buffer.from([0xde, 0xad]), 0, 2, 1000); // bit rot, same size
  fs.closeSync(fd);
  const b = lib.abs(rows[1]!.rel_path);
  fs.chmodSync(b, 0o666);
  fs.rmSync(b);
  const rep = await prepareForOtherMachine(lib);
  assert.equal(rep.ok, false);
  assert.deepEqual(rep.files.hashMismatch, [rows[0]!.rel_path]);
  assert.deepEqual(rep.files.missing, [rows[1]!.rel_path]);
  assert.equal(rep.safeToEject, false);
});

test('prepare flags cache-like folder inside the library', async () => {
  const { root, lib } = await seeded('DELETE', 1);
  fs.mkdirSync(path.join(root, 'projects', 'x', 'proxies'), { recursive: true });
  const rep = await prepareForOtherMachine(lib, { verify: 'size' });
  assert.deepEqual(rep.cache.cacheLikeDirsInLibrary, ['projects/x/proxies']);
  assert.equal(rep.ok, false);
});

test('transfer check: untouched DB verifies ok once; silent byte damage after prepare is detected', async () => {
  const a = await seeded('DELETE', 2);
  await prepareForOtherMachine(a.lib);
  const l1 = openLibrary(a.root);
  assert.equal(l1.transferCheck, 'ok');
  l1.close();
  const l2 = openLibrary(a.root); // already verified -> not re-checked
  assert.equal(l2.transferCheck, 'not-applicable');
  l2.close();

  const b = await seeded('DELETE', 2);
  await prepareForOtherMachine(b.lib);
  const dbf = path.join(b.root, 'db', 'library.sqlite');
  const size = fs.statSync(dbf).size;
  const fd = fs.openSync(dbf, 'r+');
  fs.writeSync(fd, Buffer.from('garbage!garbage!'), 0, 16, size - 2000); // passes integrity_check (see corrupt-sim)
  fs.closeSync(fd);
  const l3 = openLibrary(b.root);
  assert.equal(l3.transferCheck, 'mismatch');
  l3.close();
});
