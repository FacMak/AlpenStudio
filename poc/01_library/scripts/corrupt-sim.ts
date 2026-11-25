/**
 * Damage scenarios beyond process kills:
 *  A) DB file copied while a writer is active (user copies the library folder in Explorer while
 *     the app runs) – DELETE and WAL mode; main file only vs. main + sidecar
 *  B) truncated / bit-rotted DB file (yanked mid-write, bad sectors, partial copy)
 *  C) recovery path: detect damage on open -> restoreFromBackup -> recovery quarantines files
 *     imported after the snapshot (nothing lost)
 *   node scripts/corrupt-sim.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backup } from 'node:sqlite';
import { createLibrary, openLibrary } from '../src/library.ts';
import { openDb, integrityCheck, type JournalMode } from '../src/db.ts';
import { checkDbFile, restoreFromBackup } from '../src/recovery.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(HERE, '..', '..', 'sample_data', '01_library');
process.env.TELEMYRA_CACHE_BASE = path.join(SAMPLE, '_localcache');
const BASE = path.join(SAMPLE, 'corrupt', String(Date.now()));
fs.mkdirSync(BASE, { recursive: true });
const results: Record<string, unknown> = {};

function widgetState(file: string, allowRecovery: boolean): { ok: boolean; widgets: number | null; invariant: boolean | null; err?: string } {
  const issues = checkDbFile(file, { allowRecovery });
  if (issues.length) return { ok: false, widgets: null, invariant: null, err: issues[0]!.slice(0, 120) };
  const db = openDb(file, { readOnly: true });
  try {
    const r = db.prepare("SELECT (SELECT count(*) FROM widget) c, (SELECT value FROM meta WHERE key='widget_count') m").get() as { c: number; m: string | null };
    return { ok: true, widgets: r.c, invariant: r.m === null ? r.c === 0 : Number(r.m) === r.c };
  } finally {
    db.close();
  }
}

async function copyWhileWriting(mode: JournalMode, snapshots = 20) {
  const dir = path.join(BASE, `copy-${mode}`);
  const root = path.join(dir, 'Telemyra.library');
  createLibrary(root, 'c', mode);
  const child = spawn(process.execPath, [path.join(HERE, 'crash-writer.ts'), root, mode, path.join(dir, 'card')], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((res) => child.stdout.on('data', (d: Buffer) => d.toString().includes('READY') && res()));
  await new Promise((r) => setTimeout(r, 300));
  const db = path.join(root, 'db', 'library.sqlite');
  const rows: unknown[] = [];
  for (let i = 0; i < snapshots; i++) {
    const snap = path.join(dir, 'snap', String(i));
    fs.mkdirSync(snap, { recursive: true });
    // "Explorer copy": files copied one after another, not atomically
    const side = mode === 'WAL' ? '-wal' : '-journal';
    fs.copyFileSync(db, path.join(snap, 'main-only.sqlite'));
    fs.copyFileSync(db, path.join(snap, 'with-sidecar.sqlite'));
    let sidecarCopied = false;
    try {
      fs.copyFileSync(db + side, path.join(snap, 'with-sidecar.sqlite' + side));
      sidecarCopied = true;
    } catch { /* sidecar not present at that moment */ }
    const a = widgetState(path.join(snap, 'main-only.sqlite'), false);
    const b = widgetState(path.join(snap, 'with-sidecar.sqlite'), true);
    rows.push({ i, sidecarCopied, mainOnly: a, withSidecar: b });
    await new Promise((r) => setTimeout(r, 60 + Math.random() * 120));
  }
  child.kill('SIGKILL');
  await new Promise((r) => child.once('exit', r));
  type S = { ok: boolean; widgets: number | null; invariant: boolean | null };
  const rr = rows as { mainOnly: S; withSidecar: S; sidecarCopied: boolean }[];
  const summary = {
    snapshots,
    mainOnlyCorrupt: rr.filter((r) => !r.mainOnly.ok).length,
    mainOnlyInvariantBroken: rr.filter((r) => r.mainOnly.ok && !r.mainOnly.invariant).length,
    withSidecarCorrupt: rr.filter((r) => !r.withSidecar.ok).length,
    withSidecarInvariantBroken: rr.filter((r) => r.withSidecar.ok && !r.withSidecar.invariant).length,
    // WAL: how much committed data is missing when only the main file is copied
    avgWidgetsMainOnly: Math.round(rr.reduce((s, r) => s + (r.mainOnly.widgets ?? 0), 0) / snapshots),
    avgWidgetsWithSidecar: Math.round(rr.reduce((s, r) => s + (r.withSidecar.widgets ?? 0), 0) / snapshots),
    detail: rows,
  };
  return summary;
}

for (const mode of ['DELETE', 'WAL'] as JournalMode[]) {
  const s = await copyWhileWriting(mode);
  results[`copyWhileWriting_${mode}`] = s;
  const { detail: _d, ...rest } = s;
  console.log(`copy-while-writing ${mode}:`, JSON.stringify(rest));
}

