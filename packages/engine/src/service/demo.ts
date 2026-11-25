/**
 * Demo / test data: a synthetic but realistic ski day (Saalbach or Flachau) as
 * Garmin-Fenix-8-like FIT, Slopes export, GPX, plus short camera-like test videos whose
 * creation_time falls into ski runs. Used by tests and the "Demo-Daten erzeugen" button.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generateSkiDay, RESORTS } from '../telemetry/synth/skiday.ts';
import { makeFenixFit, makeSlopes, makeGpx, IDENTITY_CLOCK } from '../telemetry/synth/generators.ts';
import { ffmpegBin } from './probe.ts';

const pexec = promisify(execFile);

export interface DemoResult {
  dir: string;
  files: string[];
  dayStartUtcMs: number;
  localDate: string;
  resort: string;
}

export async function makeDemoData(dir: string, opts: { resort?: 'saalbach' | 'flachau'; videos?: number; videoSeconds?: number; width?: number; height?: number; fps?: number } = {}): Promise<DemoResult> {
  const resortKey = opts.resort ?? 'saalbach';
  const resort = RESORTS[resortKey] ?? Object.values(RESORTS)[0]!;
  fs.mkdirSync(dir, { recursive: true });
  const start = Date.UTC(2026, 0, 17, 8, 30, 0); // 17.01.2026 09:30 local (CET)
  const truth = generateSkiDay({ resort, startMs: start, runs: 4, rateHz: 10, seed: 42 });
  const files: string[] = [];
  const w = (name: string, data: Buffer | string) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, data);
    files.push(p);
  };
  w(`Fenix8_${resortKey}_2026-01-17.fit`, makeFenixFit(truth, IDENTITY_CLOCK(start), 7));
  w(`Slopes_${resortKey}_2026-01-17.slopes`, makeSlopes(truth, IDENTITY_CLOCK(start), 'comma-header', 11));
  w(`Track_${resortKey}_2026-01-17.gpx`, makeGpx(truth));

  // videos: "GoPro-like" names, creation_time set to UTC moments inside runs
  const runs = truth.actions.filter((a) => a.type === 'Run').map((a) => ({ startMs: a.start, endMs: a.end }));
  const n = opts.videos ?? 3;
  const secs = opts.videoSeconds ?? 6;
  const W = opts.width ?? 1280;
  const H = opts.height ?? 720;
  const fps = opts.fps ?? 30;
  const dcim = path.join(dir, 'DCIM', '100GOPRO');
  fs.mkdirSync(dcim, { recursive: true });
  for (let i = 0; i < n; i++) {
    const seg = runs[i % Math.max(1, runs.length)];
    const t0 = seg ? seg.startMs + 20_000 : start + (i + 1) * 20 * 60_000;
    const file = path.join(dcim, `GX01${String(301 + i).padStart(4, '0')}.MP4`);
    const iso = new Date(t0).toISOString();
    const hue = (i * 120) % 360;
    await pexec(ffmpegBin(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${fps}:duration=${secs},hue=h=${hue}`,
      '-f', 'lavfi', '-i', `sine=frequency=${440 + i * 110}:duration=${secs}:sample_rate=48000`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', String(fps), '-c:a', 'aac', '-b:a', '128k',
      '-metadata', `creation_time=${iso}`, '-shortest', file,
    ], { windowsHide: true });
    files.push(file);
  }
  return { dir, files, dayStartUtcMs: start, localDate: '2026-01-17', resort: resort.name };
}
