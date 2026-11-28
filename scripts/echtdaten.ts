/**
 * Echtdaten-Lauf: sends all real camera/telemetry files through parser, lossless round-trip,
 * fallback ("GoPro verwenden") and sync/drift checks, writes a report and updates docs/STATUS.md.
 *
 *   npm run echtdaten                     # scans poc/sample_data/real/ (recursively)
 *   npm run echtdaten -- <dir|file> ...   # additional paths (read-only)
 *
 * Source files are only READ. Nothing is imported into a library.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanPaths } from '../packages/engine/src/service/scan.ts';
import { detectTelemetryFormat, parseTelemetryFile, sourceTimeRange, type TelemetryFormat } from '../packages/engine/src/service/telemetry.ts';
import { probe } from '../packages/engine/src/service/probe.ts';
import { writeTlmy, readTlmy, compareSources } from '../packages/engine/src/telemetry/store.ts';
import { resolveMetric } from '../packages/engine/src/telemetry/fallback.ts';
import { estimateSync, speedSeries } from '../packages/engine/src/telemetry/sync.ts';
import { getStream, type TelemetrySource, type SourceKind } from '../packages/engine/src/telemetry/model.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DROP = path.join(ROOT, 'poc', 'sample_data', 'real');
const extra = process.argv.slice(2).filter((a) => !a.startsWith('--'));
fs.mkdirSync(DROP, { recursive: true });
const items = scanPaths([DROP, ...extra]).filter((i) => i.kind === 'telemetry' || i.kind === 'video');
const at = new Date().toISOString();

interface FileResult {
  file: string; kind: string; ok: boolean; format?: TelemetryFormat; key?: string; device?: string; error?: string;
  streams?: number; samples?: number; positionRateHz?: number | null; invalidGpsShare?: number | null; hasGps9?: boolean;
  rawRecords?: number; events?: number; warnings?: string[]; range?: [string, string] | null; lossless?: boolean; parseMs?: number;
  video?: { w: number | null; h: number | null; fps: number | null; codec: string | null; projection: string; gpmf: boolean; seamFrame?: string };
}
const results: FileResult[] = [];
const sources: { src: TelemetrySource; file: string }[] = [];

for (const it of items) {
  const r: FileResult = { file: it.path, kind: it.kind, ok: false };
  try {
    let fmt = detectTelemetryFormat(it.path);
    if (it.kind === 'video') {
      const p = await probe(it.path);
      r.video = { w: p.width, h: p.height, fps: p.fpsNum && p.fpsDen ? p.fpsNum / p.fpsDen : null, codec: p.codec, projection: p.projection, gpmf: p.hasGpmf };
      if (p.projection === 'equirect_2to1') {
        // X6 2:1 export: render a reframed view centred exactly on the ±180° seam (same v360 path as the app export)
        const out = path.join(ROOT, 'docs', 'evidence', 'echtdaten', `seam-${path.basename(it.path)}.jpg`);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '1', '-i', it.path, '-frames:v', '1', '-vf', 'v360=e:flat:yaw=180:h_fov=90:v_fov=59:w=1280:h=720:interp=cubic', out]);
        r.video.seamFrame = path.relative(ROOT, out);
        r.key = 'x6';
      }
      if (!p.hasGpmf) { r.ok = true; results.push(r); continue; }
      fmt = 'gpmf';
    }
    if (!fmt) { r.error = 'kein unterstütztes Telemetrieformat'; results.push(r); continue; }
    const t0 = performance.now();
    const src = parseTelemetryFile(it.path, fmt);
    r.parseMs = Math.round(performance.now() - t0);
    const pos = getStream(src, 'position');
    let inval = 0;
    if (pos) for (let i = 0; i < pos.quality.length; i++) if (pos.quality[i] === 4) inval++;
    const back = readTlmy(writeTlmy(src, 'zstd'));
    const range = sourceTimeRange(src);
    Object.assign(r, {
      ok: true, format: fmt, device: [src.device.manufacturer, src.device.model, src.device.firmware].filter(Boolean).join(' ') || src.kind,
      streams: src.streams.length, samples: src.streams.reduce((a, s) => a + s.t.length, 0),
      positionRateHz: pos && Number.isFinite(pos.sampleRate) ? Math.round(pos.sampleRate * 100) / 100 : null,
      invalidGpsShare: pos ? Math.round((inval / Math.max(1, pos.t.length)) * 1000) / 1000 : null,
      hasGps9: src.streams.some((s) => /GPS9/.test(s.nativeKey)), rawRecords: src.raw.length, events: src.events.length,
      warnings: src.parser.warnings.slice(0, 5), range: range ? [new Date(range[0]).toISOString(), new Date(range[1]).toISOString()] : null,
      lossless: compareSources(src, back).equal,
    });
    r.key = fmt === 'gpmf' ? (r.hasGps9 ? 'gpmf-gps9' : 'gpmf') : fmt === 'kmz' ? 'kml' : fmt;
    if (!r.lossless) r.ok = false;
    sources.push({ src, file: it.path });
  } catch (e) {
    r.error = (e as Error).message;
  }
  results.push(r);
}

// ---- per day: fallback + sync/drift
const byDay = new Map<string, { src: TelemetrySource; file: string }[]>();
for (const s of sources) {
  const rg = sourceTimeRange(s.src);
  if (!rg) continue;
  const d = new Date(rg[0]).toISOString().slice(0, 10);
  byDay.set(d, [...(byDay.get(d) ?? []), s]);
}
const days: Record<string, unknown>[] = [];
for (const [day, list] of byDay) {
  const entry: Record<string, unknown> = { day, sources: list.map((x) => `${x.src.kind}: ${path.basename(x.file)}`) };
  if (list.length >= 2) {
    try {
      const fb = resolveMetric(list.map((x) => x.src), 'speed', ['gopro', 'garmin', 'slopes', 'gpx', 'kml', 'geojson'] as SourceKind[], { gridHz: 1, minNotifyMs: 3000 });
      entry.fallback = { ok: true, notifications: fb.notifications.map((n) => n.message), usage: fb.usage, pairs: fb.comparison.pairs.map((p) => ({ a: p.a, b: p.b, n: p.n, rms: Math.round(p.rms * 100) / 100, unit: p.unit })) };
    } catch (e) { entry.fallback = { ok: false, error: (e as Error).message }; }
    const ref = list.find((x) => x.src.kind === 'garmin') ?? list.find((x) => x.src.kind === 'slopes') ?? list[0]!;
    entry.sync = list.filter((x) => x !== ref).map((x) => {
      try {
        const a = speedSeries(ref.src);
        const b = speedSeries(x.src);
        if (!a || !b) return { target: path.basename(x.file), ok: false, error: 'keine Geschwindigkeit' };
        const s = estimateSync(a, b);
        return { ref: path.basename(ref.file), target: path.basename(x.file), ok: Number.isFinite(s.model.b), offsetMs: Math.round(s.model.b), driftPpm: Math.round(s.driftPpm * 10) / 10, residualRmsMs: Math.round(s.residualRmsMs), corr: Math.round(s.coarse.corr * 100) / 100 };
      } catch (e) { return { target: path.basename(x.file), ok: false, error: (e as Error).message }; }
    });
  }
  days.push(entry);
}

// ---- report
const evDir = path.join(ROOT, 'docs', 'evidence', 'echtdaten');
fs.mkdirSync(evDir, { recursive: true });
const report = { at, dropFolder: path.relative(ROOT, DROP), extraPaths: extra, files: results, days };
fs.writeFileSync(path.join(evDir, 'latest.json'), JSON.stringify(report, null, 1));

// ---- STATUS.md: replace ⟨rt:KEY⟩ markers' preceding test state and the generated block
const statusFile = path.join(ROOT, 'docs', 'STATUS.md');
if (fs.existsSync(statusFile)) {
  let md = fs.readFileSync(statusFile, 'utf8');
  const passed = new Set(results.filter((r) => r.ok && r.key).map((r) => r.key!));
  const syncOk = days.some((d) => Array.isArray(d.sync) && (d.sync as { ok: boolean }[]).some((s) => s.ok));
  const fbOk = days.some((d) => (d.fallback as { ok?: boolean } | undefined)?.ok);
  if (syncOk) passed.add('sync');
  if (fbOk) passed.add('fallback');
  md = md.replace(/(synthetisch|nicht|echt ✓ \([^)]*\)) ⟨rt:([a-z0-9-]+)⟩/g, (m, _s, key: string) => (passed.has(key) ? `echt ✓ (${at.slice(0, 10)}) ⟨rt:${key}⟩` : m));
  const rows = results.map((r) => `| ${path.basename(r.file)} | ${r.key ?? r.kind} | ${r.device ?? (r.video ? `${r.video.w}×${r.video.h} ${r.video.projection}` : '–')} | ${r.ok ? 'OK' : 'FEHLER'} | ${r.error ?? [r.samples ? `${r.samples} Samples` : '', r.invalidGpsShare !== null && r.invalidGpsShare !== undefined ? `GPS ungültig ${Math.round(r.invalidGpsShare * 100)} %` : '', r.lossless ? 'verlustfrei' : '', r.video?.seamFrame ?? ''].filter(Boolean).join(', ')} |`);
  const dayRows = days.map((d) => `| ${d.day} | ${(d.sources as string[]).length} | ${(d.fallback as { ok?: boolean } | undefined)?.ok ? `${((d.fallback as { notifications: string[] }).notifications.length)} Hinweis(e)` : '–'} | ${Array.isArray(d.sync) ? (d.sync as { target: string; offsetMs?: number; driftPpm?: number; residualRmsMs?: number; ok: boolean }[]).map((s) => s.ok ? `${s.target}: ${s.offsetMs} ms, ${s.driftPpm} ppm, Residuum ${s.residualRmsMs} ms` : `${s.target}: –`).join('; ') : '–'} |`);
  const block = [`<!-- ECHTDATEN:START (automatisch von npm run echtdaten, ${at}) -->`, '',
    results.length ? '| Datei | Typ | Gerät/Format | Ergebnis | Details |\n|---|---|---|---|---|\n' + rows.join('\n') : `_Keine Dateien in \`${path.relative(ROOT, DROP)}\` gefunden._`, '',
    days.length ? '| Tag (UTC) | Quellen | Fallback | Sync/Drift |\n|---|---|---|---|\n' + dayRows.join('\n') : '', '',
    'Vollständiger Bericht: `docs/evidence/echtdaten/latest.json`', '<!-- ECHTDATEN:END -->'].join('\n');
  md = md.replace(/<!-- ECHTDATEN:START[\s\S]*?<!-- ECHTDATEN:END -->/, block);
  fs.writeFileSync(statusFile, md);
}
const okN = results.filter((r) => r.ok).length;
console.log(`Echtdaten-Lauf: ${results.length} Dateien, ${okN} OK, ${results.length - okN} Fehler, ${days.length} Tag(e). Bericht: docs/evidence/echtdaten/latest.json`);
for (const r of results) console.log(`${r.ok ? 'OK    ' : 'FEHLER'} ${r.key ?? r.kind} ${path.basename(r.file)} ${r.error ?? ''}`);
process.exit(results.some((r) => !r.ok) ? 1 : 0);
