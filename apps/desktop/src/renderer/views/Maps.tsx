import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { buildStyle, STYLE_IDS, STYLE_NAMES, type StyleId } from '@alpenstudio/engine/maps/styles.ts';
import { followCamera, keyframeCamera, sampleTrack, trackPrefix, runStats, type Track, type CameraKeyframe } from '@alpenstudio/engine/maps/camera.ts';
import { engine, useLoad, fmt } from '../api.ts';
import { useApp, guard } from '../App.tsx';
import { WMO } from './MapExport.ts';

const mapApi = (m: string, ...a: unknown[]) => (window as unknown as { alpenstudio: { map: (m: string, ...a: unknown[]) => Promise<unknown> } }).alpenstudio.map(m, ...a);
const EMPTY = { type: 'FeatureCollection', features: [] };
type CamMode = 'follow' | 'keyframes' | 'free';

export function Maps() {
  const { projectId, project, toast, go } = useApp();
  const pid = projectId!;
  const { data: days } = useLoad(() => engine.listSkidays(), []);
  const { data: runs } = useLoad(() => engine.listRuns(pid), [pid], ['projects-changed']);
  const { data: scenes, reload: reloadScenes } = useLoad(() => engine.listMapScenes(pid), [pid]);
  const day = days?.find((d) => d.id === project?.skidayId);
  const [resort, setResort] = useState<string>(day?.resortId && day.resortId !== 'other' ? day.resortId : 'saalbach');
  const [style, setStyle] = useState<StyleId>('topo-light');
  const [exag, setExag] = useState(1.5);
  const [osm, setOsm] = useState<{ pistes: unknown; lifts: unknown } | null>(null);
  const [loadingOsm, setLoadingOsm] = useState(false);
  const [runId, setRunId] = useState<string>('');
  const [track, setTrack] = useState<Track | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState<CamMode>('follow');
  const [keys, setKeys] = useState<CameraKeyframe[]>([]);
  const [follow, setFollow] = useState({ zoom: 14.9, pitch: 60, lookAheadMs: 2000, centerSmoothMs: 3000, bearingOffset: 0 });
  const [weather, setWeather] = useState<{ samples?: unknown[] } | null>(null);
  const [snap, setSnap] = useState<{ files: number; bytes: number; offline: boolean } | null>(null);
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [speedup, setSpeedup] = useState(1);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const offline = project?.settings.mapsOffline === true;

  useEffect(() => { void mapApi('setProject', pid); }, [pid]);
  useEffect(() => {
    const scene = scenes?.[0];
    if (!scene) return;
    const c = scene.camera as { mode?: CamMode; keys?: CameraKeyframe[]; follow?: typeof follow; runId?: string; resortId?: string; exaggeration?: number };
    setStyle(scene.style as StyleId);
    if (c.mode) setMode(c.mode);
    if (c.keys) setKeys(c.keys);
    if (c.follow) setFollow(c.follow);
    if (c.runId) setRunId(c.runId);
    if (c.resortId) setResort(c.resortId);
    if (c.exaggeration) setExag(c.exaggeration);
  }, [scenes?.[0]?.id]);
  useEffect(() => { if (!runId && runs?.length) setRunId(runs.find((r) => r.kind === 'run')?.id ?? ''); }, [runs]);
  useEffect(() => {
    setLoadingOsm(true);
    mapApi('osm', resort).then((d) => setOsm(d as { pistes: unknown; lifts: unknown })).catch((e: Error) => toast(`OSM-Daten: ${e.message}`, 'err')).finally(() => setLoadingOsm(false));
  }, [resort]);
  useEffect(() => {
    if (!runId) { setTrack(null); return; }
    mapApi('track', pid, runId).then((tr) => { setTrack(tr as Track); setT(0); }).catch((e: Error) => toast(e.message, 'err'));
  }, [runId]);
  useEffect(() => {
    if (!track) return;
    const p0 = track.points[0]!;
    mapApi('weather', pid, p0.lat, p0.lon, new Date(p0.tMs).toISOString().slice(0, 10)).then((w) => setWeather(w as never)).catch(() => setWeather(null));
  }, [track]);
  const refreshSnap = () => { void mapApi('snapshot', pid).then((s) => setSnap(s as never)); };
  useEffect(refreshSnap, [pid, offline]);

  // (re)build map when style / data change
  useEffect(() => {
    if (!el.current || !osm) return;
    maplibregl.setWorkerUrl(workerUrl);
    const route = track ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track.points.map((p) => [p.lon, p.lat]) } } : { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } };
    const st = buildStyle({ style, mode: 'full', exaggeration: exag, pistes: osm.pistes ?? EMPTY, lifts: osm.lifts ?? EMPTY, route });
    if (map.current) { map.current.setStyle(st as never); return; }
    const center = track ? [track.points[0]!.lon, track.points[0]!.lat] : resort === 'saalbach' ? [12.6364, 47.3913] : [13.3922, 47.3434];
    map.current = new maplibregl.Map({ container: el.current, style: st as never, center: center as [number, number], zoom: 13, pitch: 60, maxPitch: 85, attributionControl: { compact: true } } as never);
    map.current.addControl(new maplibregl.NavigationControl({ visualizePitch: true }));
    return undefined;
  }, [osm, style, exag, track]);
  useEffect(() => () => { map.current?.remove(); map.current = null; }, []);

  const dur = track ? track.points[track.points.length - 1]!.tMs - track.points[0]!.tMs : 0;
  // update rider/route/camera for time t
  useEffect(() => {
    const m = map.current;
    if (!m || !track || !m.isStyleLoaded()) return;
    const tMs = track.points[0]!.tMs + t;
    const s = sampleTrack(track, tMs);
    (m.getSource('route-done') as unknown as { setData(d: unknown): void } | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: trackPrefix(track, tMs) } });
    (m.getSource('rider') as unknown as { setData(d: unknown): void } | undefined)?.setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
    if (mode === 'follow') m.jumpTo(followCamera(track, tMs, follow));
    else if (mode === 'keyframes' && keys.length) m.jumpTo(keyframeCamera(keys, t));
  }, [t, track, mode, keys, follow, style]);
  useEffect(() => {
    if (!playing || !track) return;
    let last = performance.now();
    let raf = 0;
    const step = (now: number) => { setT((x) => { const n = x + (now - last) * speedup; return n > dur ? 0 : n; }); last = now; raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, track, speedup, dur]);

  function addKey() {
    const m = map.current;
    if (!m) return;
    const c = m.getCenter();
    setKeys((k) => [...k.filter((x) => Math.abs(x.tMs - t) > 100), { tMs: t, center: [c.lng, c.lat] as [number, number], zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch(), ease: 'smooth' as const }].sort((a, b) => a.tMs - b.tMs));
  }
  async function saveScene() {
    const camera = { mode, keys, follow, runId, resortId: resort, exaggeration: exag };
    await guard(engine.saveMapScene({ id: scenes?.[0]?.id, projectId: pid, style, camera, snapshotRelPath: `projects/${pid}/maps/snapshot` }), toast, 'Kartenszene gespeichert');
    reloadScenes();
    refreshSnap();
  }
  async function exportMap(alpha: boolean) {
    if (!runId) { toast('Zuerst einen Run wählen (Telemetrie → Runs erkennen)', 'err'); return; }
    await saveScene();
    const camera = mode === 'keyframes' && keys.length >= 2 ? { kind: 'keyframes', keys: keys.map((k) => ({ ...k, tMs: k.tMs / speedup })) } : { kind: 'follow', follow };
    const [W, H] = aspect === '16:9' ? [1920, 1080] : [1080, 1920];
    const j = await guard(engine.queueRender({ projectId: pid, preset: { kind: 'map', runId, resortId: resort, style, exaggeration: exag, camera, speedup, alpha, width: W, height: H, fps: 30 } }), toast, `Karten-${alpha ? 'Alpha-' : ''}Export eingereiht`);
    if (j) go('render' as never);
  }
  const cur = track ? sampleTrack(track, track.points[0]!.tMs + t) : null;
  const stats = track ? runStats(track, track.points[0]!.tMs + t) : null;
  const w = weather as { samples?: { tMs?: number; temperatureC?: number | null; weatherCode?: number | null }[] } | null;
  const ws = w?.samples?.[Math.min((w.samples?.length ?? 1) - 1, 10)];

  return (
    <div className="split" style={{ height: '100%' }}>
      <div className="left" style={{ padding: 0, position: 'relative' }}>
        <div ref={el} className="map" style={{ height: '100%', borderRadius: 0 }} />
        {loadingOsm && <div className="notice info" style={{ position: 'absolute', top: 12, left: 12 }}>Lade Pisten & Lifte (OpenStreetMap/Overpass, erster Abruf ~40 s)…</div>}
        {cur && stats && (
          <div className="card" style={{ position: 'absolute', left: 12, bottom: 12, minWidth: 260 }}>
            <b>{runs?.find((r) => r.id === runId)?.name ?? 'Run'}</b>
            <div className="kv small"><div>Geschwindigkeit</div><div>{(cur.speed * 3.6).toFixed(0)} km/h (max {(stats.maxSpeed * 3.6).toFixed(0)})</div><div>Höhe</div><div>{cur.ele.toFixed(0)} m</div><div>Strecke</div><div>{(stats.distanceM / 1000).toFixed(2)} km · ↓ {stats.dropM.toFixed(0)} m</div><div>Uhrzeit</div><div>{fmt.time(cur.tMs)}</div>
              {ws && ws.temperatureC !== null && ws.temperatureC !== undefined && <><div>Wetter</div><div>{ws.temperatureC.toFixed(1)} °C · {WMO[ws.weatherCode ?? -1] ?? ''} <span className="badge warn">modelliert</span></div></>}</div>
          </div>
        )}
      </div>
      <div className="right col">
        <label className="f">Skigebiet<select value={resort} onChange={(e) => setResort(e.target.value)}><option value="saalbach">Skicircus Saalbach Hinterglemm Leogang Fieberbrunn</option><option value="flachau">Salzburger Sportwelt – Flachau</option><option value="zauchensee">Salzburger Sportwelt – Zauchensee</option></select></label>
        <label className="f">Kartenstil<select value={style} onChange={(e) => setStyle(e.target.value as StyleId)}>{STYLE_IDS.map((s) => <option key={s} value={s}>{STYLE_NAMES[s]}</option>)}</select></label>
        <label className="f">Geländeüberhöhung {exag.toFixed(1)}×<input type="range" min={1} max={3} step={0.1} value={exag} onChange={(e) => setExag(Number(e.target.value))} /></label>
        <label className="f">Run<select value={runId} onChange={(e) => setRunId(e.target.value)}><option value="">–</option>{(runs ?? []).filter((r) => r.kind === 'run').map((r) => <option key={r.id} value={r.id}>{r.name} · {fmt.time(r.startUtcMs)} · {fmt.dur(r.endUtcMs - r.startUtcMs)}</option>)}</select></label>
        {!runs?.some((r) => r.kind === 'run') && <div className="notice small">Keine Runs – unter „Telemetrie & Sync → Runs“ erkennen lassen.</div>}
        {track && (
          <>
            <div className="row"><button className="btn sm" onClick={() => setPlaying(!playing)}>{playing ? '⏸' : '▶'}</button><input type="range" style={{ flex: 1 }} min={0} max={dur} value={t} onChange={(e) => setT(Number(e.target.value))} /><span className="small muted">{fmt.dur(t)}</span></div>
            <label className="f">Wiedergabe/Export-Tempo<select value={speedup} onChange={(e) => setSpeedup(Number(e.target.value))}>{[1, 2, 4, 8].map((s) => <option key={s} value={s}>{s}×</option>)}</select></label>
          </>
        )}
        <h3>Kamera</h3>
        <div className="pill-toggle"><button className={mode === 'follow' ? 'on' : ''} onClick={() => setMode('follow')}>Verfolgen</button><button className={mode === 'keyframes' ? 'on' : ''} onClick={() => setMode('keyframes')}>Kamerafahrt</button><button className={mode === 'free' ? 'on' : ''} onClick={() => setMode('free')}>Frei</button></div>
        {mode === 'follow' && (
          <div className="grid g2">
            <label className="f">Zoom {follow.zoom.toFixed(1)}<input type="range" min={12} max={17} step={0.1} value={follow.zoom} onChange={(e) => setFollow({ ...follow, zoom: Number(e.target.value) })} /></label>
            <label className="f">Neigung {follow.pitch}°<input type="range" min={0} max={85} value={follow.pitch} onChange={(e) => setFollow({ ...follow, pitch: Number(e.target.value) })} /></label>
            <label className="f">Blickwinkel {follow.bearingOffset}°<input type="range" min={-180} max={180} value={follow.bearingOffset} onChange={(e) => setFollow({ ...follow, bearingOffset: Number(e.target.value) })} /></label>
            <label className="f">Vorausschau {(follow.lookAheadMs / 1000).toFixed(1)} s<input type="range" min={0} max={6000} step={250} value={follow.lookAheadMs} onChange={(e) => setFollow({ ...follow, lookAheadMs: Number(e.target.value) })} /></label>
          </div>
        )}
        {mode === 'keyframes' && (
          <>
            <div className="small muted">Kamera frei positionieren (Maus/Strg+Ziehen für Neigung), dann Keyframe setzen. Interpolation mit kürzestem Drehweg.</div>
            <div className="row"><button className="btn sm primary" onClick={addKey}>＋ Keyframe bei {fmt.dur(t)}</button><button className="btn sm" onClick={() => setKeys([])}>Alle löschen</button></div>
            {keys.map((k, i) => <div key={i} className="row small"><span className="sp">{fmt.dur(k.tMs)} · Zoom {k.zoom.toFixed(1)} · {k.bearing.toFixed(0)}° / {k.pitch.toFixed(0)}°</span><button className="btn sm danger" onClick={() => setKeys(keys.filter((_, j) => j !== i))}>✕</button></div>)}
          </>
        )}
        <h3>Export (deterministisch, offscreen)</h3>
        <div className="pill-toggle"><button className={aspect === '16:9' ? 'on' : ''} onClick={() => setAspect('16:9')}>16:9</button><button className={aspect === '9:16' ? 'on' : ''} onClick={() => setAspect('9:16')}>9:16</button></div>
        <div className="row"><button className="btn primary" onClick={() => exportMap(false)}>Video (MP4)</button><button className="btn primary" onClick={() => exportMap(true)}>Overlay mit Alpha (ProRes 4444)</button><button className="btn" onClick={saveScene}>Szene speichern</button></div>
        <h3>Daten & Reproduzierbarkeit</h3>
        <div className="small">Projekt-Snapshot: {snap ? `${snap.files} Kacheln · ${fmt.bytes(snap.bytes)}` : '–'} <span className="muted">(liegt in der Bibliothek → identisches Re-Rendering, auch offline)</span></div>
        <label className="row small"><input type="checkbox" checked={offline} onChange={(e) => guard(engine.updateProject(pid, { settings: { mapsOffline: e.target.checked } }), toast, e.target.checked ? 'Nur Snapshot (offline)' : 'Online-Abruf aktiv')} /> Nur Projekt-Snapshot verwenden (offline)</label>
        <div className="muted small">Quellen: OpenFreeMap/OpenMapTiles (Basiskarte, Beschriftung) · basemap.at Orthofoto (CC BY 4.0) · Terrain Tiles AWS/Mapzen · Pisten/Lifte © OpenStreetMap contributors (ODbL) · Wetter: Open-Meteo.com (CC BY 4.0, modelliert). Attribution wird in Exporte eingebrannt.</div>
      </div>
    </div>
  );
}
