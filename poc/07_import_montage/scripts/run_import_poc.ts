/**
 * End-to-end import scenario on the simulated cards (results -> results/import-<ts>.json):
 *  1. card A (crash mid-batch at file 4 -> reopen with recovery -> resume)  -> verify card
 *  2. card B (multi-cam twins of card A: same names/start/duration/res)     -> expect 0 duplicates
 *  3. X6 card, misc folder (renamed copy of A's GX010201 -> 1 true duplicate)
 *  4. card A re-inserted                                                  -> everything duplicate
 * Source files are hashed before and after: must be unchanged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createLibrary, openLibrary } from '../../../packages/engine/src/library/index.ts';
import { scanSource } from '../src/scanner.ts';
import { runImport, resumeImport, verifyCard, ImportAborted, sourceLabelOf, type ImportJournal } from '../src/importer.ts';
import { fullSha256 } from '../src/dedupe.ts';
import { SAMPLE, RESULTS } from './paths.ts';

const CARDS = path.join(SAMPLE, 'cards');
const LIB = path.join(SAMPLE, 'libs', `lib-${Date.now()}`);
const out: Record<string, unknown> = { libRoot: LIB, steps: [] as unknown[] };
const steps = out.steps as unknown[];

function listFiles(dir: string): string[] {
  const r: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) r.push(...listFiles(p));
    else r.push(p);
  }
  return r;
}
async function hashTree(dir: string): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  for (const f of listFiles(dir)) m[path.relative(dir, f)] = await fullSha256(f);
  return m;
}

const before = await hashTree(CARDS);
fs.mkdirSync(path.dirname(LIB), { recursive: true });
createLibrary(LIB, 'PoC7');
let lib = openLibrary(LIB, { noCache: true });

function summarize(name: string, j: ImportJournal, extra: Record<string, unknown> = {}) {
  const c = (s: string) => j.items.filter((i) => i.status === s).length;
  const s = {
    step: name, batchId: j.batchId, items: j.items.length, imported: c('imported'), duplicate: c('duplicate'),
    sameEssence: c('same_essence_imported'), dedupe: j.items.map((i) => ({ key: i.key, files: i.files.map((f) => f.sourceRel), status: i.status, hits: i.dedupe?.map((h) => `${h.verdict}@${h.stage}:${h.reasons.join(',')}`) })),
    ...extra,
  };
  steps.push(s);
  console.log(`${name}: items=${s.items} imported=${s.imported} duplicate=${s.duplicate} sameEssence=${s.sameEssence}`, extra.card ?? '');
  return s;
}

// ---- 1. card A with simulated crash + resume
{
  const root = path.join(CARDS, 'gopro_A');
  const scan = await scanSource(root);
  const prog: { phase: string; pct: number; rate: number }[] = [];
  let batchId = '';
  try {
    await runImport(lib, scan, sourceLabelOf(root), {
      crashAtFile: 4,
      onProgress: (p) => prog.push({ phase: p.phase, pct: +(100 * p.bytesDone / p.bytesTotal).toFixed(1), rate: +p.rateMBps.toFixed(1) }),
    });
  } catch (e) {
    console.log('crash simulated:', (e as Error).message);
    batchId = (lib.db.prepare("SELECT id FROM import_batch WHERE status='running'").get() as { id: string }).id;
  }
  const importingBefore = (lib.db.prepare("SELECT count(*) n FROM media_asset WHERE status='importing'").get() as { n: number }).n;
  lib.close();
  lib = openLibrary(LIB, { noCache: true, recovery: 'always' });
  const rec = lib.recovery!;
  const j = await resumeImport(lib, scan, batchId, { onProgress: (p) => prog.push({ phase: p.phase, pct: +(100 * p.bytesDone / p.bytesTotal).toFixed(1), rate: +p.rateMBps.toFixed(1) }) });
  const card = await verifyCard(lib, scan, j);
  summarize('cardA(crash+resume)', j, {
    importingRowsAfterCrash: importingBefore,
    recovery: { rolledBack: rec.rolledBackImports, removedPartials: rec.removedPartials, quarantined: rec.quarantined, ok: rec.ok },
    progressSamples: prog.length, progressTail: prog.slice(-3), card,
  });
}
// ---- 2. card B multi-cam twins
for (const name of ['gopro_B', 'insta360_x6', 'misc_folder', 'gopro_A']) {
  const root = path.join(CARDS, name);
  const scan = await scanSource(root);
  const t0 = performance.now();
  const j = await runImport(lib, scan, sourceLabelOf(root), { essence: true });
  const ms = performance.now() - t0;
  const card = await verifyCard(lib, scan, j, { acknowledgeUnknown: name === 'misc_folder' });
  summarize(name === 'gopro_A' ? 'cardA(re-insert)' : name, j, { ms: Math.round(ms), card: { safeToFormat: card.safeToFormat, reasons: card.reasons } });
}

// ---- integrity & non-destructiveness
const after = await hashTree(CARDS);
const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
out.sourceUnchanged = changed.length === 0 && Object.keys(before).length === Object.keys(after).length;
out.changed = changed;
out.libCounts = lib.db.prepare("SELECT kind, count(*) n FROM media_asset WHERE status='ready' GROUP BY kind").all();
out.libFiles = lib.db.prepare('SELECT role, count(*) n FROM media_file GROUP BY role').all();
out.devices = lib.db.prepare('SELECT kind, model, serial FROM device').all();
out.integrity = lib.db.prepare('PRAGMA integrity_check').all();
lib.close();
fs.mkdirSync(RESULTS, { recursive: true });
const file = path.join(RESULTS, `import-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 2));
console.log('sourceUnchanged', out.sourceUnchanged, 'libCounts', JSON.stringify(out.libCounts), JSON.stringify(out.libFiles), 'devices', JSON.stringify(out.devices));
console.log('->', file);
