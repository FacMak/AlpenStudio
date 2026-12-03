import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { toLibraryRelative, resolveLibraryPath, assertValidRelPath, sanitizeFileName, isInside, RelPathError } from '../../src/library/relpath.ts';

test('relative conversion uses POSIX separators and no drive letter', () => {
  const root = path.resolve('X:/libs/AlpenStudio.library');
  const rel = toLibraryRelative(root, path.join(root, 'originals', '2026-01-15', 'GX010001.MP4'));
  assert.equal(rel, 'originals/2026-01-15/GX010001.MP4');
  assert.equal(resolveLibraryPath(path.resolve('T:/AlpenStudio.library'), rel), path.resolve('T:/AlpenStudio.library/originals/2026-01-15/GX010001.MP4'));
});

test('rejects unsafe / non-portable relative paths', () => {
  for (const bad of ['', '/abs', 'C:/x', 'a\\b', '../x', 'a/../b', 'a/./b', 'a//b', 'con.txt', 'a/b.', 'x:y', 'ae\u0301']) {
    assert.throws(() => assertValidRelPath(bad), RelPathError, JSON.stringify(bad));
  }
  assert.doesNotThrow(() => assertValidRelPath('projects/0190a/map snapshot/tiles.pmtiles'));
});

test('outside root is rejected', () => {
  assert.throws(() => toLibraryRelative('F:/lib', 'F:/other/file.mp4'), RelPathError);
});

test('sanitizeFileName', () => {
  assert.equal(sanitizeFileName('a:b?.mp4'), 'a_b_.mp4');
  assert.equal(sanitizeFileName('CON'), '_CON');
  assert.equal(sanitizeFileName('x. '), 'x');
});

test('isInside is case-insensitive on win32', () => {
  assert.ok(isInside('F:/Lib', 'F:/Lib/cache'));
  assert.ok(!isInside('F:/Lib', 'F:/Library2'));
  if (process.platform === 'win32') assert.ok(isInside('f:/lib', 'F:/LIB/x'));
});
