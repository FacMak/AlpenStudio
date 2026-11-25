// Fetch modelled historical weather for the run date at both resorts (Open-Meteo archive API).
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openMeteoArchiveUrl, parseOpenMeteo, weatherAt } from '../src/weather.ts';

const SAMPLE = 'F:/Telemyra/poc/sample_data/04_maps_3d';
mkdirSync(join(SAMPLE, 'weather'), { recursive: true });
for (const id of ['skicircus', 'sportwelt']) {
  const run = JSON.parse(readFileSync(join(SAMPLE, `${id}.run.json`), 'utf8'));
  const p0 = run.points[0];
  const date = new Date(p0.tMs).toISOString().slice(0, 10);
  const url = openMeteoArchiveUrl(p0.lat, p0.lon, date);
  const t0 = performance.now();
  const res = await fetch(url, { headers: { 'User-Agent': 'TelemyraPoC/0.1 (private non-commercial test)' } });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const snap = parseOpenMeteo(await res.json(), url, p0.lat, p0.lon);
  writeFileSync(join(SAMPLE, 'weather', `${id}.weather.json`), JSON.stringify(snap, null, 1));
  const at = weatherAt(snap, p0.tMs);
  console.log(id, `${(performance.now() - t0).toFixed(0)} ms`, `model elev ${snap.modelElevationM} m vs track ${p0.ele} m`, at);
}
