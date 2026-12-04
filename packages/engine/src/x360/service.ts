/**
 * 360° workflow (PoC 6): tracking of a manually chosen target on a 2:1 equirect clip and reframed
 * export through FFmpeg v360 (reset_rot=1, absolute per-frame commands). Results are stored
 * non-destructively in the project (settings.reframe[assetId]).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { decodeFrames } from './ffio.ts';
import { SphericalTracker, type TrackResult } from './tracker.ts';
import { followPath } from './smooth.ts';
import { buildV360Commands, type V360Key } from './v360.ts';
import { wrapDeg } from './sphere.ts';
import { ffmpegBin, type HwEncoder } from '../service/probe.ts';
import { videoEncoder } from '../render/montage.ts';

export interface ReframeKey { t: number; yaw: number; pitch: number; roll?: number; hfov: number }
export interface Correction { t: number; yaw: number; pitch: number }

export interface ReframeState {
  mode: 'manual' | 'follow';
  keyframes: ReframeKey[];
  target?: { t: number; yaw: number; pitch: number; sizeDeg: number };
  corrections: Correction[];
  track?: { t: number; yaw: number; pitch: number; conf: number; state: string }[];
  smoothing: 'oneEuro' | 'spring';
  hfov: number;
  pitchOffset: number;
}

export const DEFAULT_REFRAME: ReframeState = { mode: 'manual', keyframes: [{ t: 0, yaw: 0, pitch: 0, hfov: 90 }], corrections: [], smoothing: 'oneEuro', hfov: 90, pitchOffset: 0 };

/** Track the target through the clip (analysis at reduced resolution). */
export async function trackTarget(file: string, opts: { fps: number; target: NonNullable<ReframeState['target']>; corrections: Correction[]; analysisWidth?: number; onProgress?: (p: number) => void; signal?: AbortSignal; durationMs?: number }): Promise<TrackResult[]> {
  const W = opts.analysisWidth ?? 1920;
  const H = W / 2;
  const tracker = new SphericalTracker();
  const out: TrackResult[] = [];
  const startFrame = Math.max(0, Math.round((opts.target.t / 1000) * opts.fps));
  const corr = [...opts.corrections].sort((a, b) => a.t - b.t);
  let ci = 0;
  let i = 0;
  const total = opts.durationMs ? Math.round((opts.durationMs / 1000) * opts.fps) : 0;
  for await (const data of decodeFrames(file, { width: W, height: H, pixFmt: 'gray', vf: `scale=${W}:${H}` })) {
    if (opts.signal?.aborted) throw new Error('cancelled');
    const t = (i / opts.fps) * 1000;
    const frame = { width: W, height: H, channels: 1 as const, data };
    if (i < startFrame) { i++; continue; }
    let r: TrackResult;
    if (i === startFrame) r = tracker.init(frame, t, opts.target.yaw, opts.target.pitch, opts.target.sizeDeg);
    else if (ci < corr.length && t >= corr[ci]!.t) { r = tracker.correct(frame, t, corr[ci]!.yaw, corr[ci]!.pitch); ci++; }
    else r = tracker.update(frame, t);
    out.push(r);
    i++;
    if (total && i % 15 === 0) opts.onProgress?.(Math.min(1, i / total));
  }
  return out;
}

/** Interpolated camera at time t (ms) from manual keyframes (shortest-path yaw). */
export function cameraAt(keys: ReframeKey[], t: number): ReframeKey {
  if (!keys.length) return { t, yaw: 0, pitch: 0, hfov: 90 };
  const k = [...keys].sort((a, b) => a.t - b.t);
  if (t <= k[0]!.t) return { ...k[0]!, t };
  if (t >= k[k.length - 1]!.t) return { ...k[k.length - 1]!, t };
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i]!;
    const b = k[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const f0 = (t - a.t) / Math.max(1, b.t - a.t);
      const f = f0 * f0 * (3 - 2 * f0); // smoothstep
      const dy = wrapDeg(b.yaw - a.yaw);
      return { t, yaw: wrapDeg(a.yaw + dy * f), pitch: a.pitch + (b.pitch - a.pitch) * f, roll: (a.roll ?? 0) + ((b.roll ?? 0) - (a.roll ?? 0)) * f, hfov: a.hfov + (b.hfov - a.hfov) * f };
    }
  }
  return { ...k[0]!, t };
}

