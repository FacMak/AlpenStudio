/**
 * Source scanner for the import center: walks files/folders (SD cards, camera folders, downloads),
 * classifies files and groups camera-specific structures. Sources are only ever READ.
 */
import fs from 'node:fs';
import path from 'node:path';

export type ScanKind = 'video' | 'audio' | 'image' | 'telemetry' | 'graphic' | 'font' | 'template' | 'map' | 'ignored';

export interface ScanItem {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  kind: ScanKind;
  device: 'gopro' | 'insta360' | 'garmin' | 'slopes' | 'unknown';
  /** GoPro chaptered recording id (e.g. GX01 0257 → '0257'), files of one recording share it */
  recordingId?: string;
  chapter?: number;
  note?: string;
}

const EXT: Record<string, ScanKind> = {
  '.mp4': 'video', '.mov': 'video', '.mkv': 'video', '.m4v': 'video', '.insv': 'video', '.avi': 'video', '.mts': 'video',
  '.wav': 'audio', '.mp3': 'audio', '.m4a': 'audio', '.aac': 'audio', '.flac': 'audio',
  '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.heic': 'image', '.gpr': 'image', '.dng': 'image', '.insp': 'image',
  '.fit': 'telemetry', '.gpx': 'telemetry', '.kml': 'telemetry', '.kmz': 'telemetry', '.geojson': 'telemetry', '.slopes': 'telemetry',
  '.svg': 'graphic', '.ttf': 'font', '.otf': 'font', '.woff2': 'font',
  '.aep': 'template', '.mogrt': 'template', '.drfx': 'template', '.setting': 'template',
  '.pmtiles': 'map', '.mbtiles': 'map',
};

// LRV (GoPro/Insta360 low-res proxy) and THM thumbnails are sidecars; we generate our own proxies.
const SIDE = new Set(['.lrv', '.thm', '.xmp', '.sav', '.dat']);
const SKIP_DIRS = new Set(['$RECYCLE.BIN', 'System Volume Information', '.Trashes', '.Spotlight-V100', 'node_modules', '.git']);

export function classifyFile(file: string): Pick<ScanItem, 'kind' | 'device' | 'recordingId' | 'chapter' | 'note'> {
  const name = path.basename(file);
  const ext = path.extname(name).toLowerCase();
  if (SIDE.has(ext)) return { kind: 'ignored', device: 'unknown', note: 'Sidecar (LRV/THM) – AlpenStudio erzeugt eigene Proxys' };
  if (name.startsWith('.') || name.startsWith('._')) return { kind: 'ignored', device: 'unknown', note: 'versteckte Datei' };
  const kind = EXT[ext] ?? 'ignored';
  let device: ScanItem['device'] = 'unknown';
  let recordingId: string | undefined;
  let chapter: number | undefined;
  const gp = /^G([XHLS])(\d{2})(\d{4})\.(MP4|LRV|THM)$/i.exec(name) ?? /^GOPR(\d{4})\.MP4$/i.exec(name);
  if (gp) {
    device = 'gopro';
    if (gp.length === 5) { chapter = Number(gp[2]); recordingId = gp[3]; } else { chapter = 0; recordingId = gp[1]; }
  } else if (/^(VID|LRV|IMG)_\d{8}_\d{6}_\d{2}_\d{3}\.(insv|insp|mp4)$/i.test(name) || ext === '.insv') {
    device = 'insta360';
  } else if (ext === '.fit') device = 'garmin';
  else if (ext === '.slopes') device = 'slopes';
  return { kind, device, recordingId, chapter, note: kind === 'ignored' ? 'nicht unterstützter Dateityp' : undefined };
}

export function scanPaths(paths: string[], maxFiles = 50_000): ScanItem[] {
  const out: ScanItem[] = [];
  const walk = (p: string) => {
    if (out.length >= maxFiles) return;
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { return; }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(path.basename(p))) return;
      let entries: string[] = [];
      try { entries = fs.readdirSync(p); } catch { return; }
      for (const e of entries.sort()) walk(path.join(p, e));
      return;
    }
    if (!st.isFile()) return;
    out.push({ path: p, name: path.basename(p), size: st.size, mtimeMs: st.mtimeMs, ...classifyFile(p) });
  };
  for (const p of paths) walk(path.resolve(p));
  return out;
}
