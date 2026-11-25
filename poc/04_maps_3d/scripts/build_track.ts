// Build a synthetic run track on a real OSM piste of a resort (default: skicircus).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESORTS } from '../src/resorts.ts';
import { TileCache } from '../src/tilecache.ts';
import { DemSampler, decodePng, tilesForBBox } from '../src/dem.ts';
import { SOURCES } from '../src/styles.ts';
import { findRunCandidates, buildRunTrack } from '../src/track.ts';
import type { FeatureCollection } from '../src/osm.ts';

const SAMPLE = 'F:/Telemyra/poc/sample_data/04_maps_3d';
const resortId = process.argv[2] ?? 'skicircus';
const resort = RESORTS.find((r) => r.id === resortId);
if (!resort) throw new Error('unknown resort');
const pistes = JSON.parse(readFileSync(join(SAMPLE, 'osm', `${resortId}.pistes.geojson`), 'utf8')) as FeatureCollection;
const lifts = JSON.parse(readFileSync(join(SAMPLE, 'osm', `${resortId}.lifts.geojson`), 'utf8')) as FeatureCollection;

const cache = new TileCache(join(SAMPLE, 'snapshot'));
cache.registerSource('terrarium', SOURCES.terrarium.tiles[0], SOURCES.terrarium.licence, SOURCES.terrarium.attribution);
const Z = 13;
const dem = new DemSampler(Z);
const tiles = tilesForBBox(resort.bbox, Z);
const t0 = performance.now();
await Promise.all(tiles.map(async (t) => {
  const url = SOURCES.terrarium.tiles[0].replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
  const r = await cache.get(url);
  if (r) dem.add(t.x, t.y, decodePng(r.body));
}));
cache.saveManifest();
console.log(`DEM z${Z}: ${tiles.length} tiles, ${(performance.now() - t0).toFixed(0)} ms`, cache.stats);

const elev = (lon: number, lat: number) => dem.elevation(lon, lat);
const cands = findRunCandidates(pistes.features, lifts.features, elev, 2000, 4500).filter((c) => ['intermediate', 'easy'].includes(String(c.feature.properties['difficulty'])) && (c.liftDistM ?? 1e9) < 250);
console.log('candidates:', cands.slice(0, 8).map((c) => `${c.feature.properties['name'] ?? c.feature.id} ${c.feature.properties['difficulty']} ${Math.round(c.lengthM)}m lift=${c.liftName}@${Math.round(c.liftDistM ?? -1)}m`));
const named = cands.filter((c) => c.feature.properties['name'] || c.feature.properties['ref']);
const pick = (named.length ? named : cands).sort((a, b) => b.lengthM - a.lengthM)[0];
if (!pick) throw new Error('no candidate run found');
const start = Date.UTC(2026, 1, 14, 9, 12, 0); // 14 Feb 2026 10:12 CET
const track = buildRunTrack(pick.feature, elev, start);
const p = track.points;
const durS = (p[p.length - 1].tMs - p[0].tMs) / 1000;
const summary = { resort: resortId, piste: track.meta?.piste, difficulty: track.meta?.difficulty, lift: pick.liftName, points: p.length, lengthM: Math.round(pick.lengthM), durationS: Math.round(durS), eleTop: p[0].ele, eleBottom: p[p.length - 1].ele, vmaxKmh: Math.round(Math.max(...p.map((x) => x.speed)) * 3.6) };
console.log(summary);
writeFileSync(join(SAMPLE, `${resortId}.run.json`), JSON.stringify({ ...track, meta: { ...track.meta, lift: pick.liftName, summary } }));
