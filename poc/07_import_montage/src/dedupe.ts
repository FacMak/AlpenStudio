/**
 * Multi-stage duplicate detection.
 *
 * Principle: ONLY byte identity (full SHA-256) makes a "duplicate". Everything cheaper only
 * selects candidates. Multi-cam rigs produce files with the same name (GX010201 on both cards),
 * same start, duration, resolution, fps, codec and sometimes even the same byte size – any
 * metadata-based verdict would be a false positive.
 *
 *  stage 1  size (exact)  + name / duration / creation_time as explanation  -> candidate set
 *  stage 2  partial hash  sha256(size | first 1 MiB | last 1 MiB)            -> still candidate
 *  stage 3  full SHA-256  (streamed; equals the import hash)                 -> DUPLICATE
 *  stage 4  (info only) essence hash: per-stream packet hash via ffmpeg streamhash. Same essence
 *           with different container bytes = remux/re-tag. Shown to the user, never auto-skipped
 *           (two lens-capped cameras can produce identical black essence).
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Library } from '../../../packages/engine/src/library/index.ts';
import { run, FFMPEG } from './ffmpeg.ts';

export const PARTIAL_BYTES = 1 << 20;

export interface FileFacts {
  path: string;
  name: string;
  size: number;
  durationMs?: number;
  creationTag?: string;
  partial?: string;
  sha256?: string;
}

export type Verdict = 'new' | 'duplicate' | 'same_essence' | 'distinct_candidate';

export interface DedupeHit {
  verdict: Verdict;
  /** what matched, for the UI explanation */
  stage: 0 | 1 | 2 | 3 | 4;
  against?: { kind: 'library'; fileId: string; assetId: string; relPath: string } | { kind: 'batch'; path: string };
  reasons: string[];
  hashedBytes: number;
}

