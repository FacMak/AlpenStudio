// Real-data check: import a real GoPro clip (source is only read) into a temp library and inspect telemetry.
// usage: node scripts/real-clip-check.ts <clip.mp4> <new-library-parent-dir>
import fs from 'node:fs';
import { Engine } from '../packages/engine/src/service/engine.ts';

const [clip, dir] = process.argv.slice(2) as [string, string];
const st0 = fs.statSync(clip);
const e = new Engine();
e.createLibrary(dir, 'RealCheck');
const t0 = Date.now();
const res = await e.importPaths([clip]);
const importS = (Date.now() - t0) / 1000;
const m = e.listMedia()[0]!;
const src = e.listTelemetrySources()[0];
const day = e.createSkiday({ localDate: new Date(m.capturedUtcMs!).toISOString().slice(0, 10), title: 'Real' });
let fb: unknown = null;
try { fb = e.resolveProjectMetric(day.projectIds[0]!, 'speed').notifications.map((n) => n.message); } catch (err) { fb = (err as Error).message; }
const st1 = fs.statSync(clip);
console.log(JSON.stringify({
  imported: res.imported.length, errors: res.errors, importS, MBps: Math.round(st0.size / 1e6 / importS),
  media: { name: m.name, w: m.width, h: m.height, fps: m.fpsNum! / m.fpsDen!, durS: m.durationMs! / 1000, codec: m.codec, timeSource: m.timeSource, captured: new Date(m.capturedUtcMs!).toISOString(), device: m.device },
  telemetry: src && { format: src.format, device: src.device, streams: src.streams.length, position: src.streams.find((s) => s.key === 'position'), warnings: src.warnings.slice(0, 3) },
  fallback: fb, sourceUnchanged: st0.size === st1.size && st0.mtimeMs === st1.mtimeMs,
}, null, 1));
e.closeLibrary();
