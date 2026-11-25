import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { makeClip } from '../src/synth.ts';
import { newSequence, addItem, buildTimeline, frameToS, type AssetInfo } from '../src/sequence.ts';
import { renderMontage } from '../src/montage.ts';
import { countStreams, measureSync } from '../src/avsync.ts';
import { fullSha256 } from '../src/dedupe.ts';
import { tmpDir, F11988, F2997, F5994 } from './helpers.ts';

test('mixed 119.88/59.94/29.97 montage: exact length, A/V sync within 1 frame, sources unchanged', async () => {
  const dir = tmpDir('montage');
  const mk = async (n: string, fps: typeof F5994, w: number, h: number, phase: number): Promise<AssetInfo> => {
    const p = await makeClip({ out: path.join(dir, n), fps, durationS: 4, width: w, height: h, pattern: 'sync', audio: 'sync', syncPhaseS: phase });
    return { id: n, path: p, durationMs: 4000, width: w, height: h, fps, hasAudio: true, codec: 'h264' };
  };
  const list = [await mk('a60.mp4', F5994, 480, 270, 0.5005), await mk('b120.mp4', F11988, 320, 180, 0.2002), await mk('c30.mp4', F2997, 640, 360, 0.7007)];
  const assets = new Map(list.map((a) => [a.id, a]));
  const before = await Promise.all(list.map((a) => fullSha256(a.path)));
  const s = newSequence('p', 's');
  addItem(s, 'a60.mp4', 123, 2345);
  addItem(s, 'b120.mp4', 999, 3210);
  addItem(s, 'c30.mp4', 0, 1500, 'mute');
  addItem(s, 'c30.mp4', 1500, 3600);
  const tl = buildTimeline(s, assets);
  for (const strategy of ['filter', 'segments'] as const) {
    const out = path.join(dir, `out.${strategy}.mp4`);
    const rep = await renderMontage(tl, out, { strategy, encode: { video: 'libx264', quality: 18, audioBitrate: '192k', hwDecode: false } });
    const c = await countStreams(out);
    assert.ok(Math.abs(c.videoFrames - rep.expected.frames) <= 1, `${strategy}: frames ${c.videoFrames} vs ${rep.expected.frames}`);
    assert.ok(Math.abs(c.audioDurationS - c.videoDurationS) <= frameToS(1, tl.format.fps) + 0.025, `${strategy}: A ${c.audioDurationS} V ${c.videoDurationS}`);
    const sync = await measureSync(out, tl.format.fps);
    assert.ok(sync.pairs.length >= 4, `pairs ${sync.pairs.length}`);
    assert.ok(sync.maxAbsOffsetMs <= sync.frameMs, `${strategy}: max offset ${sync.maxAbsOffsetMs} ms`);
    assert.equal(sync.unmatchedBeeps.length, 0);
    assert.equal(sync.unmatchedFlashes.length, 1, 'exactly the flash in the muted segment has no beep');
  }
  assert.deepEqual(await Promise.all(list.map((a) => fullSha256(a.path))), before);
  await assert.rejects(renderMontage(tl, list[0]!.path), /overwrite a source/);
});
