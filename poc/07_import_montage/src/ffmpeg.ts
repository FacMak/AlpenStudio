/**
 * Thin, dependency-free wrappers around the ffmpeg / ffprobe CLIs.
 * Arguments are always passed as an argv array (no shell) -> no quoting/injection issues with
 * user file names such as "D:\x Ski bearbeitung\GX010257.MP4".
 */
import { spawn } from 'node:child_process';

export const FFMPEG = process.env.TELEMYRA_FFMPEG ?? 'ffmpeg';
export const FFPROBE = process.env.TELEMYRA_FFPROBE ?? 'ffprobe';

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  ms: number;
}

export interface RunOptions {
  /** called with ffmpeg `-progress pipe:2` key/value blocks (out_time_us etc.) */
  onProgress?: (kv: Record<string, string>) => void;
  signal?: AbortSignal;
  /** throw on non-zero exit (default true) */
  check?: boolean;
}

export function run(bin: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, signal: opts.signal });
    const out: Buffer[] = [];
    let err = '';
    let pending: Record<string, string> = {};
    let lineBuf = '';
    p.stdout.on('data', (b: Buffer) => out.push(b));
    p.stderr.on('data', (b: Buffer) => {
      const s = b.toString('utf8');
      err += s;
      if (err.length > 2_000_000) err = err.slice(-1_000_000);
      if (opts.onProgress) {
        lineBuf += s;
        let i: number;
        while ((i = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, i).trim();
          lineBuf = lineBuf.slice(i + 1);
          const m = /^([a-z_]+)=(.*)$/.exec(line);
          if (!m) continue;
          pending[m[1]!] = m[2]!;
          if (m[1] === 'progress') {
            opts.onProgress(pending);
            pending = {};
          }
        }
      }
    });
    p.on('error', reject);
    p.on('close', (code) => {
      const r: RunResult = { code: code ?? -1, stdout: Buffer.concat(out), stderr: err, ms: performance.now() - t0 };
      if ((opts.check ?? true) && r.code !== 0) {
        reject(new Error(`${bin} exited ${r.code}: ${args.join(' ')}\n${err.slice(-3000)}`));
      } else resolve(r);
    });
  });
}

export const ffmpeg = (args: string[], opts?: RunOptions) => run(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args], opts);

export interface Rational {
  num: number;
  den: number;
}

export function parseRational(s: string | undefined): Rational | null {
  if (!s) return null;
  const m = /^(\d+)\/(\d+)$/.exec(s);
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2]);
  return num > 0 && den > 0 ? { num, den } : null;
}

export const fpsValue = (r: Rational) => r.num / r.den;

export interface ProbeStream {
  index: number;
  codec_type: string;
  codec_name?: string;
  codec_tag_string?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  time_base?: string;
  sample_rate?: string;
  channels?: number;
  duration?: string;
  nb_frames?: string;
  tags?: Record<string, string>;
  side_data_list?: unknown[];
}

export interface ProbeResult {
  format: { filename: string; format_name: string; duration?: string; size?: string; bit_rate?: string; tags?: Record<string, string> };
  streams: ProbeStream[];
}

export async function ffprobe(file: string): Promise<ProbeResult> {
  const r = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  return JSON.parse(r.stdout.toString('utf8')) as ProbeResult;
}

/** Exact frame/sample-accurate stream durations by counting packets (slow-ish, reads index only). */
export async function countPackets(file: string, stream: 'v:0' | 'a:0'): Promise<{ packets: number; lastPtsTime: number; durationTime: number }> {
  const r = await run(FFPROBE, [
    '-v', 'error', '-select_streams', stream, '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', file,
  ]);
  const lines = r.stdout.toString('utf8').trim().split(/\r?\n/).filter(Boolean);
  let last = 0;
  let end = 0;
  for (const l of lines) {
    const [pts, dur] = l.split(',').map(Number);
    if (pts! >= last) last = pts!;
    end = Math.max(end, pts! + (dur || 0));
  }
  return { packets: lines.length, lastPtsTime: last, durationTime: end };
}
