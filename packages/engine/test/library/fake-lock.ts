import fs from 'node:fs';
import path from 'node:path';
import { lockPath } from '../../src/library/lock.ts';
import { uuidv7 } from '../../src/library/ids.ts';

export function writeFakeForeignLock(root: string, libraryId: string, heartbeatMs: number, hostname = 'MACBOOK-M5'): void {
  fs.mkdirSync(path.join(root, 'lock'), { recursive: true });
  const t = new Date(heartbeatMs).toISOString();
  fs.writeFileSync(lockPath(root), JSON.stringify({
    format: 'alpenstudio-lock', version: 1, lockId: uuidv7(), libraryId, hostname, pid: 777,
    platform: 'darwin', appVersion: 'x', acquiredAt: t, heartbeatAt: t, mode: 'rw',
  }));
}
