/**
 * Child process for the crash simulation. Opens the library rw and writes as fast as possible:
 *  - copy-first imports of small random files (multi-step: intent row -> copy -> commit)
 *  - small "UI edit" transactions that keep an app-level invariant:
 *      meta['widget_count'] == count(widget)  (both changed in the SAME transaction)
 * Prints "READY" once the lock is held, then "T <n>" per committed transaction.
 * The parent kills it hard at a random moment.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { openLibrary } from '../src/library.ts';
import { tx, type JournalMode } from '../src/db.ts';
import { uuidv7 } from '../src/ids.ts';

const [root, journalMode, srcDir] = process.argv.slice(2) as [string, JournalMode, string];
const lib = openLibrary(root, { journalMode, noCache: true, lock: { heartbeatMs: 200 } });
fs.mkdirSync(srcDir, { recursive: true });
process.stdout.write('READY\n');

const batch = lib.beginImportBatch('crash-sim');
const project = uuidv7();
lib.db.prepare('INSERT INTO project(id,name,created_utc_ms,updated_utc_ms) VALUES (?,?,?,?)').run(project, 'crash', Date.now(), Date.now());
const insW = lib.db.prepare(
  'INSERT INTO widget(id,project_id,name,type,schema_version,definition_json,updated_utc_ms) VALUES (?,?,?,?,?,?,?)',
);
const upCount = lib.db.prepare(
  "INSERT INTO meta(key,value) VALUES('widget_count', (SELECT count(*) FROM widget)) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
);

let n = 0;
let widgetsCommitted = 0;
async function loop() {
  for (;;) {
    if (n % 4 === 0) {
      const f = path.join(srcDir, `GX${process.pid}_${n}.MP4`);
      fs.writeFileSync(f, randomBytes(32 * 1024 + Math.floor(Math.random() * 512 * 1024)));
      await lib.importFile(f, { batchId: batch, verify: false });
    } else {
      tx(lib.db, () => {
        for (let k = 0; k < 20; k++) {
          insW.run(uuidv7(), project, `w${n}_${k}`, 'speedo', 1, JSON.stringify({ pad: 'x'.repeat(200 + k * 50) }), Date.now());
        }
        upCount.run();
      });
      widgetsCommitted += 20;
    }
    n++;
    process.stdout.write(`T ${n} ${widgetsCommitted}\n`);
  }
}
void loop();
