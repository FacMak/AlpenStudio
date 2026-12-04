/**
 * Render queue executor. Job kinds (preset.kind):
 *  - montage       linear sequence → MP4 (HEVC/H.264 via NVENC, VideoToolbox or x264/x265), source quality by default
 *  - widget-alpha  widget set over a time range → ProRes 4444 / PNG sequence with alpha
 *  - montage+widgets  montage with burnt-in widget overlay
 *  - map           3D map run animation (video or alpha)  [delegated to the map renderer window]
 * The AI worker is paused (VRAM released) for the duration of every final render (PoC 2).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Engine, RenderExecutor, RenderJobDto } from '@alpenstudio/engine/service/engine.ts';
import { ffmpegBin, toolchainStatus, type HwEncoder } from '@alpenstudio/engine/service/probe.ts';
import { buildMontageArgs, type MontageClip } from '@alpenstudio/engine/render/montage.ts';
import { renderWidgetJob, pipeFrames, widgetDefsFor, providerFor, renderFrameRGBA, sequenceTimeMapper, ScriptHost, type WidgetJobPreset } from '@alpenstudio/engine/render/widgetRender.ts';
import { verifyAlpha } from '@alpenstudio/engine/render/verify.ts';
import { exportReframe, type ReframeState } from '@alpenstudio/engine/x360/service.ts';

export interface AiPauser { pauseForRender(): Promise<void>; resumeAfterRender(): void }
export interface MapJobRunner { (engine: Engine, job: RenderJobDto, out: string, onProgress: (p: number) => void, signal: AbortSignal): Promise<string> }

let mapRunner: MapJobRunner | null = null;
export function setMapJobRunner(r: MapJobRunner): void { mapRunner = r; }

function outputDir(): string {
  const f = (globalThis as { alpenstudioRenderDir?: () => string }).alpenstudioRenderDir;
  const d = f ? f() : path.join(process.cwd(), 'renders');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Runs with the hardware encoder; if that fails (not cancelled), once more with the software encoder (logged). */
async function withSoftwareFallback<T>(hw: HwEncoder, run: (hw: HwEncoder) => Promise<T>, log: (m: string) => void): Promise<T> {
  try {
    return await run(hw);
  } catch (e) {
    if (!hw || (e as Error).message === 'cancelled') throw e;
    log(`Hardware-Encoder (${hw}) fehlgeschlagen – neuer Versuch mit Software-Encoder: ${(e as Error).message.slice(0, 200)}`);
    return run(null);
  }
}

function safeName(s: string): string {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80);
}

