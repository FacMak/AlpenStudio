/**
 * Card / folder scanner: walks a source (SD card, camera USB mount, download folder), classifies
 * every file, groups chapters + sidecars into import items and enriches them with metadata
 * (ffprobe + GoPro GPMF light read). Strictly READ-ONLY on the source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { classifyName, detectLayout, assetKindOf, roleOf, type FileClass } from './detect.ts';
import { ffprobe, parseRational, type ProbeResult } from './ffmpeg.ts';
import { readGoProMeta, type GoProMeta } from './gopro_meta.ts';

export interface SourceFile {
  abs: string;
  /** POSIX path relative to scan root */
  rel: string;
  name: string;
  size: number;
  mtimeMs: number;
  cls: FileClass;
  chapter?: number;
}

export interface MediaMeta {
  durationMs?: number;
  width?: number;
  height?: number;
  fpsNum?: number;
  fpsDen?: number;
  codec?: string;
  pixFmt?: string;
  audio?: { codec?: string; sampleRate?: number; channels?: number } | null;
  /** container creation_time as stored (GoPro: local wall clock labelled as UTC!) */
  creationTimeTag?: string;
  projection?: 'flat' | 'equirect_2to1';
  hasGpmd?: boolean;
}

export interface DeviceGuess {
  vendor: 'gopro' | 'insta360' | 'garmin' | 'slopes' | 'other';
  model?: string;
  serialHash?: string;
  firmware?: string;
  confidence: 'metadata' | 'filename' | 'none';
}

export interface ImportItem {
  /** deterministic per scan: sha256(rel of primary) */
  key: string;
  kind: NonNullable<ReturnType<typeof assetKindOf>>;
  cls: FileClass;
  device: DeviceGuess;
  /** ordered chapters (1 entry for non-chaptered files) */
  chapters: SourceFile[];
  sidecars: { role: 'low_res' | 'thumbnail' | 'sidecar'; file: SourceFile }[];
  meta: MediaMeta;
  /** best capture start: GPS UTC > camera clock (naive) > file mtime */
  captured: { utcMs: number; source: 'gps' | 'camera_clock' | 'filename' | 'file_mtime'; note?: string };
  totalBytes: number;
  warnings: string[];
  probe?: { primary: ProbeResult; gopro?: GoProMeta };
}

export interface ScanResult {
  root: string;
  layout: ReturnType<typeof detectLayout>;
  items: ImportItem[];
  ignored: string[];
  unknown: string[];
  orphanSidecars: string[];
  ms: number;
}

export interface ScanOptions {
  /** run ffprobe / GPMF (default true) – false gives a fast name-only listing */
  probe?: boolean;
  /** max directory depth (default 8) */
  maxDepth?: number;
}

function walk(root: string, maxDepth: number): SourceFile[] {
  const out: SourceFile[] = [];
  const rec = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (/^(\$RECYCLE\.BIN|System Volume Information|\.Trashes|\.Spotlight-V100|\.fseventsd)$/i.test(e.name)) continue;
        rec(abs, depth + 1);
      } else if (e.isFile()) {
        const st = fs.statSync(abs);
        const c = classifyName(e.name);
        out.push({
          abs, rel: path.relative(root, abs).split(path.sep).join('/'), name: e.name, size: st.size,
          mtimeMs: st.mtimeMs, cls: c.cls, chapter: c.chapter,
        });
      }
    }
  };
  rec(root, 0);
  return out;
}

function readHead(file: string, n: number): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(n);
    const got = fs.readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
}

/** content sniffing for ambiguous telemetry extensions */
export function sniff(file: SourceFile): { ok: boolean; vendor?: DeviceGuess['vendor']; note?: string; timeUtcMs?: number } {
  if (file.cls === 'fit') {
    const h = readHead(file.abs, 14);
    const ok = h.length >= 12 && h.subarray(8, 12).toString('latin1') === '.FIT';
    return { ok, vendor: ok ? 'garmin' : undefined, note: ok ? undefined : 'no .FIT signature' };
  }
  if (file.cls === 'slopes' || file.cls === 'kmz') {
    const h = readHead(file.abs, 4);
    const ok = h.length === 4 && h.readUInt32LE(0) === 0x04034b50;
    return { ok, vendor: file.cls === 'slopes' ? 'slopes' : undefined, note: ok ? undefined : 'not a zip container' };
  }
  if (file.cls === 'gpx' || file.cls === 'kml') {
    const s = readHead(file.abs, 2048).toString('utf8');
    const creator = /creator="([^"]*)"/i.exec(s)?.[1] ?? '';
    const t = /<time>([^<]+)<\/time>/i.exec(s)?.[1];
    return {
      ok: /<(gpx|kml)\b/i.test(s),
      vendor: /slopes/i.test(creator) ? 'slopes' : /garmin|fenix|connect/i.test(creator) ? 'garmin' : undefined,
      timeUtcMs: t ? Date.parse(t) : undefined,
      note: creator ? `creator="${creator}"` : undefined,
    };
  }
  return { ok: true };
}

