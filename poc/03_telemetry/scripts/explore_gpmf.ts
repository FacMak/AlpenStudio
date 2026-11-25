// Exploration helper: list MP4 tracks and GPMF key inventory of a file (read-only).
import { parseMp4, readTrackSamples } from '../src/mp4.ts';
import { parseKlv, type Klv } from '../src/gpmf/klv.ts';

const path = process.argv[2]!;
const t0 = performance.now();
const info = parseMp4(path);
console.log('mp4 parse ms', (performance.now() - t0).toFixed(1), 'creation', info.creationTime?.toISOString());
for (const t of info.tracks) {
  console.log(`track ${t.trackId} ${t.handler} ${t.format} ts=${t.timescale} n=${t.samples.length}`);
}
console.log('udta', info.udta.map((u) => `${u.type}:${u.data.length}`).join(' '));
const g = info.tracks.find((t) => t.format === 'gpmd');
if (g) {
  const payloads = readTrackSamples(path, g);
  console.log('gpmd bytes', payloads.reduce((a, b) => a + b.length, 0), 'first dts', g.samples[0]!.dts, 'dur', g.samples[0]!.duration);
  const inv = new Map<string, number>();
  const walk = (ks: Klv[], p: string) => {
    for (const k of ks) {
      const key = `${p}/${k.key}(${k.type === '\0' ? 'N' : k.type},${k.structSize})`;
      if (k.children) walk(k.children, p + '/' + k.key);
      else inv.set(key, (inv.get(key) ?? 0) + k.repeat);
    }
  };
  for (const pl of payloads) walk(parseKlv(pl), '');
  for (const [k, v] of inv) console.log(k, v);
  // print first payload sticky strings
  const first = parseKlv(payloads[0]!);
  for (const d of first) for (const c of d.children ?? []) {
    if (c.type === 'c') console.log('DEVC', c.key, c.data.toString('latin1'));
    for (const s of c.children ?? []) if (['STNM', 'SIUN', 'UNIT', 'TYPE', 'ORIN', 'GPSU'].includes(s.key)) console.log('  ', s.key, JSON.stringify(s.data.toString('latin1')));
  }
}
const gp = info.udta.find((u) => u.type === 'GPMF');
if (gp) for (const k of parseKlv(gp.data)) console.log('udta.GPMF', k.key, k.type, k.structSize, k.repeat, k.type === 'c' ? k.data.toString('latin1') : k.data.subarray(0, 16).toString('hex'));
