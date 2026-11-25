// Shared helpers for PoC 2 benchmarks (Node >= 22, ESM).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const POC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RESULTS_DIR = path.join(POC_DIR, 'results');
// Generated media lives outside the repo-tracked tree (gitignored).
export const MEDIA_DIR = process.env.TELEMYRA_BENCH_MEDIA ?? path.resolve(POC_DIR, '..', 'sample_data', '02_render_bench');
export const REAL_GOPRO = process.env.TELEMYRA_REAL_CLIP ?? 'D:\\x Ski bearbeitung\\GX010257.MP4';

fs.mkdirSync(RESULTS_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

export const media = (...p) => path.join(MEDIA_DIR, ...p);

/** Run a process, return {code, ms, stdout, stderr}. Never throws on non-zero exit. */
export function run(cmd, args, { input, timeoutMs = 30 * 60_000, quiet = true } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const p = spawn(cmd, args, { windowsHide: true });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; if (!quiet) process.stderr.write(d); });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, ms: performance.now() - t0, stdout, stderr });
    });
    if (input) { p.stdin.end(input); }
  });
}

/** Parse the last "frame=  N" from ffmpeg -stats stderr. */
export function lastFrameCount(stderr) {
  const m = [...stderr.matchAll(/frame=\s*(\d+)/g)];
  return m.length ? Number(m[m.length - 1][1]) : null;
}

export function tailErr(stderr, n = 4) {
  return stderr.trim().split(/\r?\n/).filter((l) => !/^frame=|^\s*$/.test(l)).slice(-n).join(' | ');
}

export function ffprobe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' });
  return JSON.parse(out);
}

export function fileSize(file) {
  try {
    const st = fs.statSync(file);
    if (st.isDirectory()) {
      return fs.readdirSync(file).reduce((s, f) => s + fs.statSync(path.join(file, f)).size, 0);
    }
    return st.size;
  } catch { return null; }
}

/** nvidia-smi sampler: memory.used MiB, gpu util, enc/dec util. */
export function startGpuSampler(intervalMs = 250) {
  const samples = [];
  const p = spawn('nvidia-smi', [
    '--query-gpu=timestamp,memory.used,utilization.gpu,utilization.encoder,utilization.decoder',
    '--format=csv,noheader,nounits', `-lms`, String(intervalMs),
  ], { windowsHide: true });
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      const [, mem, gpu, enc, dec] = line.split(',').map((s) => s.trim());
      if (mem !== undefined) samples.push({ t: Date.now(), mem: +mem, gpu: +gpu, enc: +enc, dec: +dec });
    }
  });
  return {
    samples,
    stop() {
      p.kill();
      const agg = (k) => samples.length ? { min: Math.min(...samples.map((s) => s[k])), max: Math.max(...samples.map((s) => s[k])), avg: +(samples.reduce((a, s) => a + s[k], 0) / samples.length).toFixed(1) } : null;
      return { n: samples.length, memMiB: agg('mem'), gpuPct: agg('gpu'), encPct: agg('enc'), decPct: agg('dec') };
    },
  };
}

export function gpuMemUsed() {
  const out = execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' });
  return Number(out.trim());
}

export function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

export function saveResult(name, data) {
  const f = path.join(RESULTS_DIR, name);
  fs.writeFileSync(f, JSON.stringify(data, null, 2));
  console.log('saved', f);
}

export const fmt = (n, d = 1) => (n == null ? 'n/a' : Number(n).toFixed(d));
