// System / hardware inventory + simple disk throughput test. Output: results/sysinfo.json
// Usage: node scripts/sysinfo.mjs [--no-disk]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { media, saveResult, REAL_GOPRO } from './lib.mjs';

const ps = (cmd) => {
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();
  } catch (e) { return `ERR ${e.message}`; }
};
const psJson = (cmd) => { const o = ps(`${cmd} | ConvertTo-Json -Depth 3 -Compress`); try { return JSON.parse(o); } catch { return o; } };
const tool = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8' }).split(/\r?\n/)[0]; } catch { return null; } };

const info = {
  collectedAt: new Date().toISOString(),
  os: psJson('Get-CimInstance Win32_OperatingSystem | Select Caption,Version,BuildNumber,OSArchitecture'),
  osDisplayVersion: ps("(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion').DisplayVersion"),
  cpu: psJson('Get-CimInstance Win32_Processor | Select Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed'),
  ramBytes: os.totalmem(),
  ramModules: psJson('Get-CimInstance Win32_PhysicalMemory | Select Capacity,Speed,ConfiguredClockSpeed,Manufacturer'),
  gpu: (() => {
    const q = 'name,driver_version,memory.total,memory.used,pcie.link.gen.max,pcie.link.width.max,clocks.max.graphics,clocks.max.memory,vbios_version';
    const csv = tool('nvidia-smi', [`--query-gpu=${q}`, '--format=csv,noheader']);
    const v = csv?.split(',').map((s) => s.trim()) ?? [];
    return Object.fromEntries(q.split(',').map((k, i) => [k, v[i]]));
  })(),
  cudaVersion: (() => { try { return execFileSync('nvidia-smi', { encoding: 'utf8' }).match(/CUDA Version:\s*([\d.]+)/)?.[1]; } catch { return null; } })(),
  disks: psJson('Get-PhysicalDisk | Select DeviceId,FriendlyName,MediaType,BusType,Size'),
  partitions: psJson('Get-Partition | ? DriveLetter | Select DriveLetter,DiskNumber,Size'),
  volumesFree: psJson("Get-Volume | ? DriveLetter | Select DriveLetter,FileSystem,SizeRemaining,Size"),
  tools: {
    node: process.version,
    ffmpeg: tool('ffmpeg', ['-hide_banner', '-version']),
    python: tool('python', ['--version']),
    ffmpegHwaccels: (() => { try { return execFileSync('ffmpeg', ['-hide_banner', '-hwaccels'], { encoding: 'utf8' }).split(/\r?\n/).slice(1).filter(Boolean); } catch { return null; } })(),
    ffmpegNvEncoders: (() => { try { return execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).split(/\r?\n/).filter((l) => /nvenc|prores|dnxhd|qtrle|png|ffv1|cfhd/.test(l)).map((l) => l.trim()); } catch { return null; } })(),
    ffmpegCudaFilters: (() => { try { return execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).split(/\r?\n/).filter((l) => /cuda|npp/.test(l)).map((l) => l.trim().split(/\s+/)[1]); } catch { return null; } })(),
  },
};

// ---- Disk throughput --------------------------------------------------------
// Write test only inside MEDIA_DIR (F:). D: is tested read-only on the real clip
// (first read after boot may be uncached; repeated runs hit the Windows file cache).
// WinSAT (admin) gives an uncached sequential read figure per drive.
function seqWrite(file, totalMiB = 4096, chunkMiB = 8) {
  const buf = Buffer.alloc(chunkMiB * 1024 * 1024, 0xab);
  const fd = fs.openSync(file, 'w');
  const t0 = performance.now();
  for (let w = 0; w < totalMiB; w += chunkMiB) fs.writeSync(fd, buf);
  fs.fsyncSync(fd); fs.closeSync(fd);
  const s = (performance.now() - t0) / 1000;
  return { file, MiB: totalMiB, seconds: +s.toFixed(2), MiBps: +(totalMiB / s).toFixed(0) };
}
function seqRead(file, maxMiB = 4096, chunkMiB = 8) {
  const buf = Buffer.alloc(chunkMiB * 1024 * 1024);
  const fd = fs.openSync(file, 'r');
  let total = 0; const t0 = performance.now();
  for (;;) { const n = fs.readSync(fd, buf, 0, buf.length, null); if (!n) break; total += n; if (total >= maxMiB * 1048576) break; }
  fs.closeSync(fd);
  const s = (performance.now() - t0) / 1000;
  return { file, MiB: +(total / 1048576).toFixed(0), seconds: +s.toFixed(2), MiBps: +(total / 1048576 / s).toFixed(0), note: 'buffered read; may be served from OS file cache' };
}
function winsatRead(drive) {
  try {
    const out = execFileSync('winsat', ['disk', '-seq', '-read', '-drive', drive], { encoding: 'utf8', timeout: 180000 });
    const m = out.match(/Disk\s+Sequential\s+64\.0\s+Read\s+([\d.]+)\s+MB\/s/i);
    return { drive, MBps: m ? Number(m[1]) : null, raw: out.split(/\r?\n/).filter((l) => /MB\/s/.test(l)).map((l) => l.trim()) };
  } catch (e) { return { drive, error: e.message.split('\n')[0] }; }
}

if (!process.argv.includes('--no-disk')) {
  const tmp = media('disk_write_test.bin');
  info.disk = {
    F_write_seq: seqWrite(tmp),
    F_read_seq_cached_likely: seqRead(tmp),
    D_read_realclip: fs.existsSync(REAL_GOPRO) ? seqRead(REAL_GOPRO, 2048) : 'real clip missing',
    winsat_F: winsatRead('f'),
    winsat_D: winsatRead('d'),
  };
  fs.rmSync(tmp, { force: true });
}

saveResult('sysinfo.json', info);
console.log(JSON.stringify({ cpu: info.cpu, gpu: info.gpu, os: info.os, disk: info.disk }, null, 1));
