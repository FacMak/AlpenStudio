/**
 * Drive-letter / mount-point change test ("Rechnerwechsel" simulation on one machine):
 *  1. create library under poc/sample_data/01_library/drive-letter/<ts>/ , import files, prepare
 *  2. `subst <X>: <that folder>` -> open X:\Telemyra.library : all refs resolve, hashes match,
 *     no relink, import one more file, prepare again
 *  3. copy the library folder to another physical drive (C: scratch/temp) -> open there
 *  4. back at the original path: sees the file imported via X:
 *  5. cleanup: subst /d
 *   node scripts/drive-letter.ts [copyTargetDir]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createLibrary, openLibrary, sha256File, type Library } from '../src/library.ts';
import { prepareForOtherMachine } from '../src/prepare.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.resolve(HERE, '..', '..', 'sample_data', '01_library');
process.env.TELEMYRA_CACHE_BASE = path.join(SAMPLE, '_localcache');
const base = path.join(SAMPLE, 'drive-letter', String(Date.now()));
const copyTarget = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), `telemyra-drive-letter-${Date.now()}`));
const root = path.join(base, 'Telemyra.library');
const card = path.join(base, 'card');
fs.mkdirSync(card, { recursive: true });
const result: Record<string, unknown> = {};

async function verifyAll(lib: Library) {
  const rows = lib.db.prepare('SELECT rel_path, sha256 FROM media_file').all() as { rel_path: string; sha256: string }[];
  let ok = 0;
  const bad: string[] = [];
  for (const r of rows) ((await sha256File(lib.abs(r.rel_path))) === r.sha256 ? ok++ : bad.push(r.rel_path));
  return { total: rows.length, ok, bad, sampleAbs: rows[0] ? lib.abs(rows[0].rel_path) : null };
}

// 1
const m = createLibrary(root, 'drive-letter-test');
let lib = openLibrary(root);
for (let i = 0; i < 8; i++) {
  const f = path.join(card, `GX01${String(i).padStart(4, '0')}.MP4`);
  fs.writeFileSync(f, randomBytes(1 << 20));
  await lib.importFile(f, { capturedUtcMs: Date.UTC(2026, 0, 15, 10, i) });
}
result.created = { root, libraryId: m.libraryId, prepare: (await prepareForOtherMachine(lib)).ok };

// 2 subst
let letter: string | null = null;
if (process.platform === 'win32') {
  for (const L of 'TUVWXYZRSQP') {
    if (!fs.existsSync(`${L}:\\`)) { letter = L; break; }
  }
}
if (letter) {
  execFileSync('subst', [`${letter}:`, base]);
  try {
    const vroot = `${letter}:\\Telemyra.library`;
    lib = openLibrary(vroot);
    const v = await verifyAll(lib);
    const f = path.join(card, 'GX019999.MP4');
    fs.writeFileSync(f, randomBytes(1 << 20));
    const imp = await lib.importFile(f, { capturedUtcMs: Date.UTC(2026, 0, 15, 11) });
    const sameId = lib.id === m.libraryId;
    const tookOver = lib.tookOver;
    const rep = await prepareForOtherMachine(lib);
    result.subst = { letter, vroot, sameLibraryId: sameId, lockTakeover: tookOver, verify: v, importedViaSubst: imp.relPath, prepareOk: rep.ok, relinkNeeded: v.bad.length > 0 };
  } finally {
    execFileSync('subst', [`${letter}:`, '/d']);
    result.substRemoved = !fs.existsSync(`${letter}:\\`);
  }
} else {
  result.subst = 'skipped (not windows or no free letter)';
}

// 3 copy to another physical drive
fs.cpSync(root, path.join(copyTarget, 'Telemyra.library'), { recursive: true });
lib = openLibrary(path.join(copyTarget, 'Telemyra.library'));
result.copiedToOtherDrive = { at: copyTarget, verify: await verifyAll(lib), sameLibraryId: lib.id === m.libraryId };
lib.close();
// cleanup copy (read-only originals)
const unlockTree = (d: string) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) unlockTree(p);
    else fs.chmodSync(p, 0o666);
  }
};
unlockTree(copyTarget);
fs.rmSync(copyTarget, { recursive: true, force: true });

// 4 original path sees the import done via the virtual drive
lib = openLibrary(root);
result.backAtOriginal = await verifyAll(lib);
lib.close();

// absolute path leakage check: no drive letter / base path inside DB or library.json
const dbTxt = fs.readFileSync(path.join(root, 'db', 'library.sqlite')).toString('latin1');
const manTxt = fs.readFileSync(path.join(root, 'library.json'), 'utf8');
result.absolutePathLeak = {
  baseInDb: dbTxt.toLowerCase().includes(base.toLowerCase()),
  substLetterInDb: letter ? dbTxt.includes(`${letter}:\\`) : null,
  baseInManifest: manTxt.toLowerCase().includes(base.toLowerCase().replace(/\\/g, '\\\\')),
};

const resDir = path.join(SAMPLE, 'results');
fs.mkdirSync(resDir, { recursive: true });
const out = path.join(resDir, `drive-letter-${Date.now()}.json`);
fs.writeFileSync(out, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
console.log('written', out);
