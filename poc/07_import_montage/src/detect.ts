/**
 * File-name / layout based classification of card & folder contents (pure functions, no I/O).
 *
 * GoPro (HERO6 .. HERO13, DCIM/1xxGOPRO):
 *   G{X|H}{CC}{NNNN}.MP4   X=HEVC, H=AVC, CC=chapter 01..99, NNNN=recording number
 *   GL{CC}{NNNN}.LRV       low-res proxy of that chapter
 *   G{X|H}{CC}{NNNN}.THM   thumbnail
 *   GS{CC}{NNNN}.360       MAX 360 recording
 *   GOPR{NNNN}.JPG / G{SSS}{NNNN}.JPG / .GPR  photos / bursts / raw
 * GoPro legacy (HERO5 and older): GOPR{NNNN}.MP4 = chapter 1, GP{CC}{NNNN}.MP4 = chapter CC+1.
 * Insta360 (X-series, DCIM/Camera01):
 *   VID_YYYYMMDD_HHMMSS_{LL}_{NNN}.insv   LL=00 (lens 0 / single-file) or 10 (lens 1, older dual-file)
 *   LRV_YYYYMMDD_HHMMSS_{LL}_{NNN}.lrv    low-res proxy
 *   IMG_YYYYMMDD_HHMMSS_{LL}_{NNN}.insp   photo
 *   Studio export: any *.mp4 – classified via ffprobe (2:1 aspect -> equirect_2to1)
 * Garmin: *.fit (header ".FIT" verified by the scanner), usually GARMIN/Activity/.
 * Slopes: *.slopes (zip), *.kmz, *.gpx (creator="Slopes" checked by scanner), *.kml, *.geojson.
 */

export type FileClass =
  | 'gopro_video' | 'gopro_lrv' | 'gopro_thm' | 'gopro_360' | 'gopro_photo'
  | 'insta360_video' | 'insta360_lrv' | 'insta360_photo'
  | 'video' | 'audio' | 'image' | 'graphic' | 'font'
  | 'fit' | 'slopes' | 'kmz' | 'kml' | 'gpx' | 'geojson'
  | 'template' | 'ignore' | 'unknown';

export interface Classified {
  cls: FileClass;
  /** grouping key inside one directory – files with the same key form one import item */
  groupKey?: string;
  /** 1-based chapter number (GoPro) */
  chapter?: number;
  /** HEVC (X) vs AVC (H) for GoPro */
  codecHint?: 'hevc' | 'avc';
  /** Insta360 lens index (00/10) */
  lens?: string;
  /** wall-clock time from the file name (Insta360), local time, no TZ */
  nameTime?: string;
}

const IGNORE = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'get_started_with_gopro.url', 'mvi.cfg']);
const IGNORE_EXT = new Set(['.url', '.ini', '.cfg', '.sav', '.bak', '.partial', '.tmp']);

const AUDIO = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.aif', '.aiff']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.heic', '.tif', '.tiff', '.dng', '.gpr', '.webp', '.exr', '.insp']);
const VIDEO = new Set(['.mp4', '.mov', '.mkv', '.m4v', '.avi', '.mts', '.mxf']);
const FONT = new Set(['.ttf', '.otf', '.woff', '.woff2', '.ttc']);

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}

