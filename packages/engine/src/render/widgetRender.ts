/**
 * Widget rendering in Node (@napi-rs/canvas, PoC 2: getImageData, never canvas.data()).
 *  - renderWidgetJob: widget set over a UTC range → ProRes 4444 (prores_aw, alpha) or PNG sequence
 *  - OverlayFeeder: per-frame RGBA overlay for montage+widgets, time-mapped through clip sync
 * Frame time t_i = i * den / num seconds → identical widget state at any fps (FPS-independent).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';
import type { Engine } from '../service/engine.ts';
import { ffmpegBin } from '../service/probe.ts';
import { drawWidgetSet, type Ctx } from '../widgets/draw.ts';
import { TelemetryDataProvider } from '../widgets/data.ts';
import type { WidgetDefinition } from '../widgets/model.ts';
import { ScriptHost } from '../widgets/sandbox.ts';
export { ScriptHost };
import type { SourceKind } from '../telemetry/model.ts';

export interface WidgetJobPreset {
  kind: 'widget-alpha';
  widgetSetId?: string;
  widgetIds?: string[];
  startUtcMs: number;
  endUtcMs: number;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  format?: 'prores4444' | 'png';
}

export function widgetDefsFor(engine: Engine, projectId: string, p: { widgetSetId?: string; widgetIds?: string[] }): WidgetDefinition[] {
  if (p.widgetIds?.length) return p.widgetIds.map((id) => engine.getWidget(id).definition as unknown as WidgetDefinition);
  if (p.widgetSetId) {
    const set = engine.listWidgetSets(projectId).find((s) => s.id === p.widgetSetId);
    if (!set) throw new Error('Widget-Set nicht gefunden');
    return set.items.map((i) => engine.getWidget(i.widgetId).definition as unknown as WidgetDefinition);
  }
  return engine.listWidgets(projectId).filter((w) => w.projectId === projectId).map((w) => w.definition as unknown as WidgetDefinition);
}

export function providerFor(engine: Engine, projectId: string): TelemetryDataProvider {
  const p = engine.getProject(projectId);
  const pref = (p.settings.telemetryPreference as SourceKind[] | undefined) ?? ['gopro', 'garmin', 'slopes'];
  return new TelemetryDataProvider(p.telemetrySourceIds.map((id) => engine.loadSource(id)), [...pref, 'gpx', 'kml', 'geojson'] as SourceKind[]);
}

export function renderFrameRGBA(defs: WidgetDefinition[], W: number, H: number, prov: TelemetryDataProvider, tUtcMs: number, tSec: number, scripts?: ScriptHost): Buffer {
  const c = createCanvas(W, H);
  const ctx = c.getContext('2d');
  drawWidgetSet(ctx as unknown as Ctx, defs, W, H, { ...prov.at(tUtcMs, tSec), scripts });
  return Buffer.from(ctx.getImageData(0, 0, W, H).data.buffer);
}

export function renderFramePNG(defs: WidgetDefinition[], W: number, H: number, prov: TelemetryDataProvider, tUtcMs: number, tSec: number, scripts?: ScriptHost): Buffer {
  const c = createCanvas(W, H);
  drawWidgetSet(c.getContext('2d') as unknown as Ctx, defs, W, H, { ...prov.at(tUtcMs, tSec), scripts });
  return c.toBuffer('image/png');
}

export async function renderWidgetJob(engine: Engine, projectId: string, p: WidgetJobPreset, out: string, onProgress: (p: number) => void, signal: AbortSignal): Promise<string> {
  const defs = widgetDefsFor(engine, projectId, p);
  if (!defs.length) throw new Error('Keine Widgets ausgewählt');
  const prov = providerFor(engine, projectId);
  const scripts = await ScriptHost.prepare(defs);
  const W = p.width - (p.width % 2);
  const H = p.height - (p.height % 2);
  const frames = Math.max(1, Math.floor(((p.endUtcMs - p.startUtcMs) / 1000) * p.fpsNum / p.fpsDen));
  if (p.format === 'png') {
    fs.mkdirSync(out, { recursive: true });
    for (let i = 0; i < frames; i++) {
      if (signal.aborted) throw new Error('cancelled');
      const tSec = (i * p.fpsDen) / p.fpsNum;
      fs.writeFileSync(path.join(out, `frame_${String(i).padStart(6, '0')}.png`), renderFramePNG(defs, W, H, prov, p.startUtcMs + tSec * 1000, tSec, scripts));
      if (i % 10 === 0) onProgress(i / frames);
    }
    return out;
  }
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', `${p.fpsNum}/${p.fpsDen}`, '-i', 'pipe:0',
    '-c:v', 'prores_aw', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0', out];
  await pipeFrames(args, frames, (i) => {
    const tSec = (i * p.fpsDen) / p.fpsNum;
    return renderFrameRGBA(defs, W, H, prov, p.startUtcMs + tSec * 1000, tSec, scripts);
  }, onProgress, signal);
  return out;
}

export function pipeFrames(args: string[], frames: number, frame: (i: number) => Buffer, onProgress: (p: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin(), args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    let failed = false;
    proc.on('close', (code) => {
      if (signal.aborted) return reject(new Error('cancelled'));
      if (failed) return;
      code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err.trim().split('\n').slice(-2).join(' | ')}`));
    });
    proc.stdin.on('error', () => { /* reported via close */ });
    const onAbort = () => proc.kill('SIGKILL');
    signal.addEventListener('abort', onAbort, { once: true });
    let i = 0;
    const pump = () => {
      while (i < frames) {
        if (signal.aborted) return;
        let buf: Buffer;
        try { buf = frame(i); } catch (e) { failed = true; proc.kill('SIGKILL'); reject(e as Error); return; }
        i++;
        if (i % 15 === 0) onProgress(i / frames);
        if (!proc.stdin.write(buf)) { proc.stdin.once('drain', pump); return; }
      }
      proc.stdin.end();
    };
    pump();
  });
}

/** Maps sequence output time → (clip, absolute UTC time) using capture time + saved sync offset. */
export function sequenceTimeMapper(engine: Engine, sequenceId: string): (outMs: number) => number | null {
  const seq = engine.getSequence(sequenceId);
  const sync = new Map(engine.listSync(seq.projectId).map((s) => [s.assetId, s]));
  const segs: { start: number; end: number; inMs: number; captured: number | null; offset: number; drift: number }[] = [];
  let acc = 0;
  for (const it of seq.items) {
    const m = engine.getMedia(it.assetId);
    const s = sync.get(it.assetId);
    segs.push({ start: acc, end: acc + (it.outMs - it.inMs), inMs: it.inMs, captured: m.capturedUtcMs, offset: s?.offsetMs ?? 0, drift: s?.driftPpm ?? 0 });
    acc += it.outMs - it.inMs;
  }
  return (outMs: number) => {
    const s = segs.find((x) => outMs >= x.start && outMs < x.end) ?? segs[segs.length - 1];
    if (!s || s.captured === null) return null;
    const local = s.inMs + (outMs - s.start);
    return s.captured + s.offset + local * (1 + s.drift * 1e-6);
  };
}