// ---- B) truncation / bit rot on a healthy DB
{
  const dir = path.join(BASE, 'damage');
  const root = path.join(dir, 'Telemyra.library');
  createLibrary(root, 'd');
  const lib = openLibrary(root, { noCache: true });
  const pid = 'p';
  lib.db.prepare('INSERT INTO project(id,name,created_utc_ms,updated_utc_ms) VALUES (?,?,0,0)').run(pid, 'x');
  lib.db.exec('BEGIN');
  const ins = lib.db.prepare('INSERT INTO widget(id,project_id,name,type,schema_version,definition_json,updated_utc_ms) VALUES (?,?,?,?,1,?,0)');
  for (let i = 0; i < 20000; i++) ins.run(`w${i}`, pid, `w${i}`, 't', JSON.stringify({ i, pad: 'y'.repeat(100) }));
  lib.db.exec('COMMIT');
  lib.close();
  const good = path.join(root, 'db', 'library.sqlite');
  const size = fs.statSync(good).size;
  const variants: [string, (f: string) => void][] = [
    ['truncate-to-0', (f) => fs.truncateSync(f, 0)],
    ['truncate-50%', (f) => fs.truncateSync(f, Math.floor(size / 2 / 4096) * 4096)],
    ['truncate-minus-1-page', (f) => fs.truncateSync(f, size - 4096)],
    ['truncate-minus-100-bytes', (f) => fs.truncateSync(f, size - 100)],
    ['zero-page-in-middle', (f) => { const fd = fs.openSync(f, 'r+'); fs.writeSync(fd, Buffer.alloc(4096), 0, 4096, Math.floor(size / 2 / 4096) * 4096); fs.closeSync(fd); }],
    ['zero-header-page', (f) => { const fd = fs.openSync(f, 'r+'); fs.writeSync(fd, Buffer.alloc(100), 0, 100, 0); fs.closeSync(fd); }],
    ['flip-bytes-in-last-page', (f) => { const fd = fs.openSync(f, 'r+'); fs.writeSync(fd, Buffer.from('garbage!garbage!'), 0, 16, size - 2000); fs.closeSync(fd); }],
  ];
  const out: Record<string, unknown> = { dbSize: size };
  for (const [name, dmg] of variants) {
    const f = path.join(dir, `${name}.sqlite`);
    fs.copyFileSync(good, f);
    dmg(f);
    const issues = checkDbFile(f);
    let quick: string | null = null;
    try {
      const d = openDb(f, { readOnly: true });
      quick = integrityCheck(d, true).length ? 'quick_check: FAIL' : 'quick_check: ok';
      d.close();
    } catch (e) { quick = `open: ${(e as Error).message}`; }
    out[name] = { detected: issues.length > 0, firstIssue: issues[0]?.slice(0, 140) ?? 'ok', quick };
    console.log(`damage ${name.padEnd(26)} detected=${issues.length > 0}  ${issues[0]?.slice(0, 90) ?? 'ok'}`);
  }
  results.damage = out;
}

// ---- C) restore-from-backup path
{
  const dir = path.join(BASE, 'restore');
  const root = path.join(dir, 'Telemyra.library');
  createLibrary(root, 'r');
  const card = path.join(dir, 'card');
  fs.mkdirSync(card, { recursive: true });
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(card, `GX01000${i}.MP4`), Buffer.alloc(10000, i));
  let lib = openLibrary(root, { noCache: true });
  for (let i = 0; i < 3; i++) await lib.importFile(path.join(card, `GX01000${i}.MP4`));
  await backup(lib.db, path.join(root, 'db', 'backups', 'library-2026-11-25T00-00-00-000Z.sqlite'));
  for (let i = 3; i < 6; i++) await lib.importFile(path.join(card, `GX01000${i}.MP4`)); // after the snapshot
  lib.close();
  const dbf = path.join(root, 'db', 'library.sqlite');
  fs.truncateSync(dbf, fs.statSync(dbf).size - 4096);
  let openError: string | null = null;
  try {
    lib = openLibrary(root, { noCache: true, recovery: 'always' });
    openError = lib.recovery?.integrity.length ? `integrity: ${lib.recovery.integrity[0]}` : null;
    lib.close();
  } catch (e) { openError = (e as Error).message; }
  const restored = restoreFromBackup(root);
  lib = openLibrary(root, { noCache: true, recovery: 'always' });
  const rep = lib.recovery!;
  const n = (lib.db.prepare('SELECT count(*) n FROM media_file').get() as { n: number }).n;
  lib.close();
  results.restore = {
    damageDetectedOnOpen: openError, restored, assetsAfterRestore: n,
    quarantinedAfterRestore: rep.quarantined, integrityAfter: rep.integrity,
    damagedKept: fs.readdirSync(path.join(root, 'db')).filter((f) => f.startsWith('damaged-')),
  };
  console.log('restore:', JSON.stringify(results.restore));
}

const resDir = path.join(SAMPLE, 'results');
fs.mkdirSync(resDir, { recursive: true });
const f = path.join(resDir, `corrupt-sim-${Date.now()}.json`);
fs.writeFileSync(f, JSON.stringify(results, null, 2));
console.log('written', f);
