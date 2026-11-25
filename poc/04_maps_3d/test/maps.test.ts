import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { overpassToGeoJSON, overpassQuery, normalizeDifficulty } from '../src/osm.ts';
import { angleDiff, keyframeCamera, followCamera, sampleTrack, runStats } from '../src/camera.ts';
import type { Track } from '../src/camera.ts';
import { buildStyle, STYLE_IDS, attributionFor } from '../src/styles.ts';
import { TileCache, urlToRelPath } from '../src/tilecache.ts';
import { decodePng, terrariumElevation, lonLatToTile, tileToLonLat } from '../src/dem.ts';
import { ffmpegArgs } from '../src/exporter.ts';
import { parseOpenMeteo } from '../src/weather.ts';
import { frameToTrackMs } from '../src/scene.ts';
import type { RenderJob } from '../src/scene.ts';
import { resample } from '../src/track.ts';

const track: Track = {
  points: Array.from({ length: 50 }, (_, i) => ({ tMs: 1_000_000 + i * 1000, lat: 47.39 + i * 1e-4, lon: 12.64 + Math.sin(i / 5) * 1e-4, ele: 2000 - i * 5, speed: 10 + i * 0.1 })),
};

test('overpass -> GeoJSON keeps whitelisted tags, drops invalid geometry', () => {
  const json = {
    elements: [
      { type: 'way', id: 1, tags: { 'piste:type': 'downhill', 'piste:difficulty': 'intermediate', name: 'A', evil: '<script>' }, geometry: [{ lat: 47, lon: 12 }, { lat: 47.001, lon: 12.001 }] },
      { type: 'way', id: 2, tags: { aerialway: 'chair_lift', name: 'L' }, geometry: [{ lat: 47, lon: 12 }, { lat: 47.01, lon: 12 }] },
      { type: 'way', id: 3, tags: { 'piste:type': 'downhill' }, geometry: [{ lat: 'x', lon: 12 }, { lat: 47, lon: 12 }] },
      { type: 'relation', id: 9, tags: { 'piste:type': 'downhill', 'piste:difficulty': 'weird' }, members: [{ type: 'way', ref: 1, role: '', geometry: [] }, { type: 'way', ref: 7, role: '', geometry: [{ lat: 47, lon: 12 }, { lat: 47.002, lon: 12 }] }] },
    ],
  };
  const { pistes, lifts } = overpassToGeoJSON(json as any);
  assert.equal(pistes.features.length, 2);
  assert.equal(lifts.features.length, 1);
  assert.equal(pistes.features[0].properties['evil'], undefined);
  assert.equal(pistes.features[1].properties['difficulty'], 'unknown');
  assert.equal(normalizeDifficulty('expert'), 'expert');
  assert.match(overpassQuery([1, 2, 3, 4]), /\(1,2,3,4\)/);
});

test('camera: angleDiff shortest path and keyframe bearing wraps through 0', () => {
  assert.equal(angleDiff(350, 10), 20);
  assert.equal(angleDiff(10, 350), -20);
  const c = keyframeCamera([{ tMs: 0, center: [0, 0], zoom: 10, bearing: 350, pitch: 0, ease: 'linear' }, { tMs: 1000, center: [1, 1], zoom: 12, bearing: 10, pitch: 60, ease: 'linear' }], 500);
  assert.ok(Math.abs(c.bearing - 0) < 1e-9 || Math.abs(c.bearing - 360) < 1e-9);
  assert.equal(c.zoom, 11);
  assert.equal(c.pitch, 30);
});

test('camera: follow camera is a pure function of t (order independent)', () => {
  const o = { zoom: 15, pitch: 60 };
  const a = followCamera(track, 1_020_500, o);
  followCamera(track, 1_040_000, o);
  const b = followCamera(track, 1_020_500, o);
  assert.deepEqual(a, b);
  const s = sampleTrack(track, 1_000_500);
  assert.ok(Math.abs(s.ele - 1997.5) < 1e-9);
  const st = runStats(track, 1_010_000);
  assert.equal(st.dropM, 50);
  assert.ok(st.distanceM > 100);
});

test('styles: five styles, alpha style has no background/basemap, no symbol layers', () => {
  const route = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[12, 47], [12.1, 47.1]] } };
  const empty = { type: 'FeatureCollection', features: [] };
  assert.equal(STYLE_IDS.length, 5);
  for (const s of STYLE_IDS) {
    const st = buildStyle({ style: s, mode: 'full', exaggeration: 1.5, pistes: empty, lifts: empty, route }) as any;
    assert.equal(st.terrain.exaggeration, 1.5);
    assert.ok(st.layers.some((l: any) => l.type === 'hillshade'));
    assert.ok(!st.layers.some((l: any) => l.type === 'symbol'));
    assert.ok(attributionFor(s).some((a) => a.includes('OpenStreetMap')));
  }
  const alpha = buildStyle({ style: 'topo-light', mode: 'alpha', exaggeration: 1.5, pistes: empty, lifts: empty, route }) as any;
  assert.ok(!alpha.layers.some((l: any) => l.type === 'background' || l.type === 'raster' || l.type === 'hillshade'));
  assert.ok(alpha.sources['dem-terrain']);
});

