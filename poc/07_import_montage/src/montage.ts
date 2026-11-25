/**
 * Montage renderer: Timeline -> FFmpeg command(s). Two strategies:
 *
 *  'filter'   one ffmpeg process; every segment is an input with accurate input seek
 *             (-ss/-t before -i), normalised by fps/scale/pad + exact frame trim, audio resampled,
 *             padded and trimmed to EXACTLY the segment's sample count, then concat filter.
 *             Simple, single encode – but all inputs/decoders are open at once (N x 4K HEVC decoders).
 *  'segments' one ffmpeg per segment -> intermediate MKV (final video codec + PCM audio, exact
 *             frame/sample counts), then concat demuxer with -c:v copy and a single AAC encode of
 *             the whole audio (no per-segment AAC priming gaps). Bounded memory, resumable,
 *             parallelisable; preferred for long sequences.
 *
 * Source files are opened read-only by ffmpeg; nothing is ever written next to them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, type RunOptions } from './ffmpeg.ts';
import type { Segment, Timeline } from './sequence.ts';

export interface EncodeSettings {
  video: 'h264_nvenc' | 'hevc_nvenc' | 'libx264';
  /** constant quality (nvenc -cq / x264 -crf) */
  quality: number;
  audioBitrate: string;
  /** use NVDEC for decoding (frames are downloaded to system memory for the CPU filters) */
  hwDecode: boolean;
}

export const DEFAULT_ENCODE: EncodeSettings = { video: 'h264_nvenc', quality: 20, audioBitrate: '192k', hwDecode: true };

const r = (n: number) => n.toFixed(6);

function videoEncArgs(e: EncodeSettings, fpsStr: string): string[] {
  const gop = ['-g', '120'];
  if (e.video === 'libx264') return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(e.quality), ...gop, '-pix_fmt', 'yuv420p', '-r', fpsStr];
  return ['-c:v', e.video, '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String(e.quality), '-b:v', '0', ...gop, '-pix_fmt', 'yuv420p', '-r', fpsStr];
}

function inputArgs(s: Segment, e: EncodeSettings): string[] {
  const a: string[] = [];
  if (e.hwDecode && (s.asset.codec === 'hevc' || s.asset.codec === 'h264')) a.push('-hwaccel', 'cuda');
  // read a little more than needed; the exact cut is done by trim (end_frame) after fps conversion
  const extra = 2 * (s.asset.fps.den / s.asset.fps.num);
  a.push('-ss', r(s.srcInS), '-t', r(s.srcDurS + extra), '-i', s.asset.path);
  return a;
}

function segFilters(s: Segment, tl: Timeline, vin: string, ain: string | null, vout: string, aout: string): string[] {
  const f = tl.format;
  const fpsStr = `${f.fps.num}/${f.fps.den}`;
  const v = `[${vin}]fps=${fpsStr}:round=near,scale=${f.width}:${f.height}:force_original_aspect_ratio=decrease:flags=bicubic,` +
    `pad=${f.width}:${f.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p,trim=end_frame=${s.outFrames},setpts=PTS-STARTPTS[${vout}]`;
  const a = s.muted || !ain
    ? `anullsrc=r=${f.sampleRate}:cl=stereo,atrim=end_sample=${s.outSamples},asetpts=PTS-STARTPTS[${aout}]`
    : `[${ain}]aresample=${f.sampleRate}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end_sample=${s.outSamples},asetpts=PTS-STARTPTS[${aout}]`;
  return [v, a];
}

