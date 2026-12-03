/**
 * Read-through tile cache that doubles as a *project snapshot* folder:
 *
 *   <root>/manifest.json            sources, licences, attribution, counts, sha256 per file
 *   <root>/tiles/<host>/<path>      verbatim upstream bytes (URL -> deterministic relative path)
 *
 * Online mode: cache miss -> fetch upstream (allow-listed hosts only), store, record.
 * Offline mode: cache miss -> null (caller answers 404/504), never touches the network.
 * The folder is portable (relative paths only) and can later be packed into PMTiles/MBTiles.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';

export interface CacheStats { hits: number; misses: number; fetched: number; offlineMisses: number; bytesFetched: number; fetchMs: number; errors: number; }

export interface ManifestEntry { url: string; path: string; sha256: string; bytes: number; contentType: string; fetchedAt: string; }
export interface Manifest {
  format: 'alpenstudio-map-snapshot/1';
  createdAt: string;
  updatedAt: string;
  sources: Record<string, { template: string; licence: string; attribution: string }>;
  entries: Record<string, ManifestEntry>; // key = relative path
  notes?: string[];
}

export const DEFAULT_ALLOWED_HOSTS = ['s3.amazonaws.com', 'mapsneu.wien.gv.at', 'tiles.openfreemap.org'];

/** Map an https URL to a safe, deterministic relative path. Rejects anything outside the allow-list. */
export function urlToRelPath(url: string, allowedHosts: string[] = DEFAULT_ALLOWED_HOSTS): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || !allowedHosts.includes(u.hostname)) return null;
  let segs: string[];
  try { segs = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s)); } catch { return null; }
  // decoded segments may contain spaces/commas (glyph font stacks like "Noto Sans Regular") -> mapped to '_'
  if (segs.length === 0 || segs.some((s) => s === '..' || s === '.' || !/^[A-Za-z0-9 ._,-]+$/.test(s))) return null;
  segs = segs.map((s) => s.replace(/[ ,]/g, '_'));
  // extension-less resources (TileJSON) get a stable suffix so content type and file name are unambiguous
  if (!/\.[A-Za-z0-9]+$/.test(segs[segs.length - 1]!)) segs[segs.length - 1] += '.tilejson.json';
  let rel = ['tiles', u.hostname, ...segs].join('/');
  if (u.search) rel += '__q' + createHash('sha1').update(u.search).digest('hex').slice(0, 12);
  return rel;
}

export function contentTypeFor(path: string): string {
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.jpeg') || path.endsWith('.jpg')) return 'image/jpeg';
  if (path.endsWith('.pbf') || path.endsWith('.mvt')) return 'application/x-protobuf';
  if (path.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

export class TileCache {
  readonly root: string;
  offline: boolean;
  allowedHosts: string[];
  readonly stats: CacheStats = { hits: 0, misses: 0, fetched: 0, offlineMisses: 0, bytesFetched: 0, fetchMs: 0, errors: 0 };
  readonly manifest: Manifest;
  private fetcher: (url: string) => Promise<Response>;
  private inflight = new Map<string, Promise<{ body: Uint8Array; contentType: string } | null>>();

  constructor(root: string, opts: { offline?: boolean; allowedHosts?: string[]; fetcher?: (url: string) => Promise<Response> } = {}) {
    this.root = root;
    this.offline = opts.offline ?? false;
    this.allowedHosts = opts.allowedHosts ?? DEFAULT_ALLOWED_HOSTS;
    this.fetcher = opts.fetcher ?? ((u) => fetch(u, { headers: { 'User-Agent': 'AlpenStudioPoC/0.1 (private non-commercial test)' } }));
    mkdirSync(root, { recursive: true });
    const mp = join(root, 'manifest.json');
    this.manifest = existsSync(mp)
      ? (JSON.parse(readFileSync(mp, 'utf8')) as Manifest)
      : { format: 'alpenstudio-map-snapshot/1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), sources: {}, entries: {} };
  }

  registerSource(id: string, template: string, licence: string, attribution: string): void {
    this.manifest.sources[id] = { template, licence, attribution };
  }

  private abs(rel: string): string {
    const p = normalize(join(this.root, rel));
    if (!p.startsWith(normalize(this.root) + sep)) throw new Error('path escapes cache root');
    return p;
  }

  /** Returns cached or fetched bytes; null if not allowed / offline miss / upstream error. */
  async get(url: string): Promise<{ body: Uint8Array; contentType: string; status: 'hit' | 'fetched' } | null> {
    const rel = urlToRelPath(url, this.allowedHosts);
    if (!rel) return null;
    const file = this.abs(rel);
    if (existsSync(file)) {
      this.stats.hits++;
      return { body: readFileSync(file), contentType: this.manifest.entries[rel]?.contentType ?? contentTypeFor(rel), status: 'hit' };
    }
    this.stats.misses++;
    if (this.offline) { this.stats.offlineMisses++; return null; }
    let p = this.inflight.get(rel);
    if (!p) {
      p = this.fetchAndStore(url, rel, file);
      this.inflight.set(rel, p);
      p.finally(() => this.inflight.delete(rel));
    }
    const r = await p;
    return r ? { ...r, status: 'fetched' } : null;
  }

  private async fetchAndStore(url: string, rel: string, file: string): Promise<{ body: Uint8Array; contentType: string } | null> {
    const t0 = performance.now();
    try {
      const res = await this.fetcher(url);
      if (!res.ok) { this.stats.errors++; return null; }
      const body = new Uint8Array(await res.arrayBuffer());
      if (body.length > 8 * 1024 * 1024) { this.stats.errors++; return null; }
      const contentType = (res.headers.get('content-type') ?? contentTypeFor(rel)).split(';')[0];
      if (!/^(image\/(png|jpeg|webp)|application\/(x-protobuf|vnd\.mapbox-vector-tile|json|octet-stream))$/.test(contentType)) { this.stats.errors++; return null; }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file + '.part', body);
      renameSync(file + '.part', file);
      this.manifest.entries[rel] = { url, path: rel, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, contentType, fetchedAt: new Date().toISOString() };
      this.stats.fetched++;
      this.stats.bytesFetched += body.length;
      return { body, contentType };
    } catch {
      this.stats.errors++;
      return null;
    } finally {
      this.stats.fetchMs += performance.now() - t0;
    }
  }

  saveManifest(extra?: Partial<Manifest>): void {
    Object.assign(this.manifest, extra ?? {});
    this.manifest.updatedAt = new Date().toISOString();
    const mp = join(this.root, 'manifest.json');
    writeFileSync(mp + '.part', JSON.stringify(this.manifest, null, 1));
    renameSync(mp + '.part', mp);
  }

  /** Verify every manifest entry against its sha256 (snapshot integrity check). */
  verify(): { ok: number; bad: string[]; missing: string[] } {
    const bad: string[] = [], missing: string[] = [];
    let ok = 0;
    for (const e of Object.values(this.manifest.entries)) {
      const f = this.abs(e.path);
      if (!existsSync(f)) { missing.push(e.path); continue; }
      const h = createHash('sha256').update(readFileSync(f)).digest('hex');
      if (h === e.sha256) ok++; else bad.push(e.path);
    }
    return { ok, bad, missing };
  }

  totals(): { files: number; bytes: number } {
    const es = Object.values(this.manifest.entries);
    return { files: es.length, bytes: es.reduce((s, e) => s + e.bytes, 0) };
  }
}