test('tile cache: path mapping rejects foreign hosts / traversal; offline never fetches', async () => {
  assert.equal(urlToRelPath('https://evil.example.com/a.png'), null);
  assert.equal(urlToRelPath('http://s3.amazonaws.com/a.png'), null);
  assert.equal(urlToRelPath('https://s3.amazonaws.com/a/%2e%2e/%2e%2e/b.png'), 'tiles/s3.amazonaws.com/b.png'); // WHATWG URL resolves dot-segments -> stays inside host dir
  assert.equal(urlToRelPath('https://s3.amazonaws.com/a/b%5c..%5cc.png'), null);
  assert.equal(urlToRelPath('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/1/2/3.png'), 'tiles/s3.amazonaws.com/elevation-tiles-prod/terrarium/1/2/3.png');
  const dir = mkdtempSync(join(tmpdir(), 'tlmy-cache-'));
  try {
    let calls = 0;
    const fetcher = async () => { calls++; return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }); };
    const c = new TileCache(dir, { fetcher });
    const url = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/1/2/3.png';
    assert.equal((await c.get(url))?.status, 'fetched');
    assert.equal((await c.get(url))?.status, 'hit');
    c.saveManifest();
    const off = new TileCache(dir, { offline: true, fetcher });
    assert.equal((await off.get(url))?.status, 'hit');
    assert.equal(await off.get(url.replace('/3.png', '/4.png')), null);
    assert.equal(calls, 1);
    assert.equal(off.stats.offlineMisses, 1);
    assert.deepEqual(off.verify(), { ok: 1, bad: [], missing: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function makePng(w: number, h: number, rgb: number[]): Uint8Array {
  const raw: number[] = [];
  for (let y = 0; y < h; y++) { raw.push(y % 2 ? 1 : 0); for (let x = 0; x < w; x++) raw.push(...rgb.map((v) => (y % 2 && x > 0 ? 0 : v))); }
  const chunk = (type: string, data: Uint8Array) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); Buffer.from(data).copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(raw))), chunk('IEND', new Uint8Array())]);
}

test('dem: PNG decode (filter 0 + Sub) and terrarium elevation', () => {
  const png = decodePng(makePng(4, 2, [128, 100, 0]));
  assert.equal(png.width, 4);
  for (let x = 0; x < 4; x++) assert.deepEqual([...png.data.subarray(x * 3, x * 3 + 3)], [128, 100, 0]);
  for (let x = 0; x < 4; x++) assert.deepEqual([...png.data.subarray(12 + x * 3, 12 + x * 3 + 3)], [128, 100, 0]); // Sub filter row
  assert.equal(terrariumElevation(128, 100, 0), 100);
  const t = lonLatToTile(12.64, 47.39, 13);
  const ll = tileToLonLat(t.x, t.y, 13);
  assert.ok(Math.abs(ll[0] - 12.64) < 1e-9 && Math.abs(ll[1] - 47.39) < 1e-9);
});

test('exporter: alpha outputs use ProRes 4444 + RGBA PNG, never DNxHR', () => {
  const a = ffmpegArgs({ width: 1920, height: 1080, fps: 30, outDir: 'o', base: 'x', outputs: ['prores4444', 'png'] }).join(' ');
  assert.match(a, /prores_aw -profile:v 4 -pix_fmt yuva444p10le/);
  assert.match(a, /-c:v png -pix_fmt rgba/);
  assert.doesNotMatch(a, /dnxhd/);
});

test('weather: parse marks data as modelled and tolerates junk', () => {
  const w = parseOpenMeteo({ elevation: 2000, hourly: { time: ['2026-02-14T10:00'], temperature_2m: [-3], snowfall: ['x'], weather_code: [71] } }, 'u', 47, 12);
  assert.equal(w.provenance, 'modelliert');
  assert.equal(w.hourly[0].snowfallCm, null);
  assert.throws(() => parseOpenMeteo({}, 'u', 0, 0));
});

test('scene: frame -> track time is exact integer math', () => {
  const j = { fps: 30, speedup: 6, trackOffsetMs: 10_000 } as RenderJob;
  assert.equal(frameToTrackMs(j, track, 30), 1_000_000 + 10_000 + 6000);
  assert.ok(resample([[12, 47], [12.01, 47]], 5).length > 100);
});
