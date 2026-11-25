/**
 * Hash throughput: node:crypto SHA-256 vs BLAKE3 (hash-wasm = WASM, @napi-rs/blake-hash = native
 * Rust N-API). (a) in-memory 512 MiB, (b) streaming the real 2.2 GB GX010257.MP4 (read-only).
 *   node scripts/bench_hash.ts [--no-file]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createBLAKE3, createSHA256 } from 'hash-wasm';
import { Blake3Hasher } from '@napi-rs/blake-hash';
import { REAL_GX, RESULTS } from './paths.ts';

type H = { update(b: Uint8Array): unknown; digest(): string };
const algos: Record<string, () => Promise<H>> = {
  'sha256 node:crypto (OpenSSL)': async () => { const h = createHash('sha256'); return { update: (b) => h.update(b), digest: () => h.digest('hex') }; },
  'sha256 hash-wasm': async () => { const h = await createSHA256(); h.init(); return { update: (b) => h.update(b), digest: () => h.digest('hex') as string }; },
  'blake3 hash-wasm (WASM)': async () => { const h = await createBLAKE3(); h.init(); return { update: (b) => h.update(b), digest: () => h.digest('hex') as string }; },
  'blake3 @napi-rs/blake-hash (native)': async () => { const h = new Blake3Hasher(); return { update: (b) => h.update(Buffer.from(b.buffer, b.byteOffset, b.byteLength)), digest: () => h.digestBuffer().toString('hex') }; },
};

const res: Record<string, unknown> = { cpu: os.cpus()[0]?.model, cores: os.cpus().length, node: process.version, mem: {}, file: {} };
const buf = Buffer.alloc(512 << 20);
for (let i = 0; i < buf.length; i += 4) buf.writeUInt32LE((i * 2654435761) >>> 0, i);
for (const [name, mk] of Object.entries(algos)) {
  const runs: number[] = [];
  for (let r = 0; r < 3; r++) {
    const h = await mk();
    const t0 = performance.now();
    for (let o = 0; o < buf.length; o += 4 << 20) h.update(buf.subarray(o, o + (4 << 20)));
    h.digest();
    runs.push(buf.length / 1e6 / ((performance.now() - t0) / 1000));
  }
  (res.mem as Record<string, number>)[name] = Math.round(Math.max(...runs));
  console.log(`mem  ${name.padEnd(38)} ${Math.round(Math.max(...runs))} MB/s`);
}

async function streamHash(file: string, mk: () => Promise<H>) {
  const h = await mk();
  const t0 = performance.now();
  let n = 0;
  for await (const c of fs.createReadStream(file, { highWaterMark: 4 << 20 })) {
    h.update(c as Buffer);
    n += (c as Buffer).length;
  }
  h.digest();
  return n / 1e6 / ((performance.now() - t0) / 1000);
}
if (!process.argv.includes('--no-file') && fs.existsSync(REAL_GX)) {
  const size = fs.statSync(REAL_GX).size;
  // read-only baseline: plain read
  let t0 = performance.now();
  for await (const _c of fs.createReadStream(REAL_GX, { highWaterMark: 4 << 20 })) { /* drain */ }
  const readOnly = size / 1e6 / ((performance.now() - t0) / 1000);
  (res.file as Record<string, unknown>)['read only (warm-ish)'] = Math.round(readOnly);
  console.log(`file read only ${Math.round(readOnly)} MB/s (${path.basename(REAL_GX)}, ${(size / 1e9).toFixed(2)} GB)`);
  for (const [name, mk] of Object.entries(algos)) {
    const r = await streamHash(REAL_GX, mk);
    (res.file as Record<string, number>)[name] = Math.round(r);
    console.log(`file ${name.padEnd(38)} ${Math.round(r)} MB/s`);
  }
  t0 = performance.now();
}
fs.mkdirSync(RESULTS, { recursive: true });
fs.writeFileSync(path.join(RESULTS, `hash-bench-${Date.now()}.json`), JSON.stringify(res, null, 2));