export function createRenderExecutor(opts: { ai: AiPauser; onLog: (m: string) => void }): RenderExecutor {
  const procs = new Map<string, { child?: ChildProcess; abort: AbortController }>();
  let hwEnc: HwEncoder | undefined;

  return {
    cancel(jobId) {
      const p = procs.get(jobId);
      p?.abort.abort();
      p?.child?.kill('SIGKILL');
    },
    async run(engine, job, onProgress) {
      if (hwEnc === undefined) hwEnc = (await toolchainStatus()).hwEncoder;
      const abort = new AbortController();
      procs.set(job.id, { abort });
      const preset = job.preset as Record<string, unknown>;
      const kind = (preset.kind as string) ?? 'montage';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const project = engine.getProject(job.projectId);
      const base = safeName(`${project.name}_${kind}_${stamp}`);
      if (preset.pauseAi !== false) await opts.ai.pauseForRender();
      try {
        if (kind === 'montage' || kind === 'montage+widgets') {
          if (!job.sequenceId) throw new Error('Montage-Job ohne Sequenz');
          const seq = engine.getSequence(job.sequenceId);
          if (!seq.items.length) throw new Error('Sequenz ist leer');
          const fmt = engine.sequenceFormat(seq.id);
          const clips: MontageClip[] = seq.items.map((it) => {
            const m = engine.getMedia(it.assetId);
            if (!m.online) throw new Error(`Original offline: ${m.name}`);
            return { file: engine.mediaAbsPath(it.assetId), inMs: it.inMs, outMs: it.outMs, mute: it.audio === 'mute', hasAudio: m.hasAudio };
          });
          const out = path.join(outputDir(), `${base}.mp4`);
          const codec = (preset.codec as string) ?? 'hevc';
          const W = ((preset.width as number) ?? fmt.width);
          const H = ((preset.height as number) ?? fmt.height);
          const fpsNum = (preset.fpsNum as number) ?? fmt.fpsNum;
          const fpsDen = (preset.fpsDen as number) ?? fmt.fpsDen;
          const withWidgets = kind === 'montage+widgets';
          const ow = W - (W % 2);
          const oh = H - (H % 2);
          const montageArgs = (hw: HwEncoder) => buildMontageArgs(clips, {
            width: W, height: H, fpsNum, fpsDen,
            codec: codec === 'h264' ? 'h264' : 'hevc', hw, quality: (preset.quality as 'fast' | 'quality') ?? 'fast',
            overlay: withWidgets ? { width: ow, height: oh, x: 0, y: 0 } : undefined,
          }, out);
          if (!withWidgets) {
            await withSoftwareFallback(hwEnc, async (hw) => {
              const { args, durationMs } = montageArgs(hw);
              await runFfmpeg(args, durationMs, onProgress, (c) => { procs.get(job.id)!.child = c; }, abort.signal);
            }, opts.onLog);
            return out;
          }
          const { durationMs } = montageArgs(null);
          // Burn-in: one RGBA overlay frame per output frame, time-mapped through clip capture time + sync.
          const defs = widgetDefsFor(engine, job.projectId, { widgetSetId: preset.widgetSetId as string | undefined, widgetIds: preset.widgetIds as string[] | undefined });
          if (!defs.length) throw new Error('Keine Widgets für die Montage');
          const prov = providerFor(engine, job.projectId);
          const mapT = sequenceTimeMapper(engine, seq.id);
          const frames = Math.round((durationMs / 1000) * fpsNum / fpsDen);
          const empty = Buffer.alloc(ow * oh * 4);
          const scripts = await ScriptHost.prepare(defs);
          await withSoftwareFallback(hwEnc, (hw) => pipeFrames(['-hide_banner', '-loglevel', 'error', ...montageArgs(hw).args], frames, (i) => {
            const tOut = (i * fpsDen * 1000) / fpsNum;
            const utc = mapT(tOut);
            return utc === null ? empty : renderFrameRGBA(defs, ow, oh, prov, utc, tOut / 1000, scripts);
          }, onProgress, abort.signal), opts.onLog);
          return out;
        }
        if (kind === 'widget-alpha') {
          const p = preset as unknown as WidgetJobPreset;
          const fmtName = p.format ?? 'prores4444';
          const out = path.join(outputDir(), fmtName === 'png' ? base : `${base}.mov`);
          await renderWidgetJob(engine, job.projectId, p, out, onProgress, abort.signal);
          if (fmtName !== 'png') {
            const v = await verifyAlpha(out);
            if (!v.hasAlpha) throw new Error(`Alpha-Prüfung fehlgeschlagen: ${v.pixFmt}`);
          }
          return out;
        }
        if (kind === 'reframe') {
          const assetId = preset.assetId as string;
          const m = engine.getMedia(assetId);
          const st = preset.state as ReframeState;
          const portrait = preset.aspect === '9:16';
          const W = (preset.width as number) ?? (portrait ? 1080 : 1920);
          const H = (preset.height as number) ?? (portrait ? 1920 : 1080);
          const fps = m.fpsNum && m.fpsDen ? m.fpsNum / m.fpsDen : 30;
          const out = path.join(outputDir(), `${base}_${portrait ? '9x16' : '16x9'}.mp4`);
          return await withSoftwareFallback(hwEnc, (hw) => exportReframe(engine.mediaAbsPath(assetId), st, { width: W, height: H, fps, durationMs: m.durationMs ?? 0, out, hw, onProgress, signal: abort.signal }), opts.onLog);
        }
        if (kind === 'map') {
          if (!mapRunner) throw new Error('Karten-Renderer nicht verfügbar');
          const alpha = preset.alpha === true;
          const out = path.join(outputDir(), `${base}${alpha ? '_alpha.mov' : '.mp4'}`);
          return await mapRunner(engine, job, out, onProgress, abort.signal);
        }
        throw new Error(`Unbekannter Render-Typ ${kind}`);
      } finally {
        procs.delete(job.id);
        if (preset.pauseAi !== false) opts.ai.resumeAfterRender();
      }
    },
  };
}

export function runFfmpeg(args: string[], durationMs: number, onProgress: (p: number) => void, onSpawn: (c: ChildProcess) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(), ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { windowsHide: true });
    onSpawn(p);
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-6000); });
    p.stdout.on('data', (d: Buffer) => {
      const m = /out_time_us=(\d+)/.exec(d.toString());
      if (m && durationMs > 0) onProgress(Math.min(0.999, Number(m[1]) / 1000 / durationMs));
    });
    p.on('close', (code) => {
      if (signal?.aborted) return reject(new Error('cancelled'));
      code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err.split('\n').filter(Boolean).slice(-3).join(' | ')}`));
    });
  });
}
