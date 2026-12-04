/**
 * ffprobe wrapper. Returns normalised metadata plus the complete raw probe JSON (kept lossless in
 * media_asset.probe_json). FFmpeg/ffprobe are located via ALPENSTUDIO_FFPROBE / PATH.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const pexec = promisify(execFile);

export function ffprobeBin(): string {
  return process.env.ALPENSTUDIO_FFPROBE || 'ffprobe';
}
export function ffmpegBin(): string {
  return process.env.ALPENSTUDIO_FFMPEG || 'ffmpeg';
}

export interface ProbeInfo {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
  codec: string | null;
  pixFmt: string | null;
  hasAudio: boolean;
  hasGpmf: boolean;
  /** creation_time tag as written by the camera (often LOCAL time without tz on GoPro) */
  creationTimeTag: string | null;
  projection: 'flat' | 'equirect_2to1';
  handlerNames: string[];
  raw: unknown;
}

interface FfStream {
  codec_type?: string; codec_name?: string; codec_tag_string?: string; width?: number; height?: number;
  r_frame_rate?: string; avg_frame_rate?: string; pix_fmt?: string; tags?: Record<string, string>;
  side_data_list?: { side_data_type?: string; projection?: string }[];
}

export async function probe(file: string): Promise<ProbeInfo> {
  const { stdout } = await pexec(ffprobeBin(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], {
    maxBuffer: 32 << 20, windowsHide: true,
  });
  const raw = JSON.parse(stdout) as { streams?: FfStream[]; format?: { duration?: string; tags?: Record<string, string> } };
  return interpretProbe(raw);
}

export function interpretProbe(raw: { streams?: FfStream[]; format?: { duration?: string; tags?: Record<string, string> } }): ProbeInfo {
  const streams = raw.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && s.codec_name !== 'mjpeg' && s.codec_name !== 'png');
  let fpsNum: number | null = null;
  let fpsDen: number | null = null;
  const fr = v?.r_frame_rate && v.r_frame_rate !== '0/0' ? v.r_frame_rate : v?.avg_frame_rate;
  if (fr && fr.includes('/')) {
    const [n, d] = fr.split('/').map(Number);
    if (n && d) { fpsNum = n; fpsDen = d; }
  }
  const dur = raw.format?.duration ? Math.round(Number(raw.format.duration) * 1000) : null;
  const hasGpmf = streams.some((s) => s.codec_tag_string === 'gpmd' || /GoPro MET/i.test(s.tags?.handler_name ?? ''));
  const spherical = streams.some((s) => s.side_data_list?.some((d) => d.side_data_type === 'Spherical Mapping'));
  const w = v?.width ?? null;
  const h = v?.height ?? null;
  const projection = spherical || (w && h && w === 2 * h && w >= 2880) ? 'equirect_2to1' : 'flat';
  return {
    durationMs: Number.isFinite(dur) ? dur : null,
    width: w, height: h, fpsNum, fpsDen,
    codec: v?.codec_name ?? null,
    pixFmt: v?.pix_fmt ?? null,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    hasGpmf,
    creationTimeTag: raw.format?.tags?.creation_time ?? v?.tags?.creation_time ?? null,
    projection,
    handlerNames: streams.map((s) => s.tags?.handler_name ?? '').filter(Boolean),
    raw,
  };
}

/** Hardware video encoder family: NVENC (NVIDIA, Windows reference machine) or VideoToolbox (Apple Silicon). */
export type HwEncoder = 'nvenc' | 'videotoolbox' | null;

/** Quick availability check of the FFmpeg toolchain (used by the setup assistant). */
export async function toolchainStatus(): Promise<{ ffmpeg: string | null; ffprobe: string | null; nvenc: boolean; videotoolbox: boolean; hwEncoder: HwEncoder }> {
  const ver = async (bin: string) => {
    try {
      const { stdout } = await pexec(bin, ['-hide_banner', '-version'], { windowsHide: true });
      return stdout.split('\n')[0]!.trim();
    } catch { return null; }
  };
  const ffmpeg = await ver(ffmpegBin());
  const ffprobe = await ver(ffprobeBin());
  let nvenc = false;
  let videotoolbox = false;
  if (ffmpeg) {
    try {
      const { stdout } = await pexec(ffmpegBin(), ['-hide_banner', '-encoders'], { windowsHide: true, maxBuffer: 8 << 20 });
      nvenc = /hevc_nvenc/.test(stdout);
      videotoolbox = /hevc_videotoolbox/.test(stdout);
    } catch { /* ignore */ }
  }
  const hwEncoder: HwEncoder = process.platform === 'darwin' && videotoolbox ? 'videotoolbox' : nvenc ? 'nvenc' : null;
  return { ffmpeg, ffprobe, nvenc, videotoolbox, hwEncoder };
}
