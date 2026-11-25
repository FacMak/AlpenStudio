// Post-run report: snapshot integrity, online-vs-offline frame hash comparison, ffprobe of exports.
import { readFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { TileCache } from '../src/tilecache.ts';

const SAMPLE = 'F:/Telemyra/poc/sample_data/04_maps_3d';
const RES = 'F:/Telemyra/poc/04_maps_3d/results';
const out: Record<string, unknown> = {};

const cache = new TileCache(join(SAMPLE, 'snapshot'), { offline: true });
const byHost: Record<string, { files: number; mb: number }> = {};
for (const e of Object.values(cache.manifest.entries)) {
  const h = e.path.split('/').slice(1, 4).join('/');
  byHost[h] ??= { files: 0, mb: 0 };
  byHost[h].files++;
  byHost[h].mb += e.bytes / 1e6;
}
for (const v of Object.values(byHost)) v.mb = Math.round(v.mb * 10) / 10;
const t0 = performance.now();
const ver = cache.verify();
out.snapshot = { totals: cache.totals(), byLayer: byHost, verify: { ok: ver.ok, bad: ver.bad.length, missing: ver.missing.length, ms: Math.round(performance.now() - t0) }, sources: Object.keys(cache.manifest.sources) };

const load = (id: string) => (existsSync(join(RES, `${id}.json`)) ? JSON.parse(readFileSync(join(RES, `${id}.json`), 'utf8')) : null);
const on = load('follow_topo-light'), off = load('follow_topo-light_offline');
if (on && off) {
  const keys = Object.keys(on.hashes);
  const equal = keys.filter((k) => on.hashes[k] === off.hashes[k]).length;
  out.onlineVsOffline = { frames: keys.length, identical: equal, offlineMisses: off.tiles.offlineMisses, blockedFetches: off.blockedNetworkFetches };
}

const probe = (f: string) => {
  try {
    return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,profile,pix_fmt,width,height,r_frame_rate,nb_frames,codec_tag_string:format=duration,size', '-of', 'json', f], { encoding: 'utf8' }));
  } catch (e) { return { error: String(e) }; }
};
const OUT = join(SAMPLE, 'out');
const probes: Record<string, unknown> = {};
for (const f of readdirSync(OUT)) {
  const p = join(OUT, f);
  if (statSync(p).isDirectory()) {
    const pngs = readdirSync(p).filter((x) => x.endsWith('.png'));
    const first = probe(join(p, pngs[0]));
    probes[f] = { files: pngs.length, mb: Math.round(pngs.reduce((s, x) => s + statSync(join(p, x)).size, 0) / 1e5) / 10, first: (first as any).streams?.[0] };
  } else if (/\.(mp4|mov)$/.test(f)) probes[f] = probe(p);
}
out.exports = probes;
// alpha sanity: alpha channel actually varies (transparent background + opaque marker) in ProRes
const mov = join(OUT, 'alpha_overlay.prores4444.mov');
if (existsSync(mov)) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', '6', '-i', mov, '-frames:v', '1', '-vf', 'alphaextract,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 });
  let zero = 0, full = 0, partial = 0;
  for (const b of raw) { if (b === 0) zero++; else if (b === 255) full++; else partial++; }
  out.alphaCheck = { pixels: raw.length, transparentPct: +((100 * zero) / raw.length).toFixed(2), opaquePct: +((100 * full) / raw.length).toFixed(2), partialPct: +((100 * partial) / raw.length).toFixed(2) };
}
writeFileSync(join(RES, 'report.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
