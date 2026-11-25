import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

export const POC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLE_DIR = path.resolve(POC_DIR, '..', 'sample_data', '01_library');
export const TMP_ROOT = path.join(SAMPLE_DIR, 'test-tmp');

// Per-machine cache for tests goes to a separate folder outside any library.
process.env.TELEMYRA_CACHE_BASE = path.join(TMP_ROOT, '_localcache');

export function tmpDir(name: string): string {
  const d = path.join(TMP_ROOT, `${name}-${Date.now()}-${randomBytes(3).toString('hex')}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Create n pseudo media files ("source card") with random content. */
export function makeSourceFiles(dir: string, n: number, size = 64 * 1024, prefix = 'GX01'): string[] {
  fs.mkdirSync(dir, { recursive: true });
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const p = path.join(dir, `${prefix}${String(i).padStart(4, '0')}.MP4`);
    fs.writeFileSync(p, randomBytes(size));
    out.push(p);
  }
  return out;
}

export function rmrf(p: string): void {
  // originals are read-only; make writable before delete
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const q = path.join(d, e.name);
      if (e.isDirectory()) walk(q);
      else try { fs.chmodSync(q, 0o666); } catch { /* */ }
    }
  };
  walk(p);
  fs.rmSync(p, { recursive: true, force: true });
}