function itemKey(rel: string): string {
  return createHash('sha256').update(rel).digest('hex').slice(0, 16);
}

export function toMediaMeta(p: ProbeResult): MediaMeta {
  const v = p.streams.find((s) => s.codec_type === 'video' && s.codec_name !== 'mjpeg' && s.codec_name !== 'png');
  const a = p.streams.find((s) => s.codec_type === 'audio');
  const fps = parseRational(v?.avg_frame_rate) ?? parseRational(v?.r_frame_rate);
  const dur = Number(p.format.duration);
  const m: MediaMeta = {
    durationMs: Number.isFinite(dur) ? Math.round(dur * 1000) : undefined,
    width: v?.width, height: v?.height, fpsNum: fps?.num, fpsDen: fps?.den,
    codec: v?.codec_name, pixFmt: v?.pix_fmt,
    audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: a.channels } : null,
    creationTimeTag: p.format.tags?.creation_time ?? v?.tags?.creation_time,
    hasGpmd: p.streams.some((s) => s.codec_tag_string === 'gpmd'),
  };
  if (v?.width && v?.height) {
    const spherical = (v.side_data_list ?? []).some((d) => JSON.stringify(d).toLowerCase().includes('spherical'));
    m.projection = spherical || Math.abs(v.width / v.height - 2) < 0.01 ? 'equirect_2to1' : 'flat';
  }
  return m;
}

/** "2026-11-25T10:15:00.000000Z" written by a GoPro is local time mislabelled as UTC. */
function naiveToMs(tag: string): number {
  return Date.parse(tag.endsWith('Z') ? tag : tag + 'Z');
}

export async function scanSource(root: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const t0 = performance.now();
  root = path.resolve(root);
  const files = walk(root, opts.maxDepth ?? 8);
  const top = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const dcimDir = top.find((d) => d.toUpperCase() === 'DCIM');
  const dcim = dcimDir ? fs.readdirSync(path.join(root, dcimDir)) : [];
  const layout = detectLayout(top, dcim);

  const ignored: string[] = [];
  const unknown: string[] = [];
  const groups = new Map<string, SourceFile[]>();
  const singles: SourceFile[] = [];
  for (const f of files) {
    if (f.cls === 'ignore') { ignored.push(f.rel); continue; }
    if (f.cls === 'unknown') { unknown.push(f.rel); continue; }
    const c = classifyName(f.name);
    if (c.groupKey) {
      const k = `${path.posix.dirname(f.rel)}|${c.groupKey}`;
      const g = groups.get(k) ?? [];
      g.push(f);
      groups.set(k, g);
    } else singles.push(f);
  }

  const items: ImportItem[] = [];
  const orphanSidecars: string[] = [];
  for (const [, g] of groups) {
    const mains = g.filter((f) => roleOf(f.cls) === 'original').sort((a, b) => (a.chapter ?? 1) - (b.chapter ?? 1) || a.name.localeCompare(b.name));
    const side = g.filter((f) => roleOf(f.cls) !== 'original');
    if (!mains.length) { orphanSidecars.push(...side.map((s) => s.rel)); continue; }
    // Insta360 older dual-lens: _00_ and _10_ are two halves of ONE recording -> keep as "chapters" of lens
    const warnings: string[] = [];
    const chNums = mains.map((m) => m.chapter ?? 1);
    if (mains[0]!.cls === 'gopro_video') {
      for (let i = 0; i < chNums.length; i++) if (chNums[i] !== i + 1) { warnings.push(`chapter gap: expected ${i + 1}, found ${chNums[i]} – recording incomplete on this card`); break; }
      const fam = mains.map((m) => m.name.slice(0, 2).toUpperCase()).filter((p) => p === 'GX' || p === 'GH');
      if (new Set(fam).size > 1) warnings.push('mixed GX/GH chapter prefixes');
    }
    items.push(makeItem(mains, side.map((f) => ({ role: roleOf(f.cls) as 'low_res' | 'thumbnail' | 'sidecar', file: f })), warnings));
  }
  for (const f of singles) {
    const s = sniff(f);
    const it = makeItem([f], [], s.ok ? [] : [`content check failed: ${s.note}`]);
    if (s.vendor) it.device = { vendor: s.vendor, confidence: 'metadata' };
    if (s.timeUtcMs !== undefined && Number.isFinite(s.timeUtcMs)) it.captured = { utcMs: s.timeUtcMs, source: 'gps', note: 'first <time> in track' };
    items.push(it);
  }

  if (opts.probe ?? true) {
    for (const it of items) await enrich(it);
  }
  items.sort((a, b) => a.captured.utcMs - b.captured.utcMs || a.chapters[0]!.rel.localeCompare(b.chapters[0]!.rel));
  return { root, layout, items, ignored, unknown, orphanSidecars, ms: performance.now() - t0 };
}

