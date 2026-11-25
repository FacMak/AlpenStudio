/**
 * Non-destructive linear sequence (one video track, hard cuts, original audio or mute).
 * Persisted in the library's `sequence` / `sequence_item` tables – originals are only referenced
 * by asset id, never touched. Timing math is pure and frame-exact (rational fps, no floats in
 * the frame grid).
 */
import { tx, uuidv7, type Library } from '../../../packages/engine/src/library/index.ts';
import type { Rational } from './ffmpeg.ts';

export interface SequenceItem {
  id: string;
  assetId: string;
  inMs: number;
  outMs: number;
  audio: 'original' | 'mute';
  widgetSetId: string | null;
}

export interface Sequence {
  id: string;
  projectId: string;
  name: string;
  /** null = take from first clip */
  width: number | null;
  height: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
  settings: Record<string, unknown>;
  items: SequenceItem[];
}

export interface AssetInfo {
  id: string;
  path: string; // absolute, resolved from library rel_path at render time
  durationMs: number;
  width: number;
  height: number;
  fps: Rational;
  hasAudio: boolean;
  codec?: string;
}

// ---------------- persistence ----------------

export function ensureProject(lib: Library, name: string): string {
  const r = lib.db.prepare('SELECT id FROM project WHERE name=?').get(name) as { id: string } | undefined;
  if (r) return r.id;
  const id = uuidv7();
  lib.db.prepare('INSERT INTO project(id,name,created_utc_ms,updated_utc_ms) VALUES (?,?,?,?)').run(id, name, Date.now(), Date.now());
  return id;
}

export function newSequence(projectId: string, name: string): Sequence {
  return { id: uuidv7(), projectId, name, width: null, height: null, fpsNum: null, fpsDen: null, settings: {}, items: [] };
}

export function addItem(seq: Sequence, assetId: string, inMs: number, outMs: number, audio: 'original' | 'mute' = 'original', at?: number): SequenceItem {
  // schema stores integer ms (STRICT INTEGER). 1 ms < half a frame up to 480 fps -> snapping stays unambiguous
  inMs = Math.round(inMs);
  outMs = Math.round(outMs);
  if (!(outMs > inMs) || inMs < 0) throw new Error(`invalid in/out ${inMs}/${outMs}`);
  const it: SequenceItem = { id: uuidv7(), assetId, inMs, outMs, audio, widgetSetId: null };
  seq.items.splice(at ?? seq.items.length, 0, it);
  return it;
}

export function moveItem(seq: Sequence, from: number, to: number): void {
  const [it] = seq.items.splice(from, 1);
  if (!it) throw new Error('no such item');
  seq.items.splice(to, 0, it);
}

export function saveSequence(lib: Library, seq: Sequence): void {
  tx(lib.db, () => {
    lib.db.prepare(`INSERT INTO sequence(id,project_id,name,width,height,fps_num,fps_den,settings_json,updated_utc_ms) VALUES (?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET name=excluded.name,width=excluded.width,height=excluded.height,fps_num=excluded.fps_num,
                    fps_den=excluded.fps_den,settings_json=excluded.settings_json,updated_utc_ms=excluded.updated_utc_ms`)
      .run(seq.id, seq.projectId, seq.name, seq.width, seq.height, seq.fpsNum, seq.fpsDen, JSON.stringify(seq.settings), Date.now());
    // positions are UNIQUE per sequence -> rewrite the list atomically
    lib.db.prepare('DELETE FROM sequence_item WHERE sequence_id=?').run(seq.id);
    const ins = lib.db.prepare('INSERT INTO sequence_item(id,sequence_id,position,asset_id,in_ms,out_ms,audio,widget_set_id) VALUES (?,?,?,?,?,?,?,?)');
    seq.items.forEach((it, i) => ins.run(it.id, seq.id, i, it.assetId, it.inMs, it.outMs, it.audio, it.widgetSetId));
  });
}

export function loadSequence(lib: Library, id: string): Sequence {
  const s = lib.db.prepare('SELECT * FROM sequence WHERE id=?').get(id) as Record<string, unknown> | undefined;
  if (!s) throw new Error(`sequence ${id} not found`);
  const items = lib.db.prepare('SELECT * FROM sequence_item WHERE sequence_id=? ORDER BY position').all(id) as Record<string, unknown>[];
  return {
    id, projectId: s.project_id as string, name: s.name as string,
    width: s.width as number | null, height: s.height as number | null, fpsNum: s.fps_num as number | null, fpsDen: s.fps_den as number | null,
    settings: JSON.parse(s.settings_json as string),
    items: items.map((r) => ({ id: r.id as string, assetId: r.asset_id as string, inMs: r.in_ms as number, outMs: r.out_ms as number, audio: r.audio as 'original' | 'mute', widgetSetId: (r.widget_set_id as string | null) ?? null })),
  };
}

