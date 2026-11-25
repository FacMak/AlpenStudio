// Renderer: MapLibre GL JS scene, deterministic per-frame state -> idle -> capture.
import * as maplibregl from '../node_modules/maplibre-gl/dist/maplibre-gl.mjs';
import { buildStyle, DIFFICULTY_COLORS, STYLE_NAMES } from '../src/styles.ts';
import { cameraFor, frameCount, frameToTrackMs } from '../src/scene.ts';
import type { RenderJob } from '../src/scene.ts';
import { sampleTrack, trackPrefix, runStats } from '../src/camera.ts';
import type { Track } from '../src/camera.ts';
import { drawRunCard } from '../src/card.ts';
import { weatherAt } from '../src/weather.ts';

declare const tlmy: any;

const WMO: Record<number, string> = { 0: 'klar', 1: 'heiter', 2: 'wolkig', 3: 'bedeckt', 45: 'Nebel', 48: 'Nebel', 71: 'leichter Schneefall', 73: 'Schneefall', 75: 'starker Schneefall', 85: 'Schneeschauer' };

async function main(): Promise<void> {
  const { job, track, pistes, lifts, weather, attribution } = (await tlmy.getJob()) as { job: RenderJob; track: Track; pistes: unknown; lifts: unknown; weather: any; attribution: string[] };
  const el = document.getElementById('map')!;
  el.style.width = `${job.width}px`;
  el.style.height = `${job.height}px`;
  const route = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track.points.map((p) => [p.lon, p.lat]) } };
  const style = buildStyle({ style: job.style, mode: job.mode, exaggeration: job.exaggeration, pistes, lifts, route });
  const drop: string[] = (job as any).dropLayers ?? [];
  (style as any).layers = (style as any).layers.filter((l: any) => !drop.includes(l.id));
  const cam0 = cameraFor(job, track, (job.frames ?? [0])[0]);
  // import.meta.url-based worker discovery only works for http(s); point it at our app scheme
  (maplibregl as any).setWorkerUrl(new URL('../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url).href);
  const tLoad = performance.now();
  const map = new (maplibregl as any).Map({
    container: el, style, center: cam0.center, zoom: cam0.zoom, bearing: cam0.bearing, pitch: cam0.pitch,
    interactive: false, pixelRatio: (job as any).supersample ?? 1, fadeDuration: 0, attributionControl: false, maxPitch: 85,
    canvasContextAttributes: { preserveDrawingBuffer: true, antialias: (job as any).antialias !== false },
    maxTileCacheSize: 2000,
  });
  map.on('error', (e: any) => tlmy.log('map error: ' + (e?.error?.message ?? e)));
  await new Promise((ok, fail) => { const to = setTimeout(() => fail(new Error('load timeout')), 90_000); map.once('load', () => { clearTimeout(to); ok(null); }); });
  const loadMs = performance.now() - tLoad;
  const canvas = map.getCanvas() as HTMLCanvasElement;
  const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  const glInfo = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
  tlmy.log(`GL: ${glInfo}; canvas ${canvas.width}x${canvas.height}; load ${loadMs.toFixed(0)} ms; style ${STYLE_NAMES[job.style]}`);

  const out = document.createElement('canvas');
  out.width = job.width;
  out.height = job.height;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  const dark = job.style.endsWith('dark') || job.style === 'satellite';
  const diff = String(track.meta?.['difficulty'] ?? 'unknown');
  const synthetic = (track.quality ?? []).some((q) => q === 5);
  const clockFmt = new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const waitIdle = () => new Promise<void>((ok, fail) => {
    const to = setTimeout(() => fail(new Error('idle timeout')), 60_000);
    map.once('idle', () => { clearTimeout(to); ok(); });
    map.triggerRepaint();
  });

  const settle = (job as any).settle !== false;
  const MAX_SETTLE = 6;
  const settleHist: Record<number, number> = {}; // repaint iterations needed -> frame count (MAX_SETTLE = not converged)
  const probe = document.createElement('canvas');
  probe.width = job.width;
  probe.height = job.height;
  const pctx = probe.getContext('2d', { willReadFrequently: true })!;
  const grab = (): Uint32Array => {
    pctx.clearRect(0, 0, job.width, job.height);
    pctx.drawImage(canvas, 0, 0, job.width, job.height);
    return new Uint32Array(pctx.getImageData(0, 0, job.width, job.height).data.buffer);
  };
  const equal = (a: Uint32Array, b: Uint32Array): boolean => {
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
    return true;
  };
  async function renderFrame(i: number, verify: boolean): Promise<void> {
    const t0 = performance.now();
    const tMs = frameToTrackMs(job, track, i);
    const cam = cameraFor(job, track, i);
    map.jumpTo(cam);
    const s = sampleTrack(track, tMs);
    map.getSource('route-done').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: trackPrefix(track, tMs) } });
    map.getSource('rider').setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
    await waitIdle();
    // Settle pass: the camera's ground-clamped centre elevation is computed at jumpTo time from
    // whatever DEM tiles are loaded then. Re-apply the identical camera once DEM tiles are in,
    // until the transform no longer changes (bounded) -> result independent of cache history.
    // Stable capture: MapLibre may still change pixels after 'idle' (DEM border backfill ->
    // hillshade/terrain re-prepare, ground-clamped centre elevation from late DEM tiles).
    // Re-apply the identical camera and repaint until two consecutive frames are bit-identical.
    if (settle) {
      let prev = grab();
      let k = 0;
      for (; k < MAX_SETTLE; k++) {
        map.jumpTo(cam);
        await waitIdle();
        const cur = grab();
        if (equal(prev, cur)) break;
        prev = cur;
      }
      settleHist[k] = (settleHist[k] ?? 0) + 1;
    }
    const t1 = performance.now();
    ctx.clearRect(0, 0, job.width, job.height);
    ctx.drawImage(canvas, 0, 0, job.width, job.height);
    if (job.card) {
      const st = runStats(track, tMs);
      const w = weather ? weatherAt(weather, tMs) : undefined;
      drawRunCard(ctx, job.width, job.height, {
        pisteName: String(track.meta?.['piste'] ?? 'Run'), difficulty: diff, difficultyColor: DIFFICULTY_COLORS[diff] ?? '#888',
        speedKmh: s.speed * 3.6, maxSpeedKmh: st.maxSpeed * 3.6, altitudeM: s.ele, distanceKm: st.distanceM / 1000, dropM: st.dropM,
        elapsedS: st.elapsedMs / 1000, clockLocal: clockFmt.format(new Date(tMs)),
        dataBadge: synthetic ? 'SYNTHETISCH' : undefined,
        weather: w && w.temperatureC !== null ? { text: `${w.temperatureC.toFixed(1)} °C · ${WMO[w.weatherCode ?? -1] ?? 'WMO ' + w.weatherCode} · Wolken ${w.cloudCoverPct}%`, badge: 'modelliert' } : undefined,
        attribution, dark, drawFooter: job.mode === 'full',
      });
    }
    const img = ctx.getImageData(0, 0, job.width, job.height);
    const t2 = performance.now();
    await tlmy.sendFrame({ i, verify, waitMs: t1 - t0, captureMs: t2 - t1, totalMs: t2 - t0 }, img.data.buffer);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const frames = job.frames ?? Array.from({ length: frameCount(job) }, (_, k) => k);
  let warmupMs = 0;
  if ((job as any).warmup) {
    // warm pass: visit every camera once so all DEM/raster tiles (incl. neighbours for DEM backfill)
    // are resident before capturing -> capture no longer depends on visiting order
    const w0 = performance.now();
    for (const i of frames) { map.jumpTo(cameraFor(job, track, i)); await waitIdle(); }
    warmupMs = performance.now() - w0;
  }
  for (const i of frames) await renderFrame(i, false);
  // determinism: re-render selected frames in reverse order after the camera has moved elsewhere
  for (const i of [...(job.verifyFrames ?? [])].reverse()) { await renderFrame(i, true); await renderFrame(i, true); }
  await tlmy.done({ gl: glInfo, loadMs: Math.round(loadMs), settleIterations: settleHist, warmupMs: Math.round(warmupMs) });
}

main().catch((e) => { tlmy.log('FATAL ' + (e?.stack ?? e)); tlmy.done({ error: String(e) }); });