export function partialHash(file: string, size?: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const sz = size ?? fs.fstatSync(fd).size;
    const h = createHash('sha256');
    const sb = Buffer.alloc(8);
    sb.writeBigUInt64LE(BigInt(sz));
    h.update(sb);
    const n = Math.min(PARTIAL_BYTES, sz);
    const head = Buffer.allocUnsafe(n);
    fs.readSync(fd, head, 0, n, 0);
    h.update(head);
    if (sz > PARTIAL_BYTES) {
      const tn = Math.min(PARTIAL_BYTES, sz - PARTIAL_BYTES);
      const tail = Buffer.allocUnsafe(tn);
      fs.readSync(fd, tail, 0, tn, sz - tn);
      h.update(tail);
    }
    return h.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export async function fullSha256(file: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(fs.createReadStream(file, { highWaterMark: 4 << 20 }), async function* (src) {
    for await (const c of src) h.update(c as Buffer);
  });
  return h.digest('hex');
}

/** sha256 over the demuxed packets of every A/V stream (container-independent). */
export async function essenceHash(file: string): Promise<string> {
  const r = await run(FFMPEG, ['-hide_banner', '-v', 'error', '-i', file, '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-f', 'streamhash', '-hash', 'sha256', '-']);
  return createHash('sha256').update(r.stdout).digest('hex');
}

function metaReasons(a: FileFacts, b: { name?: string; durationMs?: number | null; creationTag?: string | null }): string[] {
  const r = ['same size'];
  if (b.name && b.name.toUpperCase() === a.name.toUpperCase()) r.push('same name');
  if (b.durationMs != null && a.durationMs != null && Math.abs(b.durationMs - a.durationMs) <= 1) r.push('same duration');
  if (b.creationTag && a.creationTag && b.creationTag === a.creationTag) r.push('same creation_time');
  return r;
}

interface LibRow {
  id: string; asset_id: string; rel_path: string; size_bytes: number; sha256: string; source_name: string;
  duration_ms: number | null; probe_json: string;
}

export class Deduper {
  readonly lib: Library | null;
  /** files already accepted in this batch (path -> facts) */
  private batch: FileFacts[] = [];
  private libPartialCache = new Map<string, string>();
  stats = { stage1Candidates: 0, stage2Candidates: 0, fullHashes: 0, essenceHashes: 0, hashedBytes: 0 };

  constructor(lib: Library | null) {
    this.lib = lib;
  }

  private libCandidates(size: number): LibRow[] {
    if (!this.lib) return [];
    return this.lib.db
      .prepare(`SELECT f.id, f.asset_id, f.rel_path, f.size_bytes, f.sha256, f.source_name, a.duration_ms, a.probe_json
                FROM media_file f JOIN media_asset a ON a.id=f.asset_id
                WHERE f.size_bytes=? AND a.status='ready' AND f.sha256 IS NOT NULL`)
      .all(size) as unknown as LibRow[];
  }

  private libPartial(row: LibRow): string {
    let p = this.libPartialCache.get(row.id);
    if (!p) {
      p = partialHash(this.lib!.abs(row.rel_path), row.size_bytes);
      this.libPartialCache.set(row.id, p);
    }
    return p;
  }

  /**
   * Check one source file. Does at most: stat-level compare, 2 MiB partial read, and a full hash
   * only if the partial hash matched something. `essence` enables stage 4 for metadata-twins.
   */
  async check(f: FileFacts, opts: { essence?: boolean } = {}): Promise<DedupeHit> {
    let hashed = 0;
    const lib = this.libCandidates(f.size);
    const inBatch = this.batch.filter((b) => b.size === f.size);
    if (!lib.length && !inBatch.length) {
      return this.essenceOnly(f, opts, { verdict: 'new', stage: 1, reasons: ['no file with identical size'], hashedBytes: 0 });
    }
    this.stats.stage1Candidates++;
    f.partial ??= partialHash(f.path, f.size);
    hashed += Math.min(f.size, 2 * PARTIAL_BYTES);
    const lib2 = lib.filter((r) => this.libPartial(r) === f.partial);
    const batch2 = inBatch.filter((b) => (b.partial ??= partialHash(b.path, b.size)) === f.partial);
    if (!lib2.length && !batch2.length) {
      const first = lib[0] ? metaReasons(f, { name: lib[0].source_name, durationMs: lib[0].duration_ms }) : metaReasons(f, inBatch[0]!);
      return this.essenceOnly(f, opts, { verdict: 'distinct_candidate', stage: 2, reasons: [...first, 'partial hash differs'], hashedBytes: hashed });
    }
    this.stats.stage2Candidates++;
    if (!f.sha256) {
      f.sha256 = await fullSha256(f.path);
      hashed += f.size;
      this.stats.fullHashes++;
    }
    const libHit = lib2.find((r) => r.sha256 === f.sha256);
    if (libHit) {
      this.stats.hashedBytes += hashed;
      return {
        verdict: 'duplicate', stage: 3,
        against: { kind: 'library', fileId: libHit.id, assetId: libHit.asset_id, relPath: libHit.rel_path },
        reasons: [...metaReasons(f, { name: libHit.source_name, durationMs: libHit.duration_ms }), 'partial hash equal', 'SHA-256 equal'],
        hashedBytes: hashed,
      };
    }
    for (const b of batch2) {
      if (!b.sha256) {
        b.sha256 = await fullSha256(b.path);
        hashed += b.size;
        this.stats.fullHashes++;
      }
      if (b.sha256 === f.sha256) {
        this.stats.hashedBytes += hashed;
        return { verdict: 'duplicate', stage: 3, against: { kind: 'batch', path: b.path }, reasons: [...metaReasons(f, b), 'partial hash equal', 'SHA-256 equal'], hashedBytes: hashed };
      }
    }
    return this.essenceOnly(f, opts, { verdict: 'distinct_candidate', stage: 3, reasons: ['partial hash equal', 'SHA-256 differs'], hashedBytes: hashed });
  }

  private async essenceOnly(f: FileFacts, opts: { essence?: boolean }, hit: DedupeHit): Promise<DedupeHit> {
    this.stats.hashedBytes += hit.hashedBytes;
    if (!opts.essence) return hit;
    // compare essence only against metadata twins (same duration +-1 ms) to keep it cheap
    if (f.durationMs == null) return hit;
    const twins = this.batch.filter((b) => b.durationMs != null && Math.abs(b.durationMs - f.durationMs!) <= 1);
    const libTwins = this.lib
      ? (this.lib.db.prepare(`SELECT f.id, f.rel_path FROM media_file f JOIN media_asset a ON a.id=f.asset_id
           WHERE a.status='ready' AND a.kind='video' AND f.role='original' AND a.duration_ms BETWEEN ? AND ?`)
          .all(f.durationMs - 1, f.durationMs + 1) as { id: string; rel_path: string }[])
      : [];
    if (!twins.length && !libTwins.length) return hit;
    const e = await essenceHash(f.path);
    this.stats.essenceHashes++;
    for (const r of libTwins) {
      const te = await essenceHashCached({ path: this.lib!.abs(r.rel_path), name: '', size: 0 });
      this.stats.essenceHashes++;
      if (te === e) {
        return { ...hit, verdict: 'same_essence', stage: 4, against: { kind: 'library', fileId: r.id, assetId: '', relPath: r.rel_path }, reasons: [...hit.reasons, 'identical A/V packets, different container bytes – NOT auto-skipped'] };
      }
    }
    for (const t of twins) {
      const te = await essenceHashCached(t);
      this.stats.essenceHashes++;
      if (te === e) {
        return { ...hit, verdict: 'same_essence', stage: 4, against: { kind: 'batch', path: t.path }, reasons: [...hit.reasons, 'identical A/V packets, different container bytes – NOT auto-skipped'] };
      }
    }
    return hit;
  }

  /** register a file as accepted into the batch (call after check() unless verdict==='duplicate') */
  accept(f: FileFacts): void {
    this.batch.push(f);
  }
}

const essenceCache = new Map<string, string>();
async function essenceHashCached(f: FileFacts): Promise<string> {
  let e = essenceCache.get(f.path);
  if (!e) {
    e = await essenceHash(f.path);
    essenceCache.set(f.path, e);
  }
  return e;
}
