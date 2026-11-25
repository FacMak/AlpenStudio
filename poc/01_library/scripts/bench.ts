/**
 * SQLite driver + journal-mode benchmark.
 *   node scripts/bench.ts [targetDir] [reps=3]
 * targetDir defaults to poc/sample_data/01_library/bench (run it again with a path on the real
 * external SSD/USB drive once available, e.g. `node scripts/bench.ts E:\telemyra-bench`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { uuidv7 } from '../src/ids.ts';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(HERE, '..', '..', 'sample_data', '01_library');
const target = path.resolve(process.argv[2] ?? path.join(SAMPLE, 'bench'));
const reps = Number(process.argv[3] ?? 3);
fs.mkdirSync(target, { recursive: true });

interface Stmt { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] }
interface Conn { exec(sql: string): unknown; prepare(sql: string): Stmt; close(): unknown }

type Driver = 'node:sqlite' | 'better-sqlite3';
function open(driver: Driver, file: string): Conn {
  if (driver === 'node:sqlite') return new DatabaseSync(file) as unknown as Conn;
  const B = require('better-sqlite3');
  return new B(file) as Conn;
}
function version(driver: Driver): string {
  const c = open(driver, ':memory:');
  const v = (c.prepare('select sqlite_version() v').get() as { v: string }).v;
  c.close();
  return v;
}

const SCHEMA = `CREATE TABLE media_asset(id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
  captured_utc_ms INTEGER, duration_ms INTEGER, probe_json TEXT NOT NULL) STRICT;
  CREATE INDEX t ON media_asset(captured_utc_ms);`;

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)]!;
}

function runOne(driver: Driver, jm: string, sync: string) {
  const file = path.join(target, `bench-${driver.replace(/\W/g, '')}-${jm}-${sync}-${process.pid}.sqlite`);
  for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + s, { force: true });
  const db = open(driver, file);
  const [jmode, locking] = jm.split('+');
  db.exec(`PRAGMA journal_mode=${jmode}`);
  if (locking === 'EXCL') db.exec('PRAGMA locking_mode=EXCLUSIVE');
  db.exec(`PRAGMA synchronous=${sync}`);
  db.exec(SCHEMA);
  const ins = db.prepare('INSERT INTO media_asset VALUES (?,?,?,?,?,?)');
  const probe = JSON.stringify({ codec: 'hevc', w: 3840, h: 2160, fps: '120000/1001', gpmf: true, pad: 'x'.repeat(300) });
  const t0 = Date.UTC(2026, 0, 1);

  // 1) small durable commits (UI edits): 500 x 1-row transactions
  const N_COMMIT = 500;
  let t = performance.now();
  for (let i = 0; i < N_COMMIT; i++) {
    db.exec('BEGIN IMMEDIATE');
    ins.run(uuidv7(), 'video', 'ready', t0 + i * 1000, 60000, probe);
    db.exec('COMMIT');
  }
  const commitMs = performance.now() - t;

  // 2) bulk import: 100k rows in one transaction
  const N_BULK = 100_000;
  const ids: string[] = [];
  t = performance.now();
  db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < N_BULK; i++) {
    const id = uuidv7();
    ids.push(id);
    ins.run(id, 'video', 'ready', t0 + i * 30_000, 60000, probe);
  }
  db.exec('COMMIT');
  const bulkMs = performance.now() - t;

  // 3) point lookups by PK
  const N_PT = 20_000;
  const get = db.prepare('SELECT * FROM media_asset WHERE id=?');
  t = performance.now();
  for (let i = 0; i < N_PT; i++) get.get(ids[(i * 7919) % ids.length]);
  const pointMs = performance.now() - t;

  // 4) time-range queries (media pool: 1 h window ~120 rows)
  const N_RANGE = 2000;
  const rng = db.prepare('SELECT id, captured_utc_ms FROM media_asset WHERE captured_utc_ms BETWEEN ? AND ? ORDER BY captured_utc_ms');
  let rows = 0;
  t = performance.now();
  for (let i = 0; i < N_RANGE; i++) {
    const s = t0 + ((i * 104729) % (N_BULK * 30_000));
    rows += rng.all(s, s + 3_600_000).length;
  }
  const rangeMs = performance.now() - t;

  db.close();
  const size = fs.statSync(file).size;
  for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + s, { force: true });
  return {
    commitsPerSec: Math.round(N_COMMIT / (commitMs / 1000)),
    commitMsAvg: +(commitMs / N_COMMIT).toFixed(3),
    bulkRowsPerSec: Math.round(N_BULK / (bulkMs / 1000)),
    pointQPS: Math.round(N_PT / (pointMs / 1000)),
    rangeQPS: Math.round(N_RANGE / (rangeMs / 1000)),
    avgRangeRows: Math.round(rows / N_RANGE),
    dbSizeMB: +(size / 1048576).toFixed(1),
  };
}

const drivers = (process.env.BENCH_DRIVERS ?? 'node:sqlite,better-sqlite3').split(',') as Driver[];
const modes = (process.env.BENCH_MODES ?? 'DELETE,TRUNCATE,WAL,DELETE+EXCL,TRUNCATE+EXCL').split(',');
const syncs = ['FULL', 'NORMAL'];
const out: unknown[] = [];
console.log(`target=${target} reps=${reps} node=${process.version} node:sqlite=${version('node:sqlite')} better-sqlite3=${require('better-sqlite3/package.json').version}/${version('better-sqlite3')}`);
console.log('driver          journal       sync    commits/s  ms/commit  bulk rows/s  point q/s  range q/s');
for (const d of drivers) {
  for (const jm of modes) {
    for (const sy of syncs) {
      const r = Array.from({ length: reps }, () => runOne(d, jm, sy));
      const m = {
        driver: d, journal: jm, sync: sy,
        commitsPerSec: median(r.map((x) => x.commitsPerSec)),
        commitMsAvg: median(r.map((x) => x.commitMsAvg)),
        bulkRowsPerSec: median(r.map((x) => x.bulkRowsPerSec)),
        pointQPS: median(r.map((x) => x.pointQPS)),
        rangeQPS: median(r.map((x) => x.rangeQPS)),
        avgRangeRows: r[0]!.avgRangeRows,
        dbSizeMB: r[0]!.dbSizeMB,
      };
      out.push(m);
      console.log(
        `${d.padEnd(15)} ${jm.padEnd(13)} ${sy.padEnd(7)} ${String(m.commitsPerSec).padStart(9)}  ${String(m.commitMsAvg).padStart(9)}  ${String(m.bulkRowsPerSec).padStart(11)}  ${String(m.pointQPS).padStart(9)}  ${String(m.rangeQPS).padStart(9)}`,
      );
    }
  }
}
const resDir = path.join(SAMPLE, 'results');
fs.mkdirSync(resDir, { recursive: true });
const f = path.join(resDir, `bench-${os.hostname()}-${Date.now()}.json`);
fs.writeFileSync(f, JSON.stringify({ target, node: process.version, at: new Date().toISOString(), results: out }, null, 2));
console.log('written', f);
