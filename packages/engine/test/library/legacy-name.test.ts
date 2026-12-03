// Bibliotheken und Lock-Dateien aus der Zeit vor der Umbenennung Telemyra -> AlpenStudio (03.12.2026)
// muessen weiterhin geoeffnet bzw. erkannt werden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { tmpDir } from './helpers.ts';
import { createLibrary, openLibrary, MANIFEST } from '../../src/library/library.ts';
import { readLock, lockPath } from '../../src/library/lock.ts';

test('library with legacy format "telemyra-library" still opens', () => {
  const root = path.join(tmpDir('legacy'), 'Alt.library');
  createLibrary(root, 'Alt');
  const mf = path.join(root, MANIFEST);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.format = 'telemyra-library';
  fs.writeFileSync(mf, JSON.stringify(m));
  const lib = openLibrary(root);
  lib.close();
});

test('unknown library format is still rejected', () => {
  const root = path.join(tmpDir('legacy-bad'), 'X.library');
  createLibrary(root, 'X');
  const mf = path.join(root, MANIFEST);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.format = 'something-else';
  fs.writeFileSync(mf, JSON.stringify(m));
  assert.throws(() => openLibrary(root), /not an AlpenStudio library/);
});

test('lock file with legacy format "telemyra-lock" is read, not treated as corrupt', () => {
  const root = path.join(tmpDir('legacy-lock'), 'L.library');
  createLibrary(root, 'L');
  fs.mkdirSync(path.dirname(lockPath(root)), { recursive: true });
  fs.writeFileSync(lockPath(root), JSON.stringify({ format: 'telemyra-lock', hostname: os.hostname(), pid: 999999, libraryId: 'x' }));
  const r = readLock(root);
  assert.notEqual(r, 'corrupt');
  assert.equal(r && typeof r === 'object' ? r.format : null, 'telemyra-lock');
});
