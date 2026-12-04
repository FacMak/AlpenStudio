// Minimal FFmpeg raw-frame pipes (decode -> Node, Node -> encode).
import { spawn, type ChildProcess } from 'node:child_process';
import { ffmpegBin } from '../service/probe.ts';

export interface Encoder { write(frame: Uint8Array): Promise<void>; close(): Promise<void>; proc: ChildProcess }

export function openEncoder(args: { width: number; height: number; fps: number; pixFmt: string; out: string; codec: string[] }): Encoder {
  const proc = spawn(ffmpegBin(), ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', args.pixFmt, '-s', `${args.width}x${args.height}`, '-r', String(args.fps), '-i', '-',
    ...args.codec, args.out], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise<void>((res, rej) => proc.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exit ${c}`)))));
  return {
    proc,
    write(frame) {
      return new Promise((res, rej) => {
        const ok = proc.stdin!.write(frame, (e) => (e ? rej(e) : undefined));
        if (ok) res(); else proc.stdin!.once('drain', () => res());
      });
    },
    async close() { proc.stdin!.end(); await done; },
  };
}

/** Async iterator over raw decoded frames of fixed byte size. */
export async function* decodeFrames(input: string, opts: { width: number; height: number; pixFmt: 'gray' | 'rgb24'; pre?: string[]; vf?: string; maxFrames?: number }): AsyncGenerator<Uint8Array> {
  const bpp = opts.pixFmt === 'gray' ? 1 : 3;
  const size = opts.width * opts.height * bpp;
  const vf = opts.vf ? ['-vf', opts.vf] : [];
  const lim = opts.maxFrames ? ['-frames:v', String(opts.maxFrames)] : [];
  const proc = spawn(ffmpegBin(), ['-hide_banner', '-loglevel', 'error', ...(opts.pre ?? []), '-i', input, ...vf, ...lim,
    '-f', 'rawvideo', '-pix_fmt', opts.pixFmt, '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  // copy chunks into a preallocated frame (avoids O(n^2) Buffer.concat on 64 KiB pipe chunks)
  let frame = new Uint8Array(size), fill = 0;
  for await (const chunk of proc.stdout!) {
    let c = chunk as Buffer, off = 0;
    while (off < c.length) {
      const n = Math.min(size - fill, c.length - off);
      frame.set(c.subarray(off, off + n), fill);
      fill += n; off += n;
      if (fill === size) { yield frame; frame = new Uint8Array(size); fill = 0; }
    }
  }
}
