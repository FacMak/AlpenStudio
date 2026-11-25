import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyName, detectLayout, roleOf } from '../src/detect.ts';

test('GoPro modern naming: chapters, codec, LRV/THM grouping', () => {
  const a = classifyName('GX010257.MP4');
  const b = classifyName('GX020257.MP4');
  assert.equal(a.cls, 'gopro_video');
  assert.equal(a.codecHint, 'hevc');
  assert.equal(a.chapter, 1);
  assert.equal(b.chapter, 2);
  assert.equal(a.groupKey, b.groupKey);
  assert.equal(classifyName('GH010001.MP4').codecHint, 'avc');
  assert.equal(classifyName('GL010257.LRV').groupKey, a.groupKey);
  assert.equal(roleOf(classifyName('GL010257.LRV').cls), 'low_res');
  assert.equal(roleOf(classifyName('GX010257.THM').cls), 'thumbnail');
  assert.equal(classifyName('gx010257.mp4').cls, 'gopro_video'); // case-insensitive
});

test('GoPro legacy naming: GOPR = chapter 1, GP01 = chapter 2', () => {
  assert.deepEqual([classifyName('GOPR0103.MP4').chapter, classifyName('GP010103.MP4').chapter], [1, 2]);
  assert.equal(classifyName('GOPR0103.MP4').groupKey, classifyName('GP010103.MP4').groupKey);
  assert.equal(classifyName('GOPR0104.JPG').cls, 'gopro_photo');
});

test('Insta360 raw, LRV and Studio export', () => {
  const v = classifyName('VID_20261125_101500_00_001.insv');
  const l = classifyName('LRV_20261125_101500_01_001.lrv');
  assert.equal(v.cls, 'insta360_video');
  assert.equal(l.cls, 'insta360_lrv');
  assert.equal(v.groupKey, l.groupKey);
  assert.equal(v.nameTime, '2026-11-25T10:15:00');
  assert.equal(classifyName('VID_20261125_101500_00_001(1).mp4').cls, 'video');
});

test('telemetry, generic and junk', () => {
  for (const [n, c] of [['a.fit', 'fit'], ['a.slopes', 'slopes'], ['a.kmz', 'kmz'], ['a.gpx', 'gpx'], ['x.geojson', 'geojson'],
    ['ZOOM0001.WAV', 'audio'], ['logo.svg', 'graphic'], ['f.otf', 'font'], ['Thumbs.db', 'ignore'], ['._GX010001.MP4', 'ignore'],
    ['Get_started_with_GoPro.url', 'ignore'], ['x.xyz', 'unknown']] as const) assert.equal(classifyName(n).cls, c, n);
});

test('layout detection', () => {
  assert.equal(detectLayout(['DCIM', 'MISC'], ['100GOPRO']).kind, 'gopro');
  assert.equal(detectLayout(['DCIM'], ['Camera01']).kind, 'insta360');
  assert.equal(detectLayout(['GARMIN'], []).kind, 'garmin');
  assert.equal(detectLayout(['Stuff'], []).kind, 'generic');
});
