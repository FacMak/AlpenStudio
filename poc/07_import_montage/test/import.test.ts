import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createLibrary, openLibrary } from '../../../packages/engine/src/library/index.ts';
import { scanSource } from '../src/scanner.ts';
import { runImport, resumeImport, verifyCard, ImportAborted } from '../src/importer.ts';
import { fullSha256 } from '../src/dedupe.ts';
import { makeClip, makeLrv, makeThumb } from '../src/synth.ts';
import { tmpDir, F5994 } from './helpers.ts';

async function makeCard(root: string) {
  const d = path.join(root, 'DCIM', '100GOPRO');
  await makeClip({ out: path.join(d, 'GH010001.MP4'), fps: F5994, durationS: 1, width: 320, height: 180, creationTime: '2026-11-25T10:00:00Z' });
  await makeClip({ out: path.join(d, 'GH020001.MP4'), fps: F5994, durationS: 1, width: 320, height: 180, creationTime: '2026-11-25T10:00:01Z' });
  await makeLrv(path.join(d, 'GH010001.MP4'), path.join(d, 'GL010001.LRV'));
  await makeThumb(path.join(d, 'GH010001.MP4'), path.join(d, 'GH010001.THM'));
  await makeClip({ out: path.join(d, 'GX010002.MP4'), fps: F5994, durationS: 1, width: 320, height: 180, pattern: 'noise:3' });
  fs.writeFileSync(path.join(root, 'Get_started_with_GoPro.url'), 'x');
}
const SRC = ['DCIM/100GOPRO/GH010001.MP4', 'DCIM/100GOPRO/GH020001.MP4', 'DCIM/100GOPRO/GL010001.LRV', 'DCIM/100GOPRO/GH010001.THM', 'DCIM/100GOPRO/GX010002.MP4'];
const hashes = (root: string) => Promise.all(SRC.map((f) => fullSha256(path.join(root, f))));

function newLib() {
  const root = path.join(tmpDir('lib'), 'T.library');
  createLibrary(root, 't');
  return root;
}
const runningBatch = (lib: ReturnType<typeof openLibrary>) => (lib.db.prepare("SELECT id FROM import_batch WHERE status='running'").get() as { id: string }).id;

test('scan groups chapters + sidecars into one item', async () => {
  const card = tmpDir('card');
  await makeCard(card);
  const s = await scanSource(card);
  assert.equal(s.layout.kind, 'gopro');
  assert.equal(s.items.length, 2);
  const rec = s.items.find((i) => i.chapters.length === 2)!;
  assert.deepEqual(rec.chapters.map((c) => c.name), ['GH010001.MP4', 'GH020001.MP4']);
  assert.deepEqual(rec.sidecars.map((x) => x.role).sort(), ['low_res', 'thumbnail']);
  assert.ok(Math.abs(rec.meta.durationMs! - 2002) <= 2, String(rec.meta.durationMs));
  assert.deepEqual(s.ignored, ['Get_started_with_GoPro.url']);
});

test('crash mid-batch -> recovery -> resume -> card verified; re-insert = all duplicates; sources untouched', async () => {
  const card = tmpDir('card');
  await makeCard(card);
  const before = await hashes(card);
  const root = newLib();
  let lib = openLibrary(root, { noCache: true });
  const scan = await scanSource(card);
  await assert.rejects(runImport(lib, scan, 'card', { crashAtFile: 2 }), /SIMULATED CRASH/);
  const batchId = runningBatch(lib);
  lib.close();
  lib = openLibrary(root, { noCache: true, recovery: 'always' });
  assert.equal(lib.recovery!.rolledBackImports.length, 1);
  const progress: number[] = [];
  const j = await resumeImport(lib, scan, batchId, { onProgress: (p) => progress.push(p.bytesDone / p.bytesTotal) });
  assert.ok(progress.length > 0 && progress.at(-1)! >= 0.999);
  const v = await verifyCard(lib, scan, j);
  assert.equal(v.safeToFormat, true, v.reasons.join('; '));
  const files = lib.db.prepare('SELECT role, count(*) n FROM media_file GROUP BY role ORDER BY role').all() as { role: string; n: number }[];
  assert.deepEqual(files.map((f) => [f.role, f.n]), [['low_res', 1], ['original', 3], ['thumbnail', 1]]);
  assert.equal((lib.db.prepare("SELECT count(*) n FROM media_asset WHERE status='ready'").get() as { n: number }).n, 2);
  const j2 = await runImport(lib, await scanSource(card), 'card again');
  assert.deepEqual(j2.items.map((i) => i.status), ['duplicate', 'duplicate']);
  assert.equal((lib.db.prepare('SELECT count(*) n FROM media_asset').get() as { n: number }).n, 2);
  assert.deepEqual(await hashes(card), before);
  lib.close();
});

test('abort via AbortSignal: card NOT safe to format until resume completes', async () => {
  const card = tmpDir('card');
  await makeCard(card);
  const lib = openLibrary(newLib(), { noCache: true });
  const scan = await scanSource(card);
  const ac = new AbortController();
  let n = 0;
  await assert.rejects(
    runImport(lib, scan, 'card', { signal: ac.signal, onProgress: (p) => { if (p.phase === 'copy' && ++n === 2) ac.abort(); } }),
    ImportAborted,
  );
  const batchId = runningBatch(lib);
  const jPartial = JSON.parse(fs.readFileSync(lib.abs(`reports/import-${batchId}.json`), 'utf8'));
  assert.equal((await verifyCard(lib, scan, jPartial)).safeToFormat, false);
  const j = await resumeImport(lib, scan, batchId);
  assert.equal((await verifyCard(lib, scan, j)).safeToFormat, true);
  lib.close();
});

test('card with unknown file is not safe until acknowledged; modified source blocks', async () => {
  const card = tmpDir('card');
  await makeCard(card);
  fs.writeFileSync(path.join(card, 'mystery.xyz'), 'x');
  const lib = openLibrary(newLib(), { noCache: true });
  const scan = await scanSource(card);
  const j = await runImport(lib, scan, 'card');
  assert.equal((await verifyCard(lib, scan, j)).safeToFormat, false);
  assert.equal((await verifyCard(lib, scan, j, { acknowledgeUnknown: true })).safeToFormat, true);
  fs.appendFileSync(path.join(card, SRC[4]!), 'tamper');
  const v = await verifyCard(lib, scan, j, { acknowledgeUnknown: true });
  assert.equal(v.safeToFormat, false);
  assert.match(v.reasons.join(), /source changed/);
  lib.close();
});
