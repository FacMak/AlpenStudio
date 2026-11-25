// Plausibility check of the real GoPro GPS5 track (positions vs. reported speed/fix). Read-only.
import { parseGoProMp4 } from '../src/gpmf/decode.ts';
import { getStream } from '../src/model.ts';
import { derivedSpeed } from '../src/sync.ts';
import { haversine } from '../src/parsers/common.ts';

const s = parseGoProMp4(process.argv[2] ?? 'D:/x Ski bearbeitung/GX010257.MP4').source;
const p = getStream(s, 'position')!;
const pa = { ...p, quality: new Uint8Array(p.t.length) }; // ignore INVALID flags for this check
const d = derivedSpeed(pa, 1000);
const v = [...d.v].sort((a, b) => a - b);
let dist = 0;
for (let i = 1; i < p.t.length; i++) dist += haversine(p.values[(i - 1) * 3]!, p.values[(i - 1) * 3 + 1]!, p.values[i * 3]!, p.values[i * 3 + 1]!);
console.log('derived speed m/s p50', v[v.length >> 1]!.toFixed(2), 'p95', v[Math.floor(v.length * 0.95)]!.toFixed(2), 'max', v.at(-1)!.toFixed(2), 'path length m', dist.toFixed(0));
console.log('altitude profile', [0, 300, 600, 900, 1200, 1500, 1800].map((i) => `${((p.t[i]! - p.t[0]!) / 1000).toFixed(0)}s:${p.values[i * 3 + 2]!.toFixed(0)}m`).join(' '));
console.log('GPS5 speed2d max', Math.max(...getStream(s, 'speed')!.values), 'speed3d max', Math.max(...getStream(s, 'speed3d')!.values));
