/**
 * Library-relative references. Everything stored in the library (DB rows, JSON manifests)
 * uses POSIX-style paths relative to the library root – never drive letters, UNC paths or
 * absolute paths. This makes a library openable from any mount point (E:\, T:\, /Volumes/X).
 */
import path from 'node:path';

export class RelPathError extends Error {}

const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const WIN_BAD_CHARS = /[<>:"|?*\u0000-\u001f]/;

/**
 * Validate a stored library-relative path. Rules (portable across NTFS/exFAT/APFS):
 *  - non-empty, POSIX separators only, no leading '/', no drive letter, no '..' or '.' segments
 *  - no Windows-reserved names or characters, no trailing dot/space in segments
 *  - Unicode NFC normalized (macOS may hand out NFD names)
 */
export function assertValidRelPath(rel: string): void {
  if (typeof rel !== 'string' || rel.length === 0) throw new RelPathError('empty relative path');
  if (rel.includes('\\')) throw new RelPathError(`backslash in relative path: ${rel}`);
  if (rel.startsWith('/')) throw new RelPathError(`absolute path not allowed: ${rel}`);
  if (/^[a-zA-Z]:/.test(rel)) throw new RelPathError(`drive letter not allowed: ${rel}`);
  if (rel !== rel.normalize('NFC')) throw new RelPathError(`path not NFC-normalized: ${rel}`);
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') throw new RelPathError(`invalid segment in: ${rel}`);
    if (WIN_BAD_CHARS.test(seg)) throw new RelPathError(`invalid character in: ${rel}`);
    if (WIN_RESERVED.test(seg)) throw new RelPathError(`reserved name in: ${rel}`);
    if (/[. ]$/.test(seg)) throw new RelPathError(`segment ends with dot/space: ${rel}`);
  }
}

/** Convert an absolute path inside the library root into a stored relative POSIX path. */
export function toLibraryRelative(libraryRoot: string, absPath: string): string {
  const rel = path.relative(path.resolve(libraryRoot), path.resolve(absPath));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new RelPathError(`path is outside the library root: ${absPath}`);
  }
  const posix = rel.split(path.sep).join('/').normalize('NFC');
  assertValidRelPath(posix);
  return posix;
}

/** Resolve a stored relative path against the *current* library root (wherever it is mounted). */
export function resolveLibraryPath(libraryRoot: string, rel: string): string {
  assertValidRelPath(rel);
  const abs = path.resolve(libraryRoot, ...rel.split('/'));
  const back = path.relative(path.resolve(libraryRoot), abs);
  if (back.startsWith('..') || path.isAbsolute(back)) throw new RelPathError(`escapes root: ${rel}`);
  return abs;
}

/** Make an arbitrary original filename safe to be a single path segment on all target filesystems. */
export function sanitizeFileName(name: string): string {
  let s = name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  if (s === '' || s === '.' || s === '..') s = '_';
  if (WIN_RESERVED.test(s)) s = `_${s}`;
  return s.slice(0, 180);
}

/** True if `child` equals or is located inside `parent` (case-insensitive on Windows/macOS). */
export function isInside(parent: string, child: string): boolean {
  const ci = process.platform === 'win32' || process.platform === 'darwin';
  const p = path.resolve(parent);
  const c = path.resolve(child);
  const rel = path.relative(ci ? p.toLowerCase() : p, ci ? c.toLowerCase() : c);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
