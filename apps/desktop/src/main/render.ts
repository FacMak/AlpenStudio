/**
 * Render queue executor. Job kinds (preset.kind):
 *  - montage       linear sequence → MP4 (HEVC/H.264 NVENC or x264), source quality by default
 *  - widget-alpha  widget set over a time range → ProRes 4444 / PNG sequence with alpha
 *  - montage+widgets  montage with burnt-in widget overlay
 *  - map           3D map run animation (video or alpha)  [delegated to the map renderer window]
 * The AI worker is paused (VRAM released) for the duration of every final render (PoC 2).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Engine, RenderExecutor, RenderJobDto } from '@telemyra/engine/service/engine.ts';
import { ffmpegBin, toolchainStatus } from '@telemyra/engine/service/probe.ts';
import { buildMontageArgs, type MontageClip } from '@telemyra/engine/render/montage.ts';
import { renderWidgetJob, type WidgetJobPreset } from '@telemyra/engine/render/widgetRender.ts';
import { verifyAlpha } from '@telemyra/engine/render/verify.ts';

export interface AiPauser { pauseForRender(): Promise<void>; resumeAfterRender(): void }
export interface MapJobRunner { (engine: Engine, job: RenderJobDto, out: string, onProgress: (p: number) => void, signal: AbortSignal): Promise<string> }

let mapRunner: MapJobRunner | null = null;
export function setMapJobRunner(r: MapJobRunner): void { mapRunner = r; }

function outputDir(): string {
  const f = (globalThis as { telemyraRenderDir?: () => string }).telemyraRenderDir;
  const d = f ? f() : path.join(process.cwd(), 'renders');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function safeName(s: string): string {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80);
}

export function createRenderExecutor(opts: { ai: AiPauser; onLog: (m: string) => void }): RenderExecutor {
  const procs = new Map<string, { child?: ChildProcess; abort: AbortController }>();
  let nvenc: boolean | null = null;

  return {
    cancel(jobId) {
      const p = procs.get(jobId);
      p?.abort.abort();
      p?.child?.kill('SIGKILL');
    },
    async run(engine, job, onProgress) {
      if (nvenc === null) nvenc = (await toolchainStatus()).nvenc;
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
          const { args, durationMs } = buildMontageArgs(clips, {
            width: (preset.width as number) ?? fmt.width, height: (preset.height as number) ?? fmt.height,
            fpsNum: (preset.fpsNum as number) ?? fmt.fpsNum, fpsDen: (preset.fpsDen as number) ?? fmt.fpsDen,
            codec: codec === 'h264' ? 'h264' : 'hevc', nvenc: nvenc!, quality: (preset.quality as 'fast' | 'quality') ?? 'fast',
            overlay: kind === 'montage+widgets' ? await widgetOverlayFor(engine, job, seq) : undefined,
          }, out);
          await runFfmpeg(args, durationMs, onProgress, (c) => { procs.get(job.id)!.child = c; }, abort.signal);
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

async function widgetOverlayFor(engine: Engine, job: RenderJobDto, seq: { id: string }): Promise<{ widgetSetId: string } | undefined> {
  const preset = job.preset as Record<string, unknown>;
  return preset.widgetSetId ? { widgetSetId: preset.widgetSetId as string } : undefined;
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
