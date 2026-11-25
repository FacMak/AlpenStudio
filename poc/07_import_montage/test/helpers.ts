import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tmpDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `tlmy-p7-${tag}-`));
}
export const F5994 = { num: 60000, den: 1001 };
export const F2997 = { num: 30000, den: 1001 };
export const F11988 = { num: 120000, den: 1001 };
