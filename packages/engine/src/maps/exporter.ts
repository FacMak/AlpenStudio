/**
 * FFmpeg argument builders for piping raw RGBA frames (straight alpha) from the renderer.
 * One ffmpeg process per job, several outputs from the same stdin stream.
 */
import { join, isAbsolute } from 'node:path';

export type OutputKind = 'mp4' | 'prores4444' | 'png' | 'jpg-still' | 'none';

export function ffmpegArgs(o: { width: number; height: number; fps: number; outDir: string; base: string; outputs: OutputKind[]; stillName?: string }): string[] {
  const a = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${o.width}x${o.height}`, '-framerate', String(o.fps), '-i', 'pipe:0'];
  for (const k of o.outputs) {
    switch (k) {
      case 'mp4':
        a.push('-map', '0', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '19', '-b:v', '0',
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
