/** Render-job presets for the PoC runs. */
import type { RenderJob } from './scene.ts';
import { STYLE_IDS } from './styles.ts';

const base = (over: Partial<RenderJob> & Pick<RenderJob, 'id' | 'style'>): RenderJob => ({
  resort: 'skicircus', mode: 'full', width: 1920, height: 1080, fps: 30, durationS: 12,
  trackOffsetMs: 10_000, speedup: 6, exaggeration: 1.5,
  camera: { kind: 'follow', follow: { zoom: 14.9, pitch: 60, bearingOffset: 0, lookAheadMs: 2000, centerSmoothMs: 3000 } },
  outputs: ['mp4'], card: true,
  // determinism profile (see FINDINGS): no MSAA (ANGLE/D3D11 MSAA resolve jitters), 2x supersampling instead,
  // warm pass + settle-until-identical capture
  antialias: false, supersample: 2, warmup: true, settle: true,
  ...over,
});

export const PRESETS: Record<string, () => RenderJob[]> = {
  'diag-alpha': () => [base({ id: 'diag_alpha', style: 'topo-light', mode: 'alpha', outputs: ['none'], frames: Array.from({ length: 60 }, (_, k) => k * 6), verifyFrames: [0, 180, 354] })],
  'diag-schematic': () => [base({ id: 'diag_schematic', style: 'schematic-light', outputs: ['none'], frames: Array.from({ length: 60 }, (_, k) => k * 6), verifyFrames: [0, 180, 354] })],
  'diag-topo': () => [base({ id: 'diag_topo', style: 'topo-light', outputs: ['none'], frames: Array.from({ length: 60 }, (_, k) => k * 6), verifyFrames: [0, 180, 354] })],
  'diag-layers': () => [
    { drop: ['hillshade'], id: 'diag_no_hillshade' },
    { drop: ['pistes', 'pistes-casing', 'lifts', 'lifts-casing'], id: 'diag_no_pistes' },
    { drop: ['hillshade', 'pistes', 'pistes-casing', 'lifts', 'lifts-casing'], id: 'diag_bg_only' },
  ].map((d) => ({ ...base({ id: d.id, style: 'schematic-light', outputs: ['none'], frames: Array.from({ length: 20 }, (_, k) => k * 18), verifyFrames: [180] }), dropLayers: d.drop, settle: false }) as RenderJob),
  'diag-aa': () => [
    { ...base({ id: 'diag_noaa_schematic', style: 'schematic-light', outputs: ['none'], frames: Array.from({ length: 20 }, (_, k) => k * 18), verifyFrames: [180] }), antialias: false, settle: false } as RenderJob,
    { ...base({ id: 'diag_noaa_topo', style: 'topo-light', outputs: ['none'], frames: Array.from({ length: 20 }, (_, k) => k * 18), verifyFrames: [180] }), antialias: false, settle: false } as RenderJob,
  ],
  'diag-det': () => [base({ id: 'diag_det_topo', style: 'topo-light', outputs: ['none'], frames: Array.from({ length: 30 }, (_, k) => k * 12), verifyFrames: [0, 180, 348] })],
  smoke: () => [base({ id: 'smoke', style: 'topo-light', durationS: 1, outputs: ['none'] })],
  follow: () => [base({ id: 'follow_topo-light', style: 'topo-light', verifyFrames: [0, 180, 359] })],
  'follow-offline': () => [base({ id: 'follow_topo-light_offline', style: 'topo-light', offline: true, outputs: ['none'], verifyFrames: [0, 180, 359] })],
  alpha: () => [base({ id: 'alpha_overlay', style: 'topo-light', mode: 'alpha', outputs: ['prores4444', 'png'] })],
  keyframes: () => [base({ id: 'keyframes_satellite', style: 'satellite', camera: { kind: 'keyframes', keys: [] } })],
  'follow-dark': () => [base({ id: 'follow_schematic-dark', style: 'schematic-dark' })],
  screens: () => [
    ...STYLE_IDS.map((s) => base({ id: `screen_${s}`, style: s, frames: [180], outputs: ['jpg-still'] })),
    base({ id: 'screen_sportwelt_satellite', resort: 'sportwelt', style: 'satellite', frames: [180], outputs: ['jpg-still'], trackOffsetMs: 60_000 }),
  ],
};
