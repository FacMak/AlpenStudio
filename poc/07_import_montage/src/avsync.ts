/**
 * Output verification: exact frame/sample counts and A/V sync measured from the rendered file
 * (decoded with ffmpeg exactly like a player would, honouring edit lists / AAC priming).
 * Sync clips (synth.ts 'sync') carry a white flash and a 1 kHz beep that start at the same
 * instant; in the output every flash onset must have a beep onset within ±1 output frame.
 */
import { run, FFMPEG, FFPROBE, parseRational, type Rational } from './ffmpeg.ts';

export interface StreamCounts {
  videoFrames: number;
  fps: Rational | null;
  videoDurationS: number;
  audioSamples: number;
  sampleRate: number;
  audioDurationS: number;
}

export async function countStreams(file: string): Promise<StreamCounts> {
  const v = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames,avg_frame_rate,r_frame_rate', '-of', 'json', file]);
  const vs = (JSON.parse(v.stdout.toString()) as { streams: { nb_read_frames: string; avg_frame_rate: string; r_frame_rate: string }[] }).streams[0]!;
  const fps = parseRational(vs.r_frame_rate) ?? parseRational(vs.avg_frame_rate);
  const pcm = await decodeAudioMono(file, 48000);
  const frames = Number(vs.nb_read_frames);
  return {
    videoFrames: frames, fps, videoDurationS: fps ? (frames * fps.den) / fps.num : NaN,
    audioSamples: pcm.length, sampleRate: 48000, audioDurationS: pcm.length / 48000,
  };
}

export async function decodeAudioMono(file: string, rate: number): Promise<Float32Array> {
  const r = await run(FFMPEG, ['-hide_banner', '-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-']);
  const b = r.stdout;
  return new Float32Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 4));
}

/** mean luma per frame (8x8 gray thumbnails) */
export async function frameLuma(file: string): Promise<number[]> {
  const r = await run(FFMPEG, ['-hide_banner', '-v', 'error', '-i', file, '-map', '0:v:0', '-vf', 'scale=8:8:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']);
  const out: number[] = [];
  for (let o = 0; o + 64 <= r.stdout.length; o += 64) {
    let s = 0;
    for (let i = 0; i < 64; i++) s += r.stdout[o + i]!;
    out.push(s / 64);
  }
  return out;
}

export function flashOnsets(luma: number[], thr = 128): number[] {
  const on: number[] = [];
  for (let i = 0; i < luma.length; i++) if (luma[i]! > thr && (i === 0 || luma[i - 1]! <= thr)) on.push(i);
  return on;
}

/** beep onsets in samples: first |x|>thr after >= minGap samples of near-silence */
export function beepOnsets(pcm: Float32Array, thr = 0.2, minGapS = 0.2, rate = 48000): number[] {
  const on: number[] = [];
  let lastLoud = -Infinity;
  const gap = minGapS * rate;
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]!) > thr) {
      if (i - lastLoud > gap) {
        // refine to the zero crossing / start of the sine burst: walk back while |x| rising from 0
        let j = i;
        while (j > 0 && Math.abs(pcm[j - 1]!) > 1e-3 && i - j < 48) j--;
        on.push(j);
      }
      lastLoud = i;
    }
  }
  return on;
}

export interface SyncReport {
  flashes: number;
  beeps: number;
  pairs: { flashS: number; beepS: number; offsetMs: number }[];
  maxAbsOffsetMs: number;
  meanOffsetMs: number;
  frameMs: number;
  unmatchedFlashes: number[];
  unmatchedBeeps: number[];
}

export async function measureSync(file: string, fps: Rational): Promise<SyncReport> {
  const luma = await frameLuma(file);
  const pcm = await decodeAudioMono(file, 48000);
  const fl = flashOnsets(luma).map((f) => (f * fps.den) / fps.num);
  const bp = beepOnsets(pcm).map((s) => s / 48000);
  const frameS = fps.den / fps.num;
  const pairs: SyncReport['pairs'] = [];
  const usedB = new Set<number>();
  const unmatchedFlashes: number[] = [];
  for (const f of fl) {
    let best = -1;
    let bd = Infinity;
    bp.forEach((b, i) => { const d = Math.abs(b - f); if (d < bd) { bd = d; best = i; } });
    if (best >= 0 && bd <= 3 * frameS) {
      usedB.add(best);
      pairs.push({ flashS: f, beepS: bp[best]!, offsetMs: (bp[best]! - f) * 1000 });
    } else unmatchedFlashes.push(f);
  }
  const offs = pairs.map((p) => p.offsetMs);
  return {
    flashes: fl.length, beeps: bp.length, pairs,
    maxAbsOffsetMs: offs.length ? Math.max(...offs.map(Math.abs)) : NaN,
    meanOffsetMs: offs.length ? offs.reduce((a, b) => a + b, 0) / offs.length : NaN,
    frameMs: frameS * 1000,
    unmatchedFlashes,
    unmatchedBeeps: bp.filter((_, i) => !usedB.has(i)),
  };
}

/**
 * Expected flash times in the output: source flashes at phase + k*period inside each segment's
 * [srcIn, srcIn+srcDur) mapped to the segment's output start. Used to detect dropped/shifted
 * segments, not only A/V offset.
 */
export function expectedFlashes(segs: { srcInS: number; outStartS: number; outDurS: number; phaseS: number | null; muted: boolean }[], periodS: number): number[] {
  const out: number[] = [];
  for (const s of segs) {
    if (s.phaseS == null) continue;
    for (let t = s.phaseS; t < s.srcInS + s.outDurS + 1e-9; t += periodS) {
      if (t + 1e-9 >= s.srcInS) out.push(s.outStartS + (t - s.srcInS));
    }
  }
  return out;
}
