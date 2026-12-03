import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { cacheBaseDir, libraryCacheDir } from '../../src/library/cache.ts';
import { uuidv7 } from '../../src/library/ids.ts';

test('default cache base is per-machine (LOCALAPPDATA on Windows), keyed by library UUID', () => {
  const saved = process.env.ALPENSTUDIO_CACHE_BASE;
  delete process.env.ALPENSTUDIO_CACHE_BASE;
  try {
    const id = uuidv7();
    if (process.platform === 'win32') {
      assert.equal(cacheBaseDir(), path.join(process.env.LOCALAPPDATA!, 'AlpenStudio', 'cache'));
    } else if (process.platform === 'darwin') {
      assert.equal(cacheBaseDir(), path.join(os.homedir(), 'Library', 'Caches', 'AlpenStudio'));
    }
    assert.equal(path.basename(libraryCacheDir(id)), id);
    assert.throws(() => libraryCacheDir('../evil'));
  } finally {
    if (saved !== undefined) process.env.ALPENSTUDIO_CACHE_BASE = saved;
  }
});
