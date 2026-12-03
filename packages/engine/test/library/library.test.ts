import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, makeSourceFiles, rmrf } from './helpers.ts';
import { createLibrary, openLibrary, readManifest, sha256File } from '../../src/library/library.ts';
import { libraryCacheDir } from '../../src/library/cache.ts';
import { isInside } from '../../src/library/relpath.ts';
import { writeFakeForeignLock } from './fake-lock.ts';

async function seed(n = 5) {
  const base = tmpDir('lib');
  const root = path.join(base, 'AlpenStudio.library');
  const m = createLibrary(root);
  const src = makeSourceFiles(path.join(base, 'card', 'DCIM', '100GOPRO'), n);
  const srcHashes = await Promise.all(src.map(sha256File));
  const lib = openLibrary(root);
  const batch = lib.beginImportBatch('SDCARD');
  for (const s of src) await lib.importFile(s, { batchId: batch, capturedUtcMs: Date.UTC(2026, 0, 15, 9, 30) });
  lib.finishImportBatch(batch);
  lib.close();
  return { base, root, m, src, srcHashes };
}

test('create + copy-first import: sources untouched, refs relative, originals read-only', async () => {
  const { root, src, srcHashes, m } = await seed(5);
  // sources unchanged
  for (let i = 0; i < src.length; i++) assert.equal(await sha256File(src[i]!), srcHashes[i]);
  const lib = openLibrary(root);
  const rows = lib.db.prepare('SELECT rel_path, sha256 FROM media_file').all() as { rel_path: string; sha256: string }[];
  assert.equal(rows.length, 5);
  for (const r of rows) {
    assert.match(r.rel_path, /^originals\/2026-01-15\/GX01\d{4}\.MP4$/);
    assert.ok(!/[A-Za-z]:/.test(r.rel_path) && !r.rel_path.includes('\\'));
    assert.ok(srcHashes.includes(r.sha256));
    const st = fs.statSync(lib.abs(r.rel_path));
    assert.equal(st.mode & 0o200, 0, 'original should be read-only');
  }
  // no absolute path of this machine anywhere inside the DB file
  const dbBytes = fs.readFileSync(lib.dbPath).toString('latin1');
  assert.ok(!dbBytes.includes(path.dirname(root)), 'absolute path leaked into DB');
  // cache outside library, keyed by id
  assert.equal(lib.cacheDir, libraryCacheDir(m.libraryId));
  assert.ok(!isInside(root, lib.cacheDir!));
  lib.close();
});

test('name collision (same GoPro file name from two cards) gets unique rel path', async () => {
  const { base, root } = await seed(1);
  const other = makeSourceFiles(path.join(base, 'card2'), 1);
  const lib = openLibrary(root);
  const r = await lib.importFile(other[0]!, { capturedUtcMs: Date.UTC(2026, 0, 15, 12) });
  assert.match(r.relPath, /^originals\/2026-01-15\/GX010000__[0-9a-f]{8}\.MP4$/);
  lib.close();
});

test('relink-free open after moving the library to a different root path', async () => {
  const { base, root, m } = await seed(3);
  const moved = path.join(tmpDir('moved'), 'renamed-parent', 'AlpenStudio.library');
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.cpSync(root, moved, { recursive: true });
  rmrf(base); // original location gone entirely
  const lib = openLibrary(moved);
  assert.equal(lib.id, m.libraryId);
  const rows = lib.db.prepare('SELECT rel_path, sha256 FROM media_file').all() as { rel_path: string; sha256: string }[];
  for (const r of rows) assert.equal(await sha256File(lib.abs(r.rel_path)), r.sha256);
  lib.close();
});

test('live foreign lock -> readOnly:auto opens read-only, writes refused', async () => {
  const { root, m } = await seed(1);
  writeFakeForeignLock(root, m.libraryId, Date.now());
  assert.throws(() => openLibrary(root), /locked/);
  const lib = openLibrary(root, { readOnly: 'auto' });
  assert.equal(lib.readOnly, true);
  assert.equal((lib.db.prepare('SELECT count(*) n FROM media_file').get() as { n: number }).n, 1);
  assert.throws(() => lib.beginImportBatch(), /read-only/);
  assert.throws(() => lib.db.exec("INSERT INTO meta VALUES('x','y')"), /readonly/i);
  lib.close();
  assert.ok(fs.existsSync(path.join(root, 'lock', 'library.lock')), 'foreign lock must survive read-only close');
});

test('stale foreign lock (unclean eject on other machine) -> takeover + recovery runs', async () => {
  const { root, m } = await seed(1);
  writeFakeForeignLock(root, m.libraryId, Date.now() - 3600_000);
  const lib = openLibrary(root);
  assert.equal(lib.readOnly, false);
  assert.match(lib.tookOver!.reason, /foreign host/);
  assert.ok(lib.recovery?.ok, JSON.stringify(lib.recovery));
  lib.close();
});

test('newer schema version is refused for rw', async () => {
  const { root } = await seed(0);
  const lib = openLibrary(root);
  lib.db.exec('PRAGMA user_version=99');
  lib.close();
  assert.throws(() => openLibrary(root), /newer/);
  assert.equal(fs.existsSync(path.join(root, 'lock', 'library.lock')), false, 'lock released after failed open');
});

test('manifest is valid JSON with stable UUID', async () => {
  const { root, m } = await seed(0);
  assert.deepEqual(readManifest(root).libraryId, m.libraryId);
});
