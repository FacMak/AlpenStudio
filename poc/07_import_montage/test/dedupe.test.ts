import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Deduper, partialHash, PARTIAL_BYTES } from '../src/dedupe.ts';
import { makeClip, remux } from '../src/synth.ts';
import { tmpDir, F5994 } from './helpers.ts';

const dir = tmpDir('dedupe');
const T = '2026-11-25T11:00:00.000000Z';
const A = path.join(dir, 'camA', 'GX010201.MP4');
const B = path.join(dir, 'camB', 'GX010201.MP4');
const BLACK_A = path.join(dir, 'camA', 'GX010202.MP4');
const BLACK_B = path.join(dir, 'camB', 'GX010202.MP4');

before(async () => {
  // multi-cam: identical name, start time, duration, resolution, fps, codec – different content
  await makeClip({ out: A, fps: F5994, durationS: 2, width: 320, height: 180, pattern: 'noise:1', creationTime: T });
  await makeClip({ out: B, fps: F5994, durationS: 2, width: 320, height: 180, pattern: 'noise:2', creationTime: T });
  // identical essence (lens cap) + different container metadata of equal length
  await makeClip({ out: BLACK_A, fps: F5994, durationS: 2, width: 320, height: 180, pattern: 'color=c=black', creationTime: T, metadata: { comment: 'cam A' } });
  await remux(BLACK_A, BLACK_B, { comment: 'cam B' });
});

const facts = (p: string, durationMs = 2002) => ({ path: p, name: path.basename(p), size: fs.statSync(p).size, durationMs, creationTag: T });

test('simultaneous multi-cam clips are never duplicates (0 false positives)', async () => {
  const d = new Deduper(null);
  for (const p of [A, BLACK_A]) {
    const f = facts(p);
    assert.equal((await d.check(f)).verdict, 'new');
    d.accept(f);
  }
  const hb = await d.check(facts(B), { essence: true });
  assert.notEqual(hb.verdict, 'duplicate');
  assert.equal(fs.statSync(BLACK_A).size, fs.statSync(BLACK_B).size, 'precondition: same byte size');
  const hk = await d.check(facts(BLACK_B), { essence: true });
  assert.equal(hk.verdict, 'same_essence', 'identical packets are reported …');
  assert.notEqual(hk.verdict, 'duplicate', '… but never as duplicate');
});

test('same size + same head/tail but different middle -> stage 3 distinct', async () => {
  const big = path.join(dir, 'big.bin');
  const buf = Buffer.alloc(3 * PARTIAL_BYTES + 17, 7);
  fs.writeFileSync(big, buf);
  buf[Math.floor(buf.length / 2)] = 8;
  const big2 = path.join(dir, 'big2.bin');
  fs.writeFileSync(big2, buf);
  assert.equal(partialHash(big), partialHash(big2));
  const d = new Deduper(null);
  const f1 = facts(big);
  await d.check(f1);
  d.accept(f1);
  const h = await d.check(facts(big2));
  assert.equal(h.verdict, 'distinct_candidate');
  assert.equal(h.stage, 3);
});

test('re-imported file and renamed byte copy are duplicates', async () => {
  const d = new Deduper(null);
  const f = facts(A);
  await d.check(f);
  d.accept(f);
  const ren = path.join(dir, 'renamed_run.mp4');
  fs.copyFileSync(A, ren);
  const h1 = await d.check(facts(ren));
  assert.equal(h1.verdict, 'duplicate');
  assert.equal(h1.stage, 3);
  assert.equal((await d.check(facts(A))).verdict, 'duplicate');
});
