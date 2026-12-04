/**
 * Linear montage → FFmpeg argument builder (non-destructive: sources are only read).
 * Each clip is trimmed with input seeking (-ss/-t → frame accurate when transcoding), conformed to the
 * sequence format (scale+pad, fps, SAR, pix_fmt), audio resampled to 48 kHz stereo or replaced by
 * silence (muted / no audio), then concatenated (hard cuts). Optional RGBA overlay stream (widgets)
 * is composited on top.
 */
import type { HwEncoder } from '../service/probe.ts';

export interface MontageClip { file: string; inMs: number; outMs: number; mute: boolean; hasAudio: boolean }

export interface MontageOptions {
  width: number; height: number; fpsNum: number; fpsDen: number;
  codec: 'hevc' | 'h264';
  /** hardware encoder to use; null = software (x264/x265) */
  hw: HwEncoder;
  quality: 'fast' | 'quality';
  /** raw RGBA overlay frames supplied on stdin (pipe:0) with the given size, same fps as the sequence */
  overlay?: { width: number; height: number; x: number; y: number } | { widgetSetId: string };
  tenBit?: boolean;
}

export function buildMontageArgs(clips: MontageClip[], o: MontageOptions, out: string): { args: string[]; durationMs: number } {
  if (!clips.length) throw new Error('no clips');
  const args: string[] = ['-y'];
  const fps = `${o.fpsNum}/${o.fpsDen}`;
  // Evenness for 4:2:0
  const W = o.width - (o.width % 2);
  const H = o.height - (o.height % 2);
  let durationMs = 0;
  for (const c of clips) {
    args.push('-ss', (c.inMs / 1000).toFixed(6), '-t', ((c.outMs - c.inMs) / 1000).toFixed(6), '-i', c.file);
    durationMs += c.outMs - c.inMs;
  }
  const overlayRaw = o.overlay && 'width' in o.overlay ? o.overlay : undefined;
  if (overlayRaw) {
    args.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${overlayRaw.width}x${overlayRaw.height}`, '-r', fps, '-i', 'pipe:0');
  }
  const f: string[] = [];
  const parts: string[] = [];
  clips.forEach((c, i) => {
    const d = ((c.outMs - c.inMs) / 1000).toFixed(6);
    f.push(`[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p,trim=duration=${d},setpts=PTS-STARTPTS[v${i}]`);
    if (c.mute || !c.hasAudio) f.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${d}[a${i}]`);
    else f.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`);
    parts.push(`[v${i}][a${i}]`);
  });
  f.push(`${parts.join('')}concat=n=${clips.length}:v=1:a=1[vcat][aout]`);
  if (overlayRaw) {
    f.push(`[${clips.length}:v]format=rgba[ov]`);
    f.push(`[vcat][ov]overlay=${overlayRaw.x}:${overlayRaw.y}:format=auto:shortest=1,format=yuv420p[vout]`);
  } else {
    f.push('[vcat]null[vout]');
  }
  args.push('-filter_complex', f.join(';'), '-map', '[vout]', '-map', '[aout]');
  args.push(...videoEncoder(o, W));
  args.push('-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-movflags', '+faststart', '-r', fps, out);
  return { args, durationMs };
}

export function videoEncoder(o: { codec: 'hevc' | 'h264'; hw: HwEncoder; quality: 'fast' | 'quality'; tenBit?: boolean }, width: number): string[] {
  // H.264 NVENC (and VideoToolbox) is limited to 4096 px (PoC 2); AV1 encode is not available on Ampere.
  const codec = o.codec === 'h264' && width > 4096 ? 'hevc' : o.codec;
  if (o.hw === 'videotoolbox') {
    // Apple Silicon media engine; -q:v = constant quality (1–100, needs Apple Silicon). Not yet measured on the Mac.
    const enc = codec === 'hevc' ? 'hevc_videotoolbox' : 'h264_videotoolbox';
    const prof = codec === 'hevc' ? ['-profile:v', o.tenBit ? 'main10' : 'main', '-tag:v', 'hvc1', ...(o.tenBit ? ['-pix_fmt', 'p010le'] : [])] : ['-profile:v', 'high'];
    return ['-c:v', enc, '-q:v', o.quality === 'quality' ? '75' : '65', ...prof];
  }
  if (o.hw === 'nvenc') {
    const preset = o.quality === 'quality' ? 'p6' : 'p2';
    const enc = codec === 'hevc' ? 'hevc_nvenc' : 'h264_nvenc';
    const prof = codec === 'hevc' ? ['-profile:v', o.tenBit ? 'main10' : 'main', '-tag:v', 'hvc1'] : ['-profile:v', 'high'];
    return ['-c:v', enc, '-preset', preset, '-tune', 'hq', '-rc', 'vbr', '-cq', o.quality === 'quality' ? '18' : '20', '-b:v', '0', ...prof];
  }
  return codec === 'hevc'
    ? ['-c:v', 'libx265', '-preset', o.quality === 'quality' ? 'slow' : 'fast', '-crf', '20', '-tag:v', 'hvc1']
    : ['-c:v', 'libx264', '-preset', o.quality === 'quality' ? 'slow' : 'fast', '-crf', '18'];
}
