/**
 * Scene / render-job model: everything needed to render frame i deterministically.
 * Pure data + pure functions (shared by Node, Electron main and the Chromium renderer).
 */
import type { CameraKeyframe, CameraState, Track, FollowOptions } from './camera.ts';
import { followCamera, keyframeCamera, sampleTrack } from './camera.ts';
import type { StyleId } from './styles.ts';

export interface RenderJob {
  id: string;
  resort: string;
  style: StyleId;
  mode: 'full' | 'alpha';
  width: number;
  height: number;
  fps: number;
  durationS: number;
  /** Track time offset (ms after first point) at video t=0 and playback speed factor. */
  trackOffsetMs: number;
  speedup: number;
  exaggeration: number;
  camera: { kind: 'follow'; follow: FollowOptions } | { kind: 'keyframes'; keys: CameraKeyframe[] };
  outputs: ('mp4' | 'prores4444' | 'png' | 'jpg-still' | 'none')[];
  /** Optional subset of frames (e.g. screenshots); default all. */
  frames?: number[];
  /** Frames to render a second time after the pass (determinism check). */
  verifyFrames?: number[];
  offline?: boolean;
  card: boolean;
  /** Determinism / quality profile. */
  antialias?: boolean;
  supersample?: number;
  warmup?: boolean;
  settle?: boolean;
  dropLayers?: string[];
}

export const frameCount = (j: RenderJob): number => Math.round(j.durationS * j.fps);

/** Video frame index -> absolute track time (ms). Integer math on frame index => no float drift. */
export function frameToTrackMs(j: RenderJob, track: Track, frame: number): number {
  return track.points[0].tMs + j.trackOffsetMs + (frame * 1000 * j.speedup) / j.fps;
}

export function cameraFor(j: RenderJob, track: Track, frame: number): CameraState {
  const tMs = frameToTrackMs(j, track, frame);
  if (j.camera.kind === 'follow') return followCamera(track, tMs, j.camera.follow);
  return keyframeCamera(j.camera.keys, (frame * 1000) / j.fps);
}

/** Default keyframe flight over a track: overview -> orbit -> close on the finish. Times are video ms. */
export function defaultKeyframes(track: Track, durationS: number): CameraKeyframe[] {
  const p = track.points;
  let w = 180, e = -180, s = 90, n = -90;
  for (const q of p) { w = Math.min(w, q.lon); e = Math.max(e, q.lon); s = Math.min(s, q.lat); n = Math.max(n, q.lat); }
  const c: [number, number] = [(w + e) / 2, (s + n) / 2];
  const end = sampleTrack(track, p[p.length - 1].tMs);
  const D = durationS * 1000;
  return [
    { tMs: 0, center: c, zoom: 12.6, bearing: 0, pitch: 45 },
    { tMs: D * 0.45, center: c, zoom: 13.3, bearing: 110, pitch: 62 },
    { tMs: D, center: [end.lon, end.lat], zoom: 14.2, bearing: 220, pitch: 70 },
  ];
}
