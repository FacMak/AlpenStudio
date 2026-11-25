// Decode (NVDEC vs CPU), encode (NVENC H.264/HEVC/AV1, 4K60/4K120/8K, 10-bit) and proxy benchmarks.
// Usage: node scripts/bench_codec.mjs [decode] [encode] [proxy]   (default: all)
// Output: results/bench_decode.json, results/bench_encode.json, results/bench_proxy.json
import fs from 'node:fs';
import { run, media, saveResult, REAL_GOPRO, lastFrameCount, tailErr, fileSize, startGpuSampler, percentile, fmt } from './lib.mjs';

const want = process.argv.slice(2);
const doIt = (k) => want.length === 0 || want.includes(k);
const REPS = Number(process.env.REPS ?? 2);

async function timed(args, label) {
  const best = { fps: 0 };
  const all = [];
  for (let i = 0; i < REPS; i++) {
    const gpu = startGpuSampler(200);
    const r = await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args]);
    const g = gpu.stop();
    const frames = lastFrameCount(r.stderr);
    const fps = frames ? frames / (r.ms / 1000) : 0;
    all.push(+fps.toFixed(1));
    if (r.code !== 0) return { label, ok: false, err: tailErr(r.stderr, 3) };
    if (fps > best.fps) Object.assign(best, { fps, frames, seconds: r.ms / 1000, gpu: g });
  }
  console.log(`${label.padEnd(58)} ${fmt(best.fps)} fps  (runs ${all.join('/')})  VRAMmax ${best.gpu?.memMiB?.max}`);
  return { label, ok: true, fps: +best.fps.toFixed(1), runsFps: all, frames: best.frames, wallSeconds: +best.seconds.toFixed(2), gpu: best.gpu };
}

