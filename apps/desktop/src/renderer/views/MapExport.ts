/**
 * Offscreen map export (runs in a hidden offscreen window, hash #map-export).
 * Determinism profile from PoC 4: antialias off, 2× supersampling, warm-up pass over all cameras,
 * settle loop until two consecutive captures are bit-identical.
 */
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { buildStyle, DIFFICULTY_COLORS } from '@alpenstudio/engine/maps/styles.ts';
import { cameraFor, frameCount, frameToTrackMs, type RenderJob } from '@alpenstudio/engine/maps/scene.ts';
import { sampleTrack, trackPrefix, runStats, type Track } from '@alpenstudio/engine/maps/camera.ts';
import { drawRunCard } from '@alpenstudio/engine/maps/card.ts';
import { weatherAt, type WeatherSnapshot } from '@alpenstudio/engine/maps/weather.ts';

type Api = { getJob(): Promise<{ job: RenderJob; track: Track; pistes: unknown; lifts: unknown; weather: WeatherSnapshot | null; attribution: string[] }>; sendFrame(m: unknown, b: ArrayBuffer): Promise<void>; done(i: unknown): Promise<void>; log(m: string): Promise<void> };
const api = (window as unknown as { alpenstudio: { mapExport: Api } }).alpenstudio.mapExport;

export const WMO: Record<number, string> = { 0: 'klar', 1: 'heiter', 2: 'wolkig', 3: 'bedeckt', 45: 'Nebel', 48: 'Nebel', 51: 'Niesel', 61: 'Regen', 71: 'leichter Schneefall', 73: 'Schneefall', 75: 'starker Schneefall', 85: 'Schneeschauer', 86: 'Schneeschauer' };

export async function runMapExport(): Promise<void> {
  try {
    const { job, track, pistes, lifts, weather, attribution } = await api.getJob();
    document.body.style.margin = '0';
    document.body.style.background = 'transparent';
    const el = document.createElement('div');
    el.style.width = `${job.width}px`;
    el.style.height = `${job.height}px`;
    document.body.appendChild(el);
    const route = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track.points.map((p) => [p.lon, p.lat]) } };
    const style = buildStyle({ style: job.style, mode: job.mode, exaggeration: job.exaggeration, pistes, lifts, route });
    maplibregl.setWorkerUrl(workerUrl);
    const cam0 = cameraFor(job, track, 0);
    const map = new maplibregl.Map({
      container: el, style: style as never, center: cam0.center, zoom: cam0.zoom, bearing: cam0.bearing, pitch: cam0.pitch,
      interactive: false, pixelRatio: job.supersample ?? 2, fadeDuration: 0, attributionControl: false, maxPitch: 85,
      canvasContextAttributes: { preserveDrawingBuffer: true, antialias: job.antialias === true }, maxTileCacheSize: 2000,
    } as never);
    map.on('error', (e: { error?: { message?: string } }) => void api.log('map error: ' + (e?.error?.message ?? '')));
    await new Promise((ok, fail) => { const to = setTimeout(() => fail(new Error('load timeout')), 120_000); map.once('load', () => { clearTimeout(to); ok(null); }); });
    const canvas = map.getCanvas();
    const out = document.createElement('canvas');
    out.width = job.width;
    out.height = job.height;
    const ctx = out.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const probe = document.createElement('canvas');
    probe.width = job.width;
    probe.height = job.height;
    const pctx = probe.getContext('2d', { willReadFrequently: true })!;
    const dark = job.style.endsWith('dark') || job.style === 'satellite';
    const diff = String(track.meta?.difficulty ?? 'unknown');
    const flagged = (track.quality ?? []).some((q) => q === 5) ? 'SYNTHETISCH' : (track.quality ?? []).some((q) => q >= 1 && q <= 3) ? 'TEILW. INTERPOLIERT' : undefined;
    const clock = new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const waitIdle = () => new Promise<void>((ok, fail) => { const to = setTimeout(() => fail(new Error('idle timeout')), 90_000); map.once('idle', () => { clearTimeout(to); ok(); }); map.triggerRepaint(); });
    const grab = () => { pctx.clearRect(0, 0, job.width, job.height); pctx.drawImage(canvas, 0, 0, job.width, job.height); return new Uint32Array(pctx.getImageData(0, 0, job.width, job.height).data.buffer); };
    const equal = (a: Uint32Array, b: Uint32Array) => { for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false; return true; };
    const n = frameCount(job);
    if (job.warmup !== false) for (let i = 0; i < n; i += 2) { map.jumpTo(cameraFor(job, track, i)); await waitIdle(); }
    for (let i = 0; i < n; i++) {
      const tMs = frameToTrackMs(job, track, i);
      const cam = cameraFor(job, track, i);
      map.jumpTo(cam);
      const s = sampleTrack(track, tMs);
      (map.getSource('route-done') as unknown as { setData(d: unknown): void }).setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: trackPrefix(track, tMs) } });
      (map.getSource('rider') as unknown as { setData(d: unknown): void }).setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
      await waitIdle();
      if (job.settle !== false) {
        let prev = grab();
        for (let k = 0; k < 6; k++) { map.jumpTo(cam); await waitIdle(); const cur = grab(); if (equal(prev, cur)) break; prev = cur; }
      }
      ctx.clearRect(0, 0, job.width, job.height);
      ctx.drawImage(canvas, 0, 0, job.width, job.height);
      if (job.card) {
        const st = runStats(track, tMs);
        const w = weather ? weatherAt(weather, tMs) : undefined;
        drawRunCard(ctx, job.width, job.height, {
          pisteName: String(track.meta?.piste ?? 'Abfahrt'), difficulty: diff, difficultyColor: DIFFICULTY_COLORS[diff] ?? '#888',
          speedKmh: s.speed * 3.6, maxSpeedKmh: st.maxSpeed * 3.6, altitudeM: s.ele, distanceKm: st.distanceM / 1000, dropM: st.dropM,
          elapsedS: st.elapsedMs / 1000, clockLocal: clock.format(new Date(tMs)), dataBadge: flagged,
          weather: w && w.temperatureC !== null ? { text: `${w.temperatureC.toFixed(1)} °C · ${WMO[w.weatherCode ?? -1] ?? 'WMO ' + w.weatherCode}`, badge: 'modelliert' } : undefined,
          attribution, dark, drawFooter: job.mode === 'full',
        });
      }
      await api.sendFrame({ i }, ctx.getImageData(0, 0, job.width, job.height).data.buffer);
    }
    await api.done({});
  } catch (e) {
    await api.log(String((e as Error).stack ?? e));
    await api.done({ error: (e as Error).message });
  }
}
