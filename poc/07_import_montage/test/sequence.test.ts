import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newSequence, addItem, moveItem, buildTimeline, msToFrame, type AssetInfo } from '../src/sequence.ts';
import { F11988, F2997, F5994 } from './helpers.ts';

const asset = (id: string, fps: { num: number; den: number }, w = 1920, h = 1080, durationMs = 10000): AssetInfo =>
  ({ id, path: `/x/${id}.mp4`, durationMs, width: w, height: h, fps, hasAudio: true });

test('frame snapping on rational grids', () => {
  assert.equal(msToFrame(1000, F2997), 30); // 29.97 -> 29.97 frames, rounds to 30
  assert.equal(msToFrame(1001, F11988), 120);
  assert.equal(msToFrame(4321, F5994), 259);
});

test('format defaults to first clip, explicit override wins', () => {
  const s = newSequence('p', 's');
  const a = new Map([['a', asset('a', F11988, 3840, 2160)], ['b', asset('b', F2997, 640, 360)]]);
  addItem(s, 'a', 0, 1000);
  addItem(s, 'b', 0, 1000);
  let tl = buildTimeline(s, a);
  assert.deepEqual([tl.format.width, tl.format.height, tl.format.fps], [3840, 2160, F11988]);
  moveItem(s, 1, 0);
  tl = buildTimeline(s, a);
  assert.deepEqual([tl.format.width, tl.format.fps], [640, F2997]);
  s.width = 1920; s.height = 1080; s.fpsNum = 60000; s.fpsDen = 1001;
  tl = buildTimeline(s, a);
  assert.deepEqual([tl.format.width, tl.format.fps], [1920, F5994]);
});

test('total duration == sum of segments within 1 output frame; samples locked to frames', () => {
  const s = newSequence('p', 's');
  const a = new Map([['a', asset('a', F11988)], ['b', asset('b', F5994)], ['c', asset('c', F2997)]]);
  const cuts: [string, number, number][] = [['b', 1234, 4321], ['a', 500, 3700], ['c', 0, 3000], ['a', 4000, 6100], ['c', 1500, 5555], ['a', 7, 15]];
  for (const [id, i, o] of cuts) addItem(s, id, i, o, id === 'c' ? 'mute' : 'original');
  const tl = buildTimeline(s, a);
  const sumSrc = tl.segments.reduce((x, g) => x + g.srcDurS, 0);
  const fps = tl.format.fps.num / tl.format.fps.den;
  assert.ok(Math.abs(tl.totalS - sumSrc) <= 0.5 / fps + 1e-9, `${tl.totalS} vs ${sumSrc}`);
  assert.equal(tl.segments.reduce((x, g) => x + g.outFrames, 0), tl.totalFrames);
  assert.equal(tl.segments.reduce((x, g) => x + g.outSamples, 0), tl.totalSamples);
  // cumulative sample position is always the exact rounding of the cumulative frame position
  for (const g of tl.segments) {
    const exact = ((g.outStartFrame + g.outFrames) * tl.format.fps.den * 48000) / tl.format.fps.num;
    assert.ok(Math.abs(g.outStartSample + g.outSamples - exact) <= 0.5);
  }
  assert.ok(tl.segments.filter((g) => g.muted).length === 2);
});

test('out beyond clip end is clamped with a warning; tiny segment skipped', () => {
  const s = newSequence('p', 's');
  const a = new Map([['a', asset('a', F5994, 1920, 1080, 2000)], ['b', asset('b', F11988)]]);
  addItem(s, 'a', 1000, 5000);
  addItem(s, 'b', 0, 4); // 4 ms ≈ 0.5 frame at 119.88 -> snaps to 0..0 -> empty
  const tl = buildTimeline(s, a);
  assert.equal(tl.segments.length, 1);
  assert.equal(tl.warnings.length, 2);
  assert.ok(Math.abs(tl.totalS - 1.001) < 0.02);
});

test('fractional ms are rounded (schema stores INTEGER ms)', () => {
  const s = newSequence('p', 's');
  const it = addItem(s, 'a', 4000.3, 6100.6);
  assert.deepEqual([it.inMs, it.outMs], [4000, 6101]);
  assert.throws(() => addItem(s, 'a', 10, 10));
});