export function classifyName(name: string): Classified {
  const lower = name.toLowerCase();
  const ext = extOf(name);
  if (IGNORE.has(lower) || IGNORE_EXT.has(ext) || name.startsWith('._')) return { cls: 'ignore' };
  const up = name.toUpperCase();
  let m: RegExpExecArray | null;

  // ---- GoPro (modern) ----
  if ((m = /^G([XH])(\d{2})(\d{4})\.(MP4|THM)$/.exec(up))) {
    return {
      cls: m[4] === 'MP4' ? 'gopro_video' : 'gopro_thm',
      groupKey: `gopro:${m[3]}`,
      chapter: Number(m[2]),
      codecHint: m[1] === 'X' ? 'hevc' : 'avc',
    };
  }
  if ((m = /^GL(\d{2})(\d{4})\.LRV$/.exec(up))) return { cls: 'gopro_lrv', groupKey: `gopro:${m[2]}`, chapter: Number(m[1]) };
  if ((m = /^GS(\d{2})(\d{4})\.360$/.exec(up))) return { cls: 'gopro_360', groupKey: `gopro360:${m[2]}`, chapter: Number(m[1]) };
  // ---- GoPro legacy ----
  if ((m = /^GOPR(\d{4})\.(MP4|LRV|THM)$/.exec(up))) {
    const cls = m[2] === 'MP4' ? 'gopro_video' : m[2] === 'LRV' ? 'gopro_lrv' : 'gopro_thm';
    return { cls, groupKey: `gopro:${m[1]}`, chapter: 1, codecHint: 'avc' };
  }
  if ((m = /^GP(\d{2})(\d{4})\.(MP4|LRV|THM)$/.exec(up))) {
    const cls = m[3] === 'MP4' ? 'gopro_video' : m[3] === 'LRV' ? 'gopro_lrv' : 'gopro_thm';
    return { cls, groupKey: `gopro:${m[2]}`, chapter: Number(m[1]) + 1, codecHint: 'avc' };
  }
  if (/^(GOPR\d{4}|G\d{3}\d{4})\.(JPG|GPR)$/.test(up)) return { cls: 'gopro_photo' };

  // ---- Insta360 ----
  if ((m = /^(VID|LRV|IMG|PRO_VID|PRO_LRV)_(\d{8})_(\d{6})_(\d{2})_(\d{3})\.(INSV|LRV|INSP|MP4)$/.exec(up))) {
    const kind = m[1]!.replace('PRO_', '');
    const t = `${m[2]!.slice(0, 4)}-${m[2]!.slice(4, 6)}-${m[2]!.slice(6, 8)}T${m[3]!.slice(0, 2)}:${m[3]!.slice(2, 4)}:${m[3]!.slice(4, 6)}`;
    const base = { groupKey: `insta360:${m[2]}_${m[3]}_${m[5]}`, lens: m[4], nameTime: t };
    if (kind === 'IMG' || m[6] === 'INSP') return { cls: 'insta360_photo', ...base };
    if (kind === 'LRV' || m[6] === 'LRV') return { cls: 'insta360_lrv', ...base };
    if (m[6] === 'INSV') return { cls: 'insta360_video', ...base };
    // VID_..mp4 = an export that kept the camera name -> flat/2:1 decided by probe
    return { cls: 'video', nameTime: t };
  }

  // ---- telemetry ----
  if (ext === '.fit') return { cls: 'fit' };
  if (ext === '.slopes') return { cls: 'slopes' };
  if (ext === '.kmz') return { cls: 'kmz' };
  if (ext === '.kml') return { cls: 'kml' };
  if (ext === '.gpx') return { cls: 'gpx' };
  if (ext === '.geojson') return { cls: 'geojson' };

  // ---- generic ----
  if (VIDEO.has(ext)) return { cls: 'video' };
  if (AUDIO.has(ext)) return { cls: 'audio' };
  if (IMAGE.has(ext)) return { cls: 'image' };
  if (ext === '.svg') return { cls: 'graphic' };
  if (FONT.has(ext)) return { cls: 'font' };
  if (ext === '.json' && /template|overlay|widget/i.test(name)) return { cls: 'template' };
  if (ext === '.lrv' || ext === '.thm') return { cls: 'ignore' }; // orphan proxies from unknown devices
  return { cls: 'unknown' };
}

/** Map a file class to the library's media_asset.kind. */
export function assetKindOf(cls: FileClass): 'video' | 'audio' | 'image' | 'telemetry' | 'graphic' | 'font' | 'template' | 'map' | null {
  switch (cls) {
    case 'gopro_video': case 'gopro_360': case 'insta360_video': case 'video': return 'video';
    case 'audio': return 'audio';
    case 'gopro_photo': case 'insta360_photo': case 'image': return 'image';
    case 'fit': case 'slopes': case 'gpx': return 'telemetry';
    case 'kmz': case 'kml': case 'geojson': return 'telemetry';
    case 'graphic': return 'graphic';
    case 'font': return 'font';
    case 'template': return 'template';
    default: return null;
  }
}

/** Role of a file inside its group (library media_file.role). */
export function roleOf(cls: FileClass): 'original' | 'low_res' | 'thumbnail' | 'sidecar' {
  if (cls === 'gopro_lrv' || cls === 'insta360_lrv') return 'low_res';
  if (cls === 'gopro_thm') return 'thumbnail';
  return 'original';
}

/** Detect a DCIM card layout and the vendor folders on it. */
export function detectLayout(topLevelDirs: string[], dcimDirs: string[]): { kind: 'gopro' | 'insta360' | 'garmin' | 'generic'; hints: string[] } {
  const hints: string[] = [];
  const top = topLevelDirs.map((d) => d.toUpperCase());
  const dcim = dcimDirs.map((d) => d.toUpperCase());
  if (dcim.some((d) => /^\d{3}GOPRO$/.test(d))) hints.push('DCIM/1xxGOPRO');
  if (top.includes('MISC') && hints.length) hints.push('MISC (GoPro)');
  if (dcim.some((d) => /^CAMERA\d{2}$/.test(d))) hints.push('DCIM/CameraNN (Insta360)');
  if (top.includes('GARMIN')) hints.push('GARMIN/');
  const kind = hints[0]?.includes('GOPRO') ? 'gopro' : hints.some((h) => h.includes('Insta360')) ? 'insta360' : hints.some((h) => h.includes('GARMIN')) ? 'garmin' : 'generic';
  return { kind, hints };
}
