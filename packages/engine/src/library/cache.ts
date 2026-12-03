/**
 * Per-machine cache location (proxies, thumbnails, waveforms, decoded telemetry, map tiles cache).
 * Lives OUTSIDE the portable library, keyed by library UUID, so it never travels with the disk
 * and never pollutes "Für anderen Rechner vorbereiten".
 *
 *   Windows: %LOCALAPPDATA%\AlpenStudio\cache\<libraryId>\
 *   macOS:   ~/Library/Caches/AlpenStudio/<libraryId>/
 *   Linux:   $XDG_CACHE_HOME/alpenstudio/<libraryId>/  (default ~/.cache)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isUuid } from './ids.ts';
import { isInside } from './relpath.ts';

export function cacheBaseDir(): string {
  if (process.env.ALPENSTUDIO_CACHE_BASE) return process.env.ALPENSTUDIO_CACHE_BASE; // tests / power users
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'AlpenStudio', 'cache');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'AlpenStudio');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'alpenstudio');
}

export function libraryCacheDir(libraryId: string): string {
  if (!isUuid(libraryId)) throw new Error(`invalid library id: ${libraryId}`);
  return path.join(cacheBaseDir(), libraryId);
}

/** Create the cache dir and a small local (non-portable) marker remembering where the library was last seen. */
export function ensureLibraryCache(libraryId: string, libraryRoot: string): string {
  const dir = libraryCacheDir(libraryId);
  if (isInside(libraryRoot, dir)) throw new Error(`cache dir ${dir} must not be inside library ${libraryRoot}`);
  for (const sub of ['proxies', 'thumbs', 'waveforms', 'telemetry', 'tiles', 'tmp']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  // Absolute paths are OK here: this file is machine-local and only a hint.
  fs.writeFileSync(
    path.join(dir, 'cache.json'),
    JSON.stringify({ libraryId, lastSeenRoot: libraryRoot, lastOpenedAt: new Date().toISOString() }, null, 2),
  );
  return dir;
}

/** Folder names that must never appear inside a portable library. */
export const FORBIDDEN_IN_LIBRARY = ['cache', 'caches', 'proxies', 'proxy', 'thumbs', 'tmp', 'render-tmp'];

export function findCacheLikeDirsInLibrary(libraryRoot: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      // originals/ may legitimately contain any folder names coming from cards; skip it.
      if (depth === 0 && e.name === 'originals') continue;
      if (FORBIDDEN_IN_LIBRARY.includes(e.name.toLowerCase())) hits.push(p);
      walk(p, depth + 1);
    }
  };
  walk(libraryRoot, 0);
  return hits;
}