/** Resolve asset render info from the library (original file, probe metadata). */
export function assetInfo(lib: Library, assetId: string): AssetInfo {
  const a = lib.db.prepare(`SELECT a.duration_ms, a.width, a.height, a.fps_num, a.fps_den, a.codec, a.probe_json, f.rel_path
                            FROM media_asset a JOIN media_file f ON f.asset_id=a.id AND f.role='original'
                            WHERE a.id=? AND a.status='ready' ORDER BY f.rel_path LIMIT 1`).get(assetId) as Record<string, unknown> | undefined;
  if (!a) throw new Error(`asset ${assetId} not ready / offline`);
  const probe = JSON.parse(a.probe_json as string) as { ffprobe?: { streams?: { codec_type: string }[] } };
  return {
    id: assetId, path: lib.abs(a.rel_path as string), durationMs: a.duration_ms as number,
    width: a.width as number, height: a.height as number, fps: { num: a.fps_num as number, den: a.fps_den as number },
    hasAudio: !!probe.ffprobe?.streams?.some((s) => s.codec_type === 'audio'), codec: a.codec as string,
  };
}

// ---------------- timing (pure) ----------------

export interface OutputFormat {
  width: number;
  height: number;
  fps: Rational;
  sampleRate: number;
}

export function resolveFormat(seq: Sequence, first: AssetInfo | undefined): OutputFormat {
  if (!first && (seq.width == null || seq.fpsNum == null)) throw new Error('empty sequence without explicit format');
  return {
    width: seq.width ?? first!.width,
    height: seq.height ?? first!.height,
    fps: seq.fpsNum != null && seq.fpsDen != null ? { num: seq.fpsNum, den: seq.fpsDen } : first!.fps,
    sampleRate: 48000,
  };
}

export interface Segment {
  index: number;
  item: SequenceItem;
  asset: AssetInfo;
  /** in/out snapped to the SOURCE frame grid */
  srcInFrame: number;
  srcOutFrame: number;
  srcInS: number;
  srcDurS: number;
  /** placement on the OUTPUT frame grid */
  outStartFrame: number;
  outFrames: number;
  /** audio samples at output rate, cumulative-rounded so A and V never drift apart */
  outStartSample: number;
  outSamples: number;
  muted: boolean;
}

export interface Timeline {
  format: OutputFormat;
  segments: Segment[];
  totalFrames: number;
  totalSamples: number;
  totalS: number;
  warnings: string[];
}

/** frame index of time t (ms) on grid num/den, rounded to nearest frame start */
export const msToFrame = (ms: number, fps: Rational) => Math.round((ms * fps.num) / (fps.den * 1000));
export const frameToS = (f: number, fps: Rational) => (f * fps.den) / fps.num;

export function buildTimeline(seq: Sequence, assets: Map<string, AssetInfo>): Timeline {
  const warnings: string[] = [];
  const first = seq.items[0] ? assets.get(seq.items[0].assetId) : undefined;
  const fmt = resolveFormat(seq, first);
  const segs: Segment[] = [];
  let cumS = 0; // exact sum of snapped source durations
  let outFrameEnd = 0;
  let outSampleEnd = 0;
  seq.items.forEach((item, index) => {
    const asset = assets.get(item.assetId);
    if (!asset) throw new Error(`asset ${item.assetId} missing (offline?)`);
    const maxFrame = msToFrame(asset.durationMs, asset.fps);
    let srcInFrame = msToFrame(item.inMs, asset.fps);
    let srcOutFrame = msToFrame(item.outMs, asset.fps);
    if (srcOutFrame > maxFrame) { warnings.push(`item ${index}: out ${item.outMs} ms beyond clip end – clamped`); srcOutFrame = maxFrame; }
    if (srcInFrame >= srcOutFrame) { warnings.push(`item ${index}: empty after snapping – skipped`); return; }
    srcInFrame = Math.max(0, srcInFrame);
    const srcInS = frameToS(srcInFrame, asset.fps);
    const srcDurS = frameToS(srcOutFrame - srcInFrame, asset.fps);
    cumS += srcDurS;
    const fEnd = Math.round((cumS * fmt.fps.num) / fmt.fps.den);
    const outFrames = fEnd - outFrameEnd;
    if (outFrames <= 0) { warnings.push(`item ${index}: shorter than one output frame – skipped`); return; }
    const sEnd = Math.round((fEnd * fmt.fps.den * fmt.sampleRate) / fmt.fps.num);
    const fpsRatio = (asset.fps.num / asset.fps.den) / (fmt.fps.num / fmt.fps.den);
    if (Math.abs(fpsRatio - Math.round(fpsRatio)) > 1e-6 && Math.abs(1 / fpsRatio - Math.round(1 / fpsRatio)) > 1e-6) {
      warnings.push(`item ${index}: non-integer fps ratio ${asset.fps.num}/${asset.fps.den} -> ${fmt.fps.num}/${fmt.fps.den} (frame duplication/drop pattern)`);
    }
    segs.push({
      index, item, asset, srcInFrame, srcOutFrame, srcInS, srcDurS,
      outStartFrame: outFrameEnd, outFrames, outStartSample: outSampleEnd, outSamples: sEnd - outSampleEnd,
      muted: item.audio === 'mute' || !asset.hasAudio,
    });
    outFrameEnd = fEnd;
    outSampleEnd = sEnd;
  });
  return { format: fmt, segments: segs, totalFrames: outFrameEnd, totalSamples: outSampleEnd, totalS: frameToS(outFrameEnd, fmt.fps), warnings };
}
