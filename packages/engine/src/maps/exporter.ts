/**
 * FFmpeg argument builders for piping raw RGBA frames (straight alpha) from the renderer.
 * One ffmpeg process per job, several outputs from the same stdin stream.
 */
import { join, isAbsolute } from 'node:path';
import type { HwEncoder } from '../service/probe.ts';

export type OutputKind = 'mp4' | 'prores4444' | 'png' | 'jpg-still' | 'none';

/** H.264 encoder for the map MP4: NVENC (Windows reference), VideoToolbox (Apple Silicon) or x264. */
export function mapVideoEncoder(hw: HwEncoder | undefined): string[] {
  if (hw === 'videotoolbox') return ['-c:v', 'h264_videotoolbox', '-q:v', '70', '-profile:v', 'high'];
  if (hw === 'nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0'];
  return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
}

/** @param o.hw hardware encoder; default 'nvenc' (behaviour before the macOS port) */
export function ffmpegArgs(o: { width: number; height: number; fps: number; outDir: string; base: string; outputs: OutputKind[]; stillName?: string; hw?: HwEncoder }): string[] {
  const a = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${o.width}x${o.height}`, '-framerate', String(o.fps), '-i', 'pipe:0'];
  for (const k of o.outputs) {
    switch (k) {
      case 'mp4':
        a.push('-map', '0', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...mapVideoEncoder(o.hw === undefined ? 'nvenc' : o.hw),
          '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', join(o.outDir, `${o.base}.mp4`));
        break;
      case 'prores4444':
        a.push('-map', '0', '-c:v', 'prores_aw', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0', join(o.outDir, `${o.base}.prores4444.mov`));
        break;
      case 'png':
        a.push('-map', '0', '-c:v', 'png', '-pix_fmt', 'rgba', '-f', 'image2', '-start_number', '0', join(o.outDir, `${o.base}_png`, '%05d.png'));
        break;
      case 'jpg-still':
        a.push('-map', '0', '-vf', 'scale=1280:-2', '-q:v', '5', '-frames:v', '1', '-update', '1', (o.stillName && isAbsolute(o.stillName) ? o.stillName : join(o.outDir, o.stillName ?? `${o.base}.jpg`)));
        break;
      case 'none':
        break;
    }
  }
  if (o.outputs.every((k) => k === 'none')) a.push('-f', 'null', '-');
  return a;
}