function makeItem(chapters: SourceFile[], sidecars: ImportItem['sidecars'], warnings: string[]): ImportItem {
  const p = chapters[0]!;
  const vendor: DeviceGuess['vendor'] = p.cls.startsWith('gopro') ? 'gopro' : p.cls.startsWith('insta360') ? 'insta360' : 'other';
  return {
    key: itemKey(p.rel),
    kind: assetKindOf(p.cls)!,
    cls: p.cls,
    device: { vendor, confidence: vendor === 'other' ? 'none' : 'filename' },
    chapters,
    sidecars,
    meta: {},
    captured: { utcMs: Math.round(p.mtimeMs), source: 'file_mtime' },
    totalBytes: chapters.reduce((s, f) => s + f.size, 0) + sidecars.reduce((s, x) => s + x.file.size, 0),
    warnings,
  };
}

async function enrich(it: ImportItem): Promise<void> {
  if (it.kind !== 'video' && it.kind !== 'audio') return;
  const p = it.chapters[0]!;
  try {
    const pr = await ffprobe(p.abs);
    it.meta = toMediaMeta(pr);
    it.probe = { primary: pr };
    if (it.chapters.length > 1) {
      let total = it.meta.durationMs ?? 0;
      for (const c of it.chapters.slice(1)) {
        const cp = toMediaMeta(await ffprobe(c.abs));
        total += cp.durationMs ?? 0;
        if (cp.width !== it.meta.width || cp.fpsNum !== it.meta.fpsNum || cp.codec !== it.meta.codec) it.warnings.push(`chapter ${c.name} has different format`);
      }
      it.meta.durationMs = total;
    }
    if (it.meta.creationTimeTag) {
      it.captured = {
        utcMs: naiveToMs(it.meta.creationTimeTag),
        source: 'camera_clock',
        note: it.device.vendor === 'gopro' ? 'GoPro creation_time is local wall clock without TZ – needs skiday TZ' : undefined,
      };
    }
  } catch (e) {
    it.warnings.push(`ffprobe failed: ${(e as Error).message.split('\n')[0]}`);
  }
  if (it.cls === 'gopro_video' || it.meta.hasGpmd) {
    try {
      const g = readGoProMeta(p.abs);
      it.probe = { ...(it.probe as { primary: ProbeResult }), gopro: g };
      it.device = { vendor: 'gopro', model: g.model, serialHash: g.serialHash, firmware: g.firmware, confidence: g.model ? 'metadata' : 'filename' };
      if (g.utcStartMs !== undefined && g.utcMethod === 'GPSU') it.captured = { utcMs: g.utcStartMs, source: 'gps' };
      else if (g.utcStartMs !== undefined && it.captured.source === 'file_mtime') it.captured = { utcMs: g.utcStartMs, source: 'gps', note: 'GPSU without fix – low confidence' };
    } catch (e) {
      it.warnings.push(`GPMF read failed: ${(e as Error).message}`);
    }
  }
  if (it.cls === 'insta360_video' || it.cls === 'insta360_lrv') {
    it.device = { vendor: 'insta360', confidence: 'filename' };
    it.warnings.push('.insv is dual-fisheye raw – PoC 6 workflow expects the 2:1 Studio export; .insv imported as archive original');
  }
  if (it.meta.projection === 'equirect_2to1' && it.cls === 'video' && /^(VID|PRO_VID)_\d{8}_\d{6}_/i.test(p.name)) {
    it.device = { vendor: 'insta360', confidence: 'filename', model: it.device.model };
  }
}
