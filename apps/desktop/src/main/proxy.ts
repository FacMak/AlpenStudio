/**
 * Local preview proxies (PoC 2): 1080p H.264 all-intra at full frame rate, NVENC (Windows) or VideoToolbox
 * (macOS, incl. hardware decode) when available, libx264 fallback – also when the hardware encoder fails. Stored in the per-machine cache, never inside the library.
 * 2:1 equirect sources get a 2:1 proxy (3840x1920 max → 2048x1024) for the 360 editor.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import type { Engine } from '@alpenstudio/engine/service/engine.ts';
import { ffmpegBin, toolchainStatus, type HwEncoder } from '@alpenstudio/engine/service/probe.ts';

export class ProxyService extends EventEmitter {
  private running = new Map<string, Promise<string>>();
  private hw: HwEncoder | undefined;
  constructor(private engine: Engine) { super(); }

  status(assetId: string): { exists: boolean; running: boolean; path: string } {
    const p = this.engine.proxyPath(assetId);
    return { exists: fs.existsSync(p), running: this.running.has(assetId), path: p };
  }

  ensure(assetId: string): Promise<string> {
    const p = this.engine.proxyPath(assetId);
    if (fs.existsSync(p)) return Promise.resolve(p);
    const r = this.running.get(assetId);
    if (r) return r;
    const job = this.build(assetId, p).finally(() => this.running.delete(assetId));
    this.running.set(assetId, job);
    return job;
  }

  private async build(assetId: string, out: string): Promise<string> {
    if (this.hw === undefined) this.hw = (await toolchainStatus()).hwEncoder;
    const m = this.engine.getMedia(assetId);
    if (m.kind !== 'video') throw new Error('Proxy nur für Videos');
    const src = this.engine.mediaAbsPath(assetId);
    const eq = m.projection === 'equirect_2to1';
    const scale = eq ? 'scale=2048:1024' : "scale='if(gt(iw,ih),-2,1080)':'if(gt(iw,ih),1080,-2)'";
    const tmp = out + '.partial.mp4';
    const venc = (hw: HwEncoder) => hw === 'nvenc'
      ? ['-c:v', 'h264_nvenc', '-preset', 'p2', '-rc', 'constqp', '-qp', '23', '-g', '1', '-bf', '0']
      : hw === 'videotoolbox'
        ? ['-c:v', 'h264_videotoolbox', '-q:v', '60', '-g', '1', '-bf', '0']
        : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '1', '-bf', '0'];
    // macOS: decode via VideoToolbox (HEVC 4K120); FFmpeg falls back to software decode by itself if unavailable
    const dec = (hw: HwEncoder) => (hw === 'videotoolbox' ? ['-hwaccel', 'videotoolbox'] : []);
    const args = (hw: HwEncoder) => ['-hide_banner', '-y', ...dec(hw), '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `${scale},format=yuv420p`, ...venc(hw),
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp];
    try {
      await this.run(assetId, args(this.hw), (m.durationMs ?? 0) * 1000);
    } catch (e) {
      if (!this.hw) throw e;
      await this.run(assetId, args(null), (m.durationMs ?? 0) * 1000);
    }
    fs.renameSync(tmp, out);
    this.emit('progress', { assetId, progress: 1, done: true });
    return out;
  }

  private async run(assetId: string, args: string[], dur: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const p = spawn(ffmpegBin(), args, { windowsHide: true });
      let err = '';
      p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      p.stdout.on('data', (d: Buffer) => {
        const mm = /out_time_us=(\d+)/.exec(d.toString());
        if (mm && dur > 0) this.emit('progress', { assetId, progress: Math.min(1, Number(mm[1]) / dur) });
      });
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg proxy ${code}: ${err.split('\n').slice(-4).join(' ')}`))));
    });
  }
}
