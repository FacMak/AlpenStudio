/** Experiment: live foreign lock + hot journal left by a killed writer -> what does a read-only open do? */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createLibrary, openLibrary } from '../src/library.ts';
import { writeFakeForeignLock } from '../test/fake-lock.ts';
process.env.TELEMYRA_CACHE_BASE = 'F:/Telemyra/poc/sample_data/01_library/_localcache';
const dir = `F:/Telemyra/poc/sample_data/01_library/ro-hot/${Date.now()}`;
const root = path.join(dir, 'Telemyra.library');
createLibrary(root);
let hot = 0, okRead = 0, errs: string[] = [];
for (let i = 0; i < 10; i++) {
  const c = spawn(process.execPath, ['F:/Telemyra/poc/01_library/scripts/crash-writer.ts', root, 'DELETE', path.join(dir, 'card')], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((r) => c.stdout.on('data', (d) => String(d).includes('READY') && r()));
  await new Promise((r) => setTimeout(r, 300 + Math.random() * 500));
  c.kill('SIGKILL'); await new Promise((r) => c.once('exit', r));
  const j = fs.existsSync(path.join(root, 'db', 'library.sqlite-journal'));
  const sz = j ? fs.statSync(path.join(root, 'db', 'library.sqlite-journal')).size : 0;
  if (j) hot++;
  writeFakeForeignLock(root, JSON.parse(fs.readFileSync(path.join(root, 'library.json'), 'utf8')).libraryId, Date.now());
  try {
    const lib = openLibrary(root, { readOnly: 'auto', noCache: true });
    const n = (lib.db.prepare('select count(*) n from widget').get() as any).n;
    const snap = lib.snapshotOf; lib.close(); okRead++;
    console.log(`#${i} journal=${j}(${sz}B) read-only open OK widgets=${n}${snap ? " (via local rolled-back snapshot)" : ""}`);
  } catch (e) { errs.push((e as Error).message); console.log(`#${i} journal=${j}(${sz}B) read-only FAILED: ${(e as Error).message}`); }
  fs.rmSync(path.join(root, 'lock', 'library.lock'));
  // the writer's own stale lock was overwritten above; recover rw for next round
  const lib = openLibrary(root, { noCache: true }); lib.close();
}
console.log({ hot, okRead, errs: [...new Set(errs)] });
