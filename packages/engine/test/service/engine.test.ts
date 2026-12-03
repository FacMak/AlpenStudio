import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Engine } from '../../src/service/engine.ts';
import { makeDemoData } from '../../src/service/demo.ts';
import { classifyFile } from '../../src/service/scan.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alpenstudio-engine-'));
process.env.ALPENSTUDIO_CACHE_BASE = path.join(base, '_cache');

function sha(p: string): string {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

test('scanner classifies camera files', () => {
  assert.deepEqual(classifyFile('GX010257.MP4').recordingId, '0257');
  assert.equal(classifyFile('GX020257.MP4').chapter, 2);
  assert.equal(classifyFile('GL010257.LRV').kind, 'ignored');
  assert.equal(classifyFile('ride.fit').device, 'garmin');
  assert.equal(classifyFile('day.slopes').kind, 'telemetry');
});

test('engine end-to-end: demo day → import → skiday → runs → fallback → sync → sequence → widget', async (t) => {
  const demo = await makeDemoData(path.join(base, 'card'), { videos: 2, videoSeconds: 3, width: 640, height: 360 });
  const before = new Map(demo.files.map((f) => [f, sha(f)]));
  const e = new Engine();
  const st = e.createLibrary(path.join(base, 'lib'), 'Test');
  assert.equal(st.open, true);
  assert.equal(st.schemaVersion, 2);

  const progress: string[] = [];
  const res = await e.importPaths([demo.dir], (p) => progress.push(p.phase));
  assert.equal(res.errors.length, 0, JSON.stringify(res.errors));
  assert.equal(res.imported.length, 5); // fit, slopes, gpx, 2 videos
  assert.equal(res.telemetrySources.length, 3);
  assert.ok(progress.includes('done'));

  // sources untouched (non-destructive)
  for (const [f, h] of before) assert.equal(sha(f), h, `source modified: ${f}`);

  // re-import → all duplicates
  const again = await e.importPaths([demo.dir]);
  assert.equal(again.imported.length, 0);
  assert.equal(again.duplicates.length, 5);

  const media = e.listMedia();
  assert.equal(media.length, 5);
  const vids = media.filter((m) => m.kind === 'video');
  assert.equal(vids.length, 2);
  assert.equal(vids[0]!.width, 640);
  assert.ok(vids[0]!.durationMs! >= 2900);

  // skiday auto-collects media of that local date
  const sugg = e.suggestSkidays();
  assert.ok(sugg.some((s) => s.localDate === demo.localDate));
  const day = e.createSkiday({ localDate: demo.localDate, title: 'Saalbach Demo' });
  const proj = e.getProject(day.projectIds[0]!);
  assert.equal(proj.mediaIds.length, 5);
  assert.equal(proj.telemetrySourceIds.length, 3);

  const srcs = e.listTelemetrySources(proj.id);
  const fit = srcs.find((s) => s.format === 'fit')!;
  const slopes = srcs.find((s) => s.format === 'slopes')!;
  assert.ok(fit.streams.some((s) => s.key === 'position'));
  const track = e.getTrack(fit.id, 500);
  assert.ok(track.length > 100 && track.length <= 500);

  const runs = e.detectRuns(proj.id, slopes.id);
  assert.ok(runs.filter((r) => r.kind === 'run').length >= 3, JSON.stringify(runs.map((r) => r.kind)));
  assert.ok(runs.some((r) => r.kind === 'run' && r.stats.verticalM! < -300));

  const fb = e.resolveProjectMetric(proj.id, 'speed');
  assert.ok(fb.series.length >= 2);
  assert.ok(fb.notifications.length >= 1, 'no GoPro telemetry → fallback notification expected');

  const sync = e.estimateSync(proj.id, fit.id, slopes.id);
  assert.ok(Math.abs(sync.model.b) < 500, `offset ${sync.model.b}`);
  assert.equal(e.listSync(proj.id).length, 1);

  const seq = e.createSequence(proj.id);
  const s2 = e.setSequenceItems(seq.id, vids.map((v) => ({ assetId: v.id, inMs: 500, outMs: 2500 })));
  assert.equal(s2.items.length, 2);
  assert.equal(s2.durationMs, 4000);
  assert.deepEqual(e.sequenceFormat(seq.id), { width: 640, height: 360, fpsNum: 30, fpsDen: 1 });
  assert.throws(() => e.setSequenceItems(seq.id, [{ assetId: vids[0]!.id, inMs: 2000, outMs: 1000 }]));

  const w = e.saveWidget({ projectId: proj.id, name: 'Speed', type: 'speedometer', definition: { binding: { stream: 'speed', unit: 'km/h' } } });
  assert.equal(e.listWidgets(proj.id).length, 1);
  e.saveWidget({ ...w, name: 'Tacho' });
  assert.equal(e.getWidget(w.id).name, 'Tacho');

  const corrected = e.updateMediaOverrides(vids[0]!.id, { label: 'Kamera A' });
  assert.equal(corrected.label, 'Kamera A');

  const job = e.queueRender({ projectId: proj.id, sequenceId: seq.id, preset: { kind: 'montage' } });
  assert.equal(job.status, 'queued');

  const st2 = e.status();
  assert.equal(st2.counts!.media, 5);
  const root = st2.root!;
  const rep = await e.prepareForOtherMachine('full');
  assert.equal(rep.ok, true, JSON.stringify(rep.blockers));
  assert.equal(e.isOpen, false);

  // reopen from a "different drive letter" (copy elsewhere) → relink-free
  const moved = path.join(base, 'moved', 'Test.library');
  fs.cpSync(root, moved, { recursive: true });
  const e2 = new Engine();
  e2.openLibrary(moved);
  assert.equal(e2.listMedia().filter((m) => m.online).length, 5);
  assert.ok(e2.getTrack(fit.id, 100).length > 10);
  e2.closeLibrary();
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* read-only originals */ } });
});