/** Camera path for export: manual keyframes or smoothed follow-cam from the track. */
export function cameraPath(st: ReframeState, durationMs: number, fps: number): V360Key[] {
  const n = Math.max(1, Math.round((durationMs / 1000) * fps));
  if (st.mode === 'follow' && st.track?.length) {
    const p = followPath(st.track.map((x) => ({ t: x.t, yaw: x.yaw, pitch: x.pitch, state: x.state })), { mode: st.smoothing, pitchOffset: st.pitchOffset });
    const out: V360Key[] = [];
    for (let i = 0; i < n; i++) {
      const t = (i / fps) * 1000;
      let j = 0;
      while (j + 1 < st.track.length && st.track[j + 1]!.t <= t) j++;
      const y = p[j] ?? p[p.length - 1]!;
      out.push({ t: t / 1000, yaw: y.yaw, pitch: y.pitch, hfov: st.hfov });
    }
    return out;
  }
  const out: V360Key[] = [];
  for (let i = 0; i < n; i++) {
    const c = cameraAt(st.keyframes, (i / fps) * 1000);
    out.push({ t: i / fps, yaw: c.yaw, pitch: c.pitch, roll: c.roll, hfov: c.hfov });
  }
  return out;
}

/** Export reframed flat video (16:9 or 9:16) via v360 + sendcmd (reset_rot=1). */
export async function exportReframe(file: string, st: ReframeState, o: { width: number; height: number; fps: number; durationMs: number; out: string; hw: HwEncoder; onProgress?: (p: number) => void; signal?: AbortSignal }): Promise<string> {
  const keys = cameraPath(st, o.durationMs, o.fps);
  const vfov = (h: number) => (2 * Math.atan(Math.tan((h * Math.PI) / 360) * (o.height / o.width)) * 180) / Math.PI;
  const cmdFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alpenstudio-v360-')), 'cmds.txt');
  fs.writeFileSync(cmdFile, buildV360Commands(keys.map((k) => ({ ...k, vfov: vfov(k.hfov ?? st.hfov) }))));
  const k0 = keys[0]!;
  const esc = cmdFile.replace(/\\/g, '/').replace(/:/g, '\\:');
  const vf = `sendcmd=f='${esc}',v360=e:flat:w=${o.width}:h=${o.height}:yaw=${k0.yaw}:pitch=${k0.pitch}:h_fov=${k0.hfov ?? st.hfov}:v_fov=${vfov(k0.hfov ?? st.hfov)}:interp=cubic:reset_rot=1,format=yuv420p`;
  const args = ['-hide_banner', '-nostats', '-progress', 'pipe:1', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', vf,
    ...videoEncoder({ codec: 'hevc', hw: o.hw, quality: 'fast' }, o.width), '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', o.out];
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpegBin(), args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-3000); });
    p.stdout.on('data', (d: Buffer) => { const m = /out_time_us=(\d+)/.exec(d.toString()); if (m) o.onProgress?.(Math.min(0.999, Number(m[1]) / 1000 / o.durationMs)); });
    o.signal?.addEventListener('abort', () => p.kill('SIGKILL'), { once: true });
    p.on('close', (c) => (o.signal?.aborted ? reject(new Error('cancelled')) : c === 0 ? resolve() : reject(new Error(`ffmpeg v360 ${c}: ${err.split('\n').slice(-3).join(' | ')}`))));
  });
  return o.out;
}
