/**
 * Crash / unclean-disconnect simulation.
 * For each journal mode: N runs of (spawn writer -> wait random 150..1500 ms -> hard kill
 * (alternating process.kill SIGKILL = TerminateProcess and `taskkill /F`) -> recovery open ->
 * integrity_check + app invariants + full hash check of all ready originals).
 *
 * Usage: node scripts/crash-sim.ts [runs=25] [modes=DELETE,WAL,TRUNCATE]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLibrary, openLibrary, sha256File } from '../src/library.ts';
import { integrityCheck, sidecarFiles, type JournalMode } from '../src/db.ts';
import { checkCounters } from '../src/recovery.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(HERE, '..', '..', 'sample_data', '01_library');
process.env.TELEMYRA_CACHE_BASE = path.join(SAMPLE, '_localcache');

const runs = Number(process.argv[2] ?? 25);
const modes = (process.argv[3] ?? 'DELETE,WAL,TRUNCATE').split(',') as JournalMode[];

interface RunResult {
  run: number;
  killMethod: string;
  killAfterMs: number;
  committedTxSeen: number;
  widgetsAcked: number;
  sidecars: { journal: boolean; wal: boolean; shm: boolean };
  lockTakeover: string | null;
  integrity: string[];
  widgetInvariant: boolean;
  counterMismatches: number;
  rolledBackImports: number;
  removedPartials: number;
  quarantined: number;
  missingFiles: number;
  hashMismatches: number;
  readyAssets: number;
  lostCommitted: boolean;
  ok: boolean;
}

function rand(a: number, b: number) {
  return a + Math.floor(Math.random() * (b - a));
}

async function oneRun(root: string, mode: JournalMode, i: number): Promise<RunResult> {
  const srcDir = path.join(path.dirname(root), 'card');
  const child = spawn(process.execPath, [path.join(HERE, 'crash-writer.ts'), root, mode, srcDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  let lastTx = 0;
  let lastW = 0;
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const readyP = new Promise<void>((res, rej) => {
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop()!; // incomplete tail
      for (const line of lines) {
        if (line === 'READY') res();
        const m = /^T (\d+) (\d+)$/.exec(line);
        if (m) {
          lastTx = Number(m[1]);
          lastW = Number(m[2]);
        }
      }
    });
    child.on('exit', (c) => rej(new Error(`writer exited early (${c}): ${stderr}`)));
  });
  await readyP;
  const delay = rand(150, 1500);
  await new Promise((r) => setTimeout(r, delay));
  const method = i % 2 === 0 ? 'process.kill(SIGKILL)' : 'taskkill /F';
  const exited = new Promise((r) => child.once('exit', r));
  if (method === 'taskkill /F' && process.platform === 'win32') {
    execFileSync('taskkill', ['/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  } else {
    child.kill('SIGKILL');
  }
  await exited;
  const committedSeen = lastTx;
  const widgetsAcked = lastW;

  const dbFile = path.join(root, 'db', 'library.sqlite');
  const sidecars = sidecarFiles(dbFile);
  const lib = openLibrary(root, { journalMode: mode, noCache: true });
  const rep = lib.recovery;
  const integrity = integrityCheck(lib.db);
  const wc = lib.db.prepare("SELECT (SELECT value FROM meta WHERE key='widget_count') AS m, (SELECT count(*) FROM widget) AS c").get() as { m: string | null; c: number };
  const widgetInvariant = wc.m === null ? wc.c === 0 : Number(wc.m) === wc.c;
  const ready = lib.db
    .prepare("SELECT f.rel_path, f.sha256 FROM media_file f JOIN media_asset a ON a.id=f.asset_id WHERE a.status='ready'")
    .all() as { rel_path: string; sha256: string }[];
  let hashMismatches = 0;
  for (const r of ready) {
    try {
      if ((await sha256File(lib.abs(r.rel_path))) !== r.sha256) hashMismatches++;
    } catch {
      hashMismatches++;
    }
  }
  const counterMismatches = checkCounters(lib).length;
  lib.close();
  const r: RunResult = {
    run: i,
    killMethod: method,
    killAfterMs: delay,
    committedTxSeen: committedSeen,
    widgetsAcked,
    sidecars,
    lockTakeover: lib.tookOver?.reason ?? null,
    integrity,
    widgetInvariant,
    counterMismatches,
    rolledBackImports: rep?.rolledBackImports.length ?? 0,
    removedPartials: rep?.removedPartials.length ?? 0,
    quarantined: rep?.quarantined.length ?? 0,
    missingFiles: rep?.missingFiles.length ?? 0,
    hashMismatches,
    readyAssets: ready.length,
    lostCommitted: false,
    ok: false,
  };
  r.ok = integrity.length === 0 && widgetInvariant && counterMismatches === 0 && r.missingFiles === 0 && hashMismatches === 0 && r.lockTakeover !== null;
  return r;
}

const summary: Record<string, unknown> = {};
for (const mode of modes) {
  const base = path.join(SAMPLE, 'crash', `${mode}-${Date.now()}`);
  const root = path.join(base, 'Telemyra.library');
  fs.mkdirSync(base, { recursive: true });
  createLibrary(root, 'crash', mode);
  const results: RunResult[] = [];
  let prevTotal = 0;
  for (let i = 0; i < runs; i++) {
    const r = await oneRun(root, mode, i);
    // cumulative check: widget count must never go backwards beyond what the child had committed
    const lib = openLibrary(root, { journalMode: mode, noCache: true });
    const widgets = (lib.db.prepare('SELECT count(*) n FROM widget').get() as { n: number }).n;
    lib.close();
    // durability: every widget tx the child acknowledged (printed AFTER COMMIT) must survive the kill
    r.lostCommitted = widgets < prevTotal + r.widgetsAcked;
    prevTotal = widgets;
    if (r.lostCommitted) r.ok = false;
    results.push(r);
    process.stdout.write(
      `${mode} #${String(i).padStart(2)} ${r.ok ? 'OK ' : 'FAIL'} kill@${r.killAfterMs}ms ${r.killMethod.padEnd(21)} tx=${r.committedTxSeen} ` +
        `sidecars=${JSON.stringify(r.sidecars)} rolledBack=${r.rolledBackImports} partials=${r.removedPartials} quarantined=${r.quarantined} ` +
        `assets=${r.readyAssets} widgets=${widgets} (acked +${r.widgetsAcked})\n`,
    );
  }
  const ok = results.filter((r) => r.ok).length;
  summary[mode] = {
    runs,
    ok,
    failed: runs - ok,
    hotJournalAfterKill: results.filter((r) => r.sidecars.journal).length,
    walAfterKill: results.filter((r) => r.sidecars.wal).length,
    rolledBackImports: results.reduce((a, r) => a + r.rolledBackImports, 0),
    removedPartials: results.reduce((a, r) => a + r.removedPartials, 0),
    quarantined: results.reduce((a, r) => a + r.quarantined, 0),
    integrityFailures: results.filter((r) => r.integrity.length).length,
    invariantFailures: results.filter((r) => !r.widgetInvariant).length,
    lostCommitted: results.filter((r) => r.lostCommitted).length,
    finalAssets: results.at(-1)?.readyAssets,
    results,
  };
}
const outDir = path.join(SAMPLE, 'results');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `crash-sim-${Date.now()}.json`);
fs.writeFileSync(out, JSON.stringify(summary, null, 2));
for (const [m, s] of Object.entries(summary)) {
  const { results: _r, ...rest } = s as { results: unknown };
  console.log(m, JSON.stringify(rest));
}
console.log('written', out);