// ---------------------------------------------------------------- decode
if (doIt('decode')) {
  const files = [
    ['real 4K119.88 HEVC8 (GoPro, 10s seg)', media('real_gopro_4k120_10s.mp4'), 119.88],
    ['real 4K119.88 HEVC8 (GoPro, first 60s from D:)', REAL_GOPRO, 119.88, ['-t', '60']],
    ['syn 4K60 HEVC8', media('syn_4k60_hevc8.mp4'), 60],
    ['syn 4K60 H.264', media('syn_4k60_h264.mp4'), 60],
    ['syn 4K120 HEVC8', media('syn_4k120_hevc8.mp4'), 120],
    ['syn 4K60 HEVC10 (Main10)', media('syn_4k60_hevc10.mp4'), 60],
    ['syn 8K30 HEVC8', media('syn_8k30_hevc8.mp4'), 30],
    ['syn 8K30 HEVC10', media('syn_8k30_hevc10.mp4'), 30],
  ];
  const modes = [
    ['CPU (libavcodec, all threads)', []],
    ['NVDEC, frames stay in VRAM', ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']],
    ['NVDEC + download to RAM', ['-hwaccel', 'cuda']],
  ];
  const out = [];
  for (const [name, file, srcFps, extra = []] of files) {
    for (const [mode, hw] of modes) {
      const r = await timed([...hw, ...(extra.includes('-t') ? [] : []), '-i', file, ...extra, '-an', '-map', '0:v:0', '-f', 'null', '-'], `${name} | ${mode}`);
      out.push({ file: name, mode, srcFps, realtimeFactor: r.fps ? +(r.fps / srcFps).toFixed(2) : null, ...r });
    }
  }
  saveResult('bench_decode.json', out);
}

// ---------------------------------------------------------------- encode
if (doIt('encode')) {
  const real = media('real_gopro_4k120_10s.mp4');
  const s60 = media('syn_4k60_hevc8.mp4');
  const s10 = media('syn_4k60_hevc10.mp4');
  const gpuIn = (f) => ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-i', f, '-an', '-map', '0:v:0'];
  const enc = {
    h264: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0'],
    hevc: ['-c:v', 'hevc_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0'],
    hevc_p1: ['-c:v', 'hevc_nvenc', '-preset', 'p1', '-rc', 'vbr', '-cq', '20', '-b:v', '0'],
    hevc_p7: ['-c:v', 'hevc_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0'],
    hevc10: ['-c:v', 'hevc_nvenc', '-profile:v', 'main10', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0'],
    av1: ['-c:v', 'av1_nvenc', '-preset', 'p4', '-cq', '24'],
  };
  const tests = [
    ['4K119.88 real -> H.264 NVENC p4', [...gpuIn(real), ...enc.h264], 119.88, 'enc_4k120_h264.mp4'],
    ['4K119.88 real -> HEVC NVENC p1 (fastest)', [...gpuIn(real), ...enc.hevc_p1], 119.88, 'enc_4k120_hevc_p1.mp4'],
    ['4K119.88 real -> HEVC NVENC p4', [...gpuIn(real), ...enc.hevc], 119.88, 'enc_4k120_hevc_p4.mp4'],
    ['4K119.88 real -> HEVC NVENC p7 (best quality)', [...gpuIn(real), ...enc.hevc_p7], 119.88, 'enc_4k120_hevc_p7.mp4'],
    ['4K119.88 real -> HEVC Main10 NVENC p4 (8->10 bit)', [...gpuIn(real), '-vf', 'scale_cuda=format=p010le', ...enc.hevc10], 119.88, 'enc_4k120_hevc10.mp4'],
    ['4K119.88 real -> AV1 NVENC', [...gpuIn(real), ...enc.av1], 119.88, 'enc_4k120_av1.mp4'],
    ['4K60 syn -> H.264 NVENC p4', [...gpuIn(s60), ...enc.h264], 60, 'enc_4k60_h264.mp4'],
    ['4K60 syn -> HEVC NVENC p4', [...gpuIn(s60), ...enc.hevc], 60, 'enc_4k60_hevc.mp4'],
    ['4K60 syn10 -> HEVC Main10 NVENC p4 (10->10 bit)', [...gpuIn(s10), ...enc.hevc10], 60, 'enc_4k60_hevc10.mp4'],
    ['8K (scale_cuda from real 4K) -> HEVC NVENC p4', [...gpuIn(real), '-vf', 'scale_cuda=7680:4320', ...enc.hevc], 119.88, 'enc_8k_hevc.mp4'],
    ['8K (scale_cuda from real 4K) -> HEVC Main10 NVENC p4', [...gpuIn(real), '-vf', 'scale_cuda=7680:4320:format=p010le', ...enc.hevc10], 119.88, 'enc_8k_hevc10.mp4'],
    ['8K (scale_cuda) -> H.264 NVENC (expected: >4096 unsupported)', [...gpuIn(real), '-vf', 'scale_cuda=7680:4320', ...enc.h264], 119.88, 'enc_8k_h264.mp4'],
    ['8K30 syn decode -> HEVC NVENC p4 (8K->8K)', [...gpuIn(media('syn_8k30_hevc8.mp4')), ...enc.hevc], 30, 'enc_8k30_hevc.mp4'],
    ['CPU reference: 4K real -> libx264 medium (300 frames)', ['-i', real, '-an', '-frames:v', '300', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18'], 119.88, 'enc_4k_x264_cpu.mp4'],
    ['CPU reference: 4K real -> libx265 fast (120 frames)', ['-i', real, '-an', '-frames:v', '120', '-c:v', 'libx265', '-preset', 'fast', '-crf', '20'], 119.88, 'enc_4k_x265_cpu.mp4'],
  ];
  const out = [];
  for (const [label, args, srcFps, name] of tests) {
    const f = media('enc', name); fs.mkdirSync(media('enc'), { recursive: true });
    const r = await timed([...args, f], label);
    out.push({ ...r, srcFps, realtimeFactor: r.fps ? +(r.fps / srcFps).toFixed(2) : null, output: name, bytes: fileSize(f), mbps: r.ok && fileSize(f) ? +((fileSize(f) * 8) / (r.frames / srcFps) / 1e6).toFixed(1) : null });
  }
  saveResult('bench_encode.json', out);
}

// ---------------------------------------------------------------- proxy
if (doIt('proxy')) {
  const real = media('real_gopro_4k120_10s.mp4');
  fs.mkdirSync(media('proxy'), { recursive: true });
  const gpuIn = ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-i', real, '-map', '0:v:0', '-map', '0:a:0'];
  const aac = ['-c:a', 'aac', '-b:a', '128k'];
  const proxies = [
    ['P1 1080p H.264 NVENC all-intra (GOP1), full fps', 'p1_1080_h264_intra.mp4', [...gpuIn, '-vf', 'scale_cuda=1920:1080', '-c:v', 'h264_nvenc', '-preset', 'p2', '-g', '1', '-rc', 'vbr', '-cq', '23', '-b:v', '0', ...aac, '-movflags', '+faststart']],
    ['P2 1080p H.264 NVENC GOP 12 (no B), full fps', 'p2_1080_h264_gop12.mp4', [...gpuIn, '-vf', 'scale_cuda=1920:1080', '-c:v', 'h264_nvenc', '-preset', 'p2', '-g', '12', '-bf', '0', '-rc', 'vbr', '-cq', '23', '-b:v', '0', ...aac, '-movflags', '+faststart']],
    ['P3 720p H.264 NVENC all-intra, full fps', 'p3_720_h264_intra.mp4', [...gpuIn, '-vf', 'scale_cuda=1280:720', '-c:v', 'h264_nvenc', '-preset', 'p2', '-g', '1', '-rc', 'vbr', '-cq', '23', '-b:v', '0', ...aac, '-movflags', '+faststart']],
    ['P4 1080p H.264 NVENC GOP 12, half fps (59.94)', 'p4_1080_h264_gop12_60.mp4', [...gpuIn, '-vf', 'scale_cuda=1920:1080', '-r', '60000/1001', '-c:v', 'h264_nvenc', '-preset', 'p2', '-g', '12', '-bf', '0', '-rc', 'vbr', '-cq', '23', '-b:v', '0', ...aac, '-movflags', '+faststart']],
    ['P5 1080p ProRes 422 Proxy (CPU prores_ks)', 'p5_1080_prores_proxy.mov', ['-hwaccel', 'cuda', '-i', real, '-map', '0:v:0', '-map', '0:a:0', '-vf', 'scale=1920:1080', '-c:v', 'prores_ks', '-profile:v', '0', '-pix_fmt', 'yuv422p10le', '-c:a', 'pcm_s16le']],
  ];
  const out = [];
  for (const [label, name, args] of proxies) {
    const f = media('proxy', name);
    const r = await timed([...args, f], `proxy gen: ${label}`);
    // Sequential decode speed of the proxy (CPU, what a software player would do)
    const dec = await timed(['-i', f, '-an', '-f', 'null', '-'], `  proxy CPU decode: ${name}`);
    // Random-seek scrub latency: one process per seek, decode one frame at random position (includes process start).
    const lat = [];
    for (let i = 0; i < 25; i++) {
      const t = (Math.random() * 9.5).toFixed(3);
      const s = await run('ffmpeg', ['-hide_banner', '-nostdin', '-ss', t, '-i', f, '-an', '-frames:v', '1', '-f', 'null', '-']);
      lat.push(s.ms);
    }
    out.push({ label, output: name, gen: r, genRealtimeFactor: r.fps ? +(r.fps / 119.88).toFixed(2) : null, bytes: fileSize(f), mbps: +((fileSize(f) * 8) / 11 / 1e6).toFixed(1), seqDecodeFps: dec.fps, seekLatencyMs: { avg: +(lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(0), p95: +percentile(lat, 95).toFixed(0) } });
    console.log(`  seek latency avg ${out.at(-1).seekLatencyMs.avg} ms p95 ${out.at(-1).seekLatencyMs.p95} ms, ${out.at(-1).mbps} Mbit/s`);
  }
  // Baseline: seek on the 4K original segment (CPU and NVDEC)
  for (const [label, hw] of [['ORIGINAL 4K120 HEVC seek, CPU decode', []], ['ORIGINAL 4K120 HEVC seek, NVDEC', ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']]]) {
    const lat = [];
    for (let i = 0; i < 25; i++) {
      const t = (Math.random() * 9.5).toFixed(3);
      const s = await run('ffmpeg', ['-hide_banner', '-nostdin', ...hw, '-ss', t, '-i', real, '-an', '-frames:v', '1', '-f', 'null', '-']);
      lat.push(s.ms);
    }
    out.push({ label, seekLatencyMs: { avg: +(lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(0), p95: +percentile(lat, 95).toFixed(0) } });
    console.log(label, out.at(-1).seekLatencyMs);
  }
  // Process-start baseline (seek to 0 on tiny proxy) to separate spawn overhead from decode cost
  const base = [];
  for (let i = 0; i < 10; i++) base.push((await run('ffmpeg', ['-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'color=s=16x16:d=0.1', '-frames:v', '1', '-f', 'null', '-'])).ms);
  out.push({ label: 'ffmpeg process spawn baseline (16x16 lavfi, 1 frame)', seekLatencyMs: { avg: +(base.reduce((a, b) => a + b, 0) / base.length).toFixed(0), p95: +percentile(base, 95).toFixed(0) } });
  console.log(out.at(-1));
  saveResult('bench_proxy.json', out);
}