/** Build the single-process ffmpeg argv ('filter' strategy). */
export function buildFilterCommand(tl: Timeline, out: string, e: EncodeSettings = DEFAULT_ENCODE): string[] {
  const args: string[] = [];
  const fl: string[] = [];
  tl.segments.forEach((s, i) => {
    args.push(...inputArgs(s, e));
    fl.push(...segFilters(s, tl, `${i}:v:0`, s.asset.hasAudio ? `${i}:a:0` : null, `v${i}`, `a${i}`));
  });
  fl.push(`${tl.segments.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${tl.segments.length}:v=1:a=1[vout][aout]`);
  const fpsStr = `${tl.format.fps.num}/${tl.format.fps.den}`;
  args.push('-filter_complex', fl.join(';'), '-map', '[vout]', '-map', '[aout]',
    ...videoEncArgs(e, fpsStr), '-c:a', 'aac', '-b:a', e.audioBitrate, '-ar', String(tl.format.sampleRate),
    '-movflags', '+faststart', '-progress', 'pipe:2', '-stats_period', '0.5', out);
  return args;
}

export function buildSegmentCommand(tl: Timeline, s: Segment, out: string, e: EncodeSettings = DEFAULT_ENCODE): string[] {
  const fl = segFilters(s, tl, '0:v:0', s.asset.hasAudio ? '0:a:0' : null, 'v', 'a');
  const fpsStr = `${tl.format.fps.num}/${tl.format.fps.den}`;
  return [...inputArgs(s, e), '-filter_complex', fl.join(';'), '-map', '[v]', '-map', '[a]',
    ...videoEncArgs(e, fpsStr), '-c:a', 'pcm_s16le', '-ar', String(tl.format.sampleRate), '-f', 'matroska', out];
}

export interface RenderReport {
  strategy: 'filter' | 'segments';
  out: string;
  ms: number;
  commands: string[][];
  expected: { frames: number; samples: number; durationS: number };
}

export async function renderMontage(
  tl: Timeline, out: string,
  opts: { strategy?: 'filter' | 'segments'; encode?: EncodeSettings; workDir?: string; onProgress?: (pct: number) => void; signal?: AbortSignal } = {},
): Promise<RenderReport> {
  const strategy = opts.strategy ?? 'filter';
  const e = opts.encode ?? DEFAULT_ENCODE;
  if (!tl.segments.length) throw new Error('empty timeline');
  for (const s of tl.segments) {
    if (path.resolve(s.asset.path) === path.resolve(out)) throw new Error('output would overwrite a source file');
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const t0 = performance.now();
  const commands: string[][] = [];
  const prog = (doneS: number) => opts.onProgress?.(Math.min(100, (100 * doneS) / tl.totalS));
  const runOpts = (offsetS: number): RunOptions => ({
    signal: opts.signal,
    onProgress: (kv) => { const us = Number(kv.out_time_us); if (Number.isFinite(us)) prog(offsetS + us / 1e6); },
  });
  if (strategy === 'filter') {
    const args = buildFilterCommand(tl, out, e);
    commands.push(args);
    await ffmpeg(args, runOpts(0));
  } else {
    const work = opts.workDir ?? path.join(path.dirname(out), `.${path.basename(out)}.segments`);
    fs.mkdirSync(work, { recursive: true });
    const list: string[] = [];
    let off = 0;
    for (const s of tl.segments) {
      const segOut = path.join(work, `seg${String(s.index).padStart(4, '0')}.mkv`);
      const args = buildSegmentCommand(tl, s, segOut, e);
      commands.push(args);
      await ffmpeg(['-progress', 'pipe:2', ...args], runOpts(off));
      off += (s.outFrames * tl.format.fps.den) / tl.format.fps.num;
      list.push(`file '${segOut.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
    }
    const listFile = path.join(work, 'concat.txt');
    fs.writeFileSync(listFile, list.join('\n') + '\n');
    const args = ['-f', 'concat', '-safe', '0', '-i', listFile, '-map', '0:v', '-map', '0:a', '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', e.audioBitrate, '-movflags', '+faststart', out];
    commands.push(args);
    await ffmpeg(args);
    fs.rmSync(work, { recursive: true, force: true });
  }
  return {
    strategy, out, ms: performance.now() - t0, commands,
    expected: { frames: tl.totalFrames, samples: tl.totalSamples, durationS: tl.totalS },
  };
}
