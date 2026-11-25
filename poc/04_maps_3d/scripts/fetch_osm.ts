// Fetch pistes + lifts per resort from Overpass (1 query per resort, cached on disk).
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESORTS } from '../src/resorts.ts';
import { overpassQuery, overpassToGeoJSON, countBy, lineLength } from '../src/osm.ts';
import type { FeatureCollection } from '../src/osm.ts';

const OUT = process.env.TLMY_SAMPLE_OSM ?? 'F:/Telemyra/poc/sample_data/04_maps_3d/osm';
mkdirSync(OUT, { recursive: true });
const ENDPOINT = 'https://overpass-api.de/api/interpreter';
const summary: Record<string, unknown> = {};
for (const r of RESORTS) {
  const rawPath = join(OUT, `${r.id}.overpass.json`);
  let raw: string;
  if (existsSync(rawPath)) raw = readFileSync(rawPath, 'utf8');
  else {
    const t0 = performance.now();
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'TelemyraPoC/0.1 (private non-commercial test)' },
      body: 'data=' + encodeURIComponent(overpassQuery(r.bbox)),
    });
    if (!res.ok) throw new Error(`Overpass ${r.id}: HTTP ${res.status}`);
    raw = await res.text();
    if (raw.length > 50_000_000) throw new Error('response too large');
    writeFileSync(rawPath, raw);
    console.log(`${r.id}: fetched ${raw.length} bytes in ${(performance.now() - t0).toFixed(0)} ms`);
    await new Promise((ok) => setTimeout(ok, 5000)); // politeness gap
  }
  const { pistes, lifts } = overpassToGeoJSON(JSON.parse(raw));
  const meta = { source: 'OpenStreetMap via Overpass API', licence: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', bbox: r.bbox, convertedAt: new Date().toISOString() };
  writeFileSync(join(OUT, `${r.id}.pistes.geojson`), JSON.stringify({ ...pistes, meta }));
  writeFileSync(join(OUT, `${r.id}.lifts.geojson`), JSON.stringify({ ...lifts, meta }));
  const km = (fc: FeatureCollection) => Math.round(fc.features.reduce((s, f) => s + lineLength(f.geometry.coordinates), 0) / 100) / 10;
  summary[r.id] = {
    pistes: pistes.features.length,
    pisteKm: km(pistes),
    named: pistes.features.filter((f) => f.properties['name'] || f.properties['piste:name'] || f.properties['ref']).length,
    byDifficulty: countBy(pistes, 'difficulty'),
    lifts: lifts.features.length,
    liftKm: km(lifts),
    byLiftType: countBy(lifts, 'aerialway'),
  };
}
console.log(JSON.stringify(summary, null, 1));
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
