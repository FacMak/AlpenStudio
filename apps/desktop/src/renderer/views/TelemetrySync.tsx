import { useEffect, useMemo, useRef, useState } from 'react';
import { engine, app, useLoad, fmt, mediaUrl, type MetricResolution, type TelemetrySourceDto, type MediaDto } from '../api.ts';
import { useApp, guard } from '../App.tsx';
import { LineChart, seriesColor } from './Chart.tsx';

const KINDS = ['gopro', 'garmin', 'slopes'] as const;
const KLABEL: Record<string, string> = { gopro: 'GoPro', garmin: 'Garmin', slopes: 'Slopes', gpx: 'GPX', kml: 'KML', geojson: 'GeoJSON' };
const METRICS = [['speed', 'Geschwindigkeit', 3.6, ' km/h'], ['altitude', 'Höhe', 1, ' m'], ['heart_rate', 'Herzfrequenz', 1, ''], ['position', 'Position', 1, '']] as const;

export function TelemetrySync() {
  const { projectId, project, toast } = useApp();
  const pid = projectId!;
  const [tab, setTab] = useState<'sources' | 'sync' | 'runs'>('sources');
  const { data: sources } = useLoad(() => engine.listTelemetrySources(pid), [pid], ['projects-changed', 'media-changed']);
  return (
    <div>
      <div className="tabs">
        <button className={`tab ${tab === 'sources' ? 'active' : ''}`} onClick={() => setTab('sources')}>Quellen & Fallback</button>
        <button className={`tab ${tab === 'sync' ? 'active' : ''}`} onClick={() => setTab('sync')}>Sync-Editor</button>
        <button className={`tab ${tab === 'runs' ? 'active' : ''}`} onClick={() => setTab('runs')}>Runs</button>
      </div>
      {!sources?.length ? <div className="empty">Dieses Projekt hat noch keine Telemetrie. GoPro-Clips mit GPMF, Garmin-FIT, Slopes, GPX, KML oder GeoJSON importieren und dem Projekt zuordnen.</div>
        : tab === 'sources' ? <Sources pid={pid} sources={sources} pref={(project?.settings.telemetryPreference as string[]) ?? ['gopro', 'garmin', 'slopes']} toast={toast} />
          : tab === 'sync' ? <SyncEditor pid={pid} sources={sources} toast={toast} mediaIds={project?.mediaIds ?? []} />
            : <Runs pid={pid} sources={sources} toast={toast} />}
    </div>
  );
}

function Sources({ pid, sources, pref, toast }: { pid: string; sources: TelemetrySourceDto[]; pref: string[]; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const [metric, setMetric] = useState<string>('speed');
  const { data: res, error, reload } = useLoad<MetricResolution>(() => engine.resolveMetric(pid, metric, { gridHz: 1 }), [pid, metric, pref.join()], ['projects-changed']);
  const m = METRICS.find((x) => x[0] === metric)!;
  const label = (id: string) => { const s = sources.find((x) => x.id === id); return `${KLABEL[s?.kind ?? ''] ?? s?.format} · ${s?.device?.model ?? s?.label?.split('·')[1] ?? ''}`; };
  const series = useMemo(() => (res?.series ?? []).map((s, i) => ({
    label: label(s.sourceId), color: seriesColor(i),
    values: res!.components.length > 1 ? s.values.filter((_, k) => k % res!.components.length === (metric === 'position' ? 2 : 0)) : s.values.map((v) => (v === null ? null : v * m[2])),
  })), [res]);
  const shade = (res?.notifications ?? []).map((n) => ({ a: n.startMs, b: n.endMs, color: n.reason === 'missing' ? 'rgba(255,200,87,0.06)' : 'rgba(255,200,87,0.18)' }));

  async function movePref(k: string, dir: -1 | 1) {
    const p = [...pref];
    const i = p.indexOf(k);
    if (i < 0) return;
    const j = i + dir;
    if (j < 0 || j >= p.length) return;
    [p[i], p[j]] = [p[j]!, p[i]!];
    await guard(engine.updateProject(pid, { settings: { telemetryPreference: p } }), toast, 'Priorität gespeichert');
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="grid g2">
        <div className="card">
          <h2>Quellenpriorität</h2>
          <div className="muted small" style={{ marginBottom: 8 }}>„GoPro verwenden“: bevorzugte Quelle zuerst. Fehlt sie oder ist sie ungültig (kein GPS-Fix, DOP hoch, Lücke), wird die nächste verwendet – mit Hinweis und Vergleich.</div>
          {pref.map((k, i) => (
            <div key={k} className="row" style={{ padding: '4px 0' }}>
              <span className="badge acc">{i + 1}</span><b className="sp">{KLABEL[k]}</b>
              <span className="muted small">{sources.filter((s) => s.kind === k).length} Quelle(n)</span>
              <button className="btn sm" onClick={() => movePref(k, -1)}>↑</button><button className="btn sm" onClick={() => movePref(k, 1)}>↓</button>
            </div>
          ))}
        </div>
        <div className="card">
          <h2>Quellen</h2>
          <table className="t"><thead><tr><th>Quelle</th><th>Zeitraum</th><th>Streams</th></tr></thead><tbody>
            {sources.map((s) => {
              const bad = s.streams.find((x) => x.key === 'position' && x.invalidShare > 0.5);
              return (
                <tr key={s.id}>
                  <td><b>{KLABEL[s.kind ?? ''] ?? s.format}</b> <span className="muted small">{s.device?.model}</span>{bad && <div><span className="badge err" title="z. B. GoPro ohne GPS-Fix">GPS {Math.round(bad.invalidShare * 100)} % ungültig</span></div>}</td>
                  <td className="small">{fmt.time(s.startUtcMs)}–{fmt.time(s.endUtcMs)}</td>
                  <td className="small muted">{s.streams.filter((x) => !x.key.startsWith('native')).map((x) => x.key).slice(0, 8).join(', ')}{s.streams.some((x) => x.key.startsWith('native')) ? ` +${s.streams.filter((x) => x.key.startsWith('native')).length} Rohfelder` : ''}</td>
                </tr>
              );
            })}
          </tbody></table>
        </div>
      </div>
      <div className="card col">
        <div className="row">
          <h2 className="sp" style={{ margin: 0 }}>Quellenvergleich</h2>
          <div className="pill-toggle">{METRICS.map(([k, l]) => <button key={k} className={metric === k ? 'on' : ''} onClick={() => setMetric(k)}>{l}</button>)}</div>
        </div>
        {error && <div className="notice err">{error}</div>}
        {res && <LineChart x={res.grid} series={series} shade={shade} unit={metric === 'position' ? ' m' : m[3]} height={220} />}
        {res && (
          <div className="row small">
            {Object.entries(res.usage).map(([id, u]) => <span key={id} className="badge">{label(id)}: {Math.round(u * 100)} % genutzt</span>)}
          </div>
        )}
        {res?.pairs.length ? (
          <table className="t small"><thead><tr><th>Vergleich</th><th>n</th><th>Bias</th><th>Ø Abweichung</th><th>RMS</th><th>Max</th></tr></thead><tbody>
            {res.pairs.map((p, i) => <tr key={i}><td>{label(p.a)} ↔ {label(p.b)}</td><td>{p.n}</td><td>{p.bias.toFixed(2)} {p.unit}</td><td>{p.meanAbs.toFixed(2)}</td><td>{p.rms.toFixed(2)}</td><td>{p.max.toFixed(2)}</td></tr>)}
          </tbody></table>
        ) : null}
        <h3>Hinweise ({res?.notifications.length ?? 0})</h3>
        {res?.notifications.map((n) => (
          <div key={n.id} className="notice row small">
            <span className="sp">{n.message} <span className="muted">({fmt.time(n.startMs)}–{fmt.time(n.endMs)})</span></span>
            {sources.filter((s) => s.id !== n.usedSourceId).map((s) => (
              <button key={s.id} className="btn sm" onClick={async () => { await guard(engine.setFallbackOverride(pid, metric, n.startMs, n.endMs, s.id), toast, 'Quelle für Intervall festgelegt'); reload(); }}>{KLABEL[s.kind ?? '']} verwenden</button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function SyncEditor({ pid, sources, mediaIds, toast }: { pid: string; sources: TelemetrySourceDto[]; mediaIds: string[]; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const best = sources.find((s) => s.kind === 'garmin') ?? sources.find((s) => s.kind === 'gopro' && !s.streams.some((x) => x.key === 'position' && x.invalidShare > 0.5)) ?? sources[0]!;
  const [ref, setRef] = useState(best.id);
  const { data: sync, reload } = useLoad(() => engine.listSync(pid), [pid], ['projects-changed']);
  const { data: media } = useLoad(() => engine.listMedia({ projectId: pid }), [pid]);
  const videos = (media ?? []).filter((m) => m.kind === 'video');
  const [vid, setVid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const v = videos.find((x) => x.id === vid) ?? videos[0];

  async function auto(target: TelemetrySourceDto) {
    setBusy(target.id);
    const r = await guard(engine.estimateSync(pid, ref, target.id), toast);
    setBusy(null);
    if (r) toast(`Versatz ${(r.model.b / 1000).toFixed(3)} s · Drift ${r.driftPpm.toFixed(1)} ppm · Residuum ${r.residualRmsMs.toFixed(0)} ms`);
    reload();
  }
  const syncOf = (assetId: string) => sync?.find((s) => s.assetId === assetId);

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="card col">
        <div className="row"><h2 className="sp" style={{ margin: 0 }}>Automatischer Abgleich (Kreuzkorrelation + lineare Drift)</h2>
          <label className="row small muted">Referenz <select value={ref} onChange={(e) => setRef(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{KLABEL[s.kind ?? '']} · {s.label}</option>)}</select></label>
        </div>
        <table className="t"><thead><tr><th>Quelle</th><th>Versatz</th><th>Drift</th><th>Methode</th><th></th></tr></thead><tbody>
          {sources.filter((s) => s.id !== ref).map((s) => {
            const so = syncOf(s.assetId);
            return (
              <tr key={s.id}><td>{KLABEL[s.kind ?? '']} · {s.label}</td><td>{so ? `${(so.offsetMs / 1000).toFixed(3)} s` : '–'}</td><td>{so ? `${so.driftPpm.toFixed(1)} ppm` : '–'}</td><td>{so?.method ?? '–'}</td>
                <td><button className="btn sm" disabled={busy === s.id} onClick={() => auto(s)}>{busy === s.id ? 'rechne…' : 'Automatisch synchronisieren'}</button></td></tr>
            );
          })}
        </tbody></table>
        <div className="muted small">Genauigkeit bei 1-Hz-Quellen typischerweise 40–150 ms. Für Clips ohne markante Bewegungswechsel bitte manuell mit dem Video-Editor unten feinjustieren.</div>
      </div>
      {videos.length > 0 && v && <VideoSync key={v.id} pid={pid} video={v} videos={videos} onPick={setVid} refId={ref} sync={syncOf(v.id)} toast={toast} onSaved={reload} />}
    </div>
  );
}

function VideoSync({ pid, video, videos, onPick, refId, sync, toast, onSaved }: { pid: string; video: MediaDto; videos: MediaDto[]; onPick: (id: string) => void; refId: string; sync?: { offsetMs: number; driftPpm: number }; toast: (m: string, k?: 'ok' | 'err') => void; onSaved: () => void }) {
  const [offset, setOffset] = useState(sync?.offsetMs ?? 0);
  const [drift, setDrift] = useState(sync?.driftPpm ?? 0);
  const [cur, setCur] = useState(0);
  const vref = useRef<HTMLVideoElement>(null);
  const { data: track } = useLoad(() => engine.getTrack(refId, 6000), [refId]);
  const start = (video.capturedUtcMs ?? 0) + offset;
  const dur = video.durationMs ?? 0;
  const win = useMemo(() => {
    if (!track?.length) return null;
    const a = start - 60_000;
    const b = start + dur + 60_000;
    const pts = track.filter((p) => p.t >= a && p.t <= b);
    return { x: pts.map((p) => p.t), v: pts.map((p) => (p.speed === null ? null : p.speed * 3.6)) };
  }, [track, start, dur]);
  useEffect(() => {
    const el = vref.current;
    if (!el) return;
    const h = () => setCur(el.currentTime * 1000);
    el.addEventListener('timeupdate', h);
    return () => el.removeEventListener('timeupdate', h);
  }, []);
  const tNow = start + cur * (1 + drift * 1e-6);
  return (
    <div className="card col">
      <div className="row"><h2 className="sp" style={{ margin: 0 }}>Visueller Sync-Editor</h2>
        <select value={video.id} onChange={(e) => onPick(e.target.value)}>{videos.map((v) => <option key={v.id} value={v.id}>{v.label ?? v.name}</option>)}</select>
      </div>
      <div className="grid g2">
        <div className="video-box"><video ref={vref} src={mediaUrl(video.id)} controls preload="metadata" /></div>
        <div className="col">
          {win?.x.length ? <LineChart x={win.x} series={[{ label: 'Geschwindigkeit Referenz', color: '#33c3f0', values: win.v }]} shade={[{ a: start, b: start + dur, color: 'rgba(124,92,255,0.15)' }]} cursor={tNow} unit=" km/h" height={200}
            onClick={(t) => { if (vref.current) vref.current.currentTime = Math.max(0, (t - start) / 1000); }} /> : <div className="notice">Referenzquelle hat keine Positionsdaten im Zeitraum dieses Clips. Versatz prüfen oder andere Referenz wählen.</div>}
          <div className="small muted">Lila = Clip-Zeitraum. Weiße Linie = aktuelle Videoposition auf der Telemetrie-Zeitachse. Klick in die Kurve springt im Video.</div>
          <div className="kv">
            <div>Clip-Start (Kamera)</div><div>{fmt.dateTime(video.capturedUtcMs)}</div>
            <div>Clip-Start (synchron)</div><div>{fmt.dateTime(start)}</div>
            <div>Video-Zeit → UTC</div><div>{fmt.time(tNow)}</div>
          </div>
        </div>
      </div>
      <label className="f">Versatz: {(offset / 1000).toFixed(3)} s
        <input type="range" min={-120000} max={120000} step={100} value={offset} onChange={(e) => setOffset(Number(e.target.value))} />
      </label>
      <div className="row">
        {[-1000, -100, -10, 10, 100, 1000].map((d) => <button key={d} className="btn sm" onClick={() => setOffset((o) => o + d)}>{d > 0 ? '+' : ''}{d} ms</button>)}
        <label className="row small muted">Drift ppm <input type="number" style={{ width: 90 }} value={drift} onChange={(e) => setDrift(Number(e.target.value))} /></label>
        <span className="sp" />
        <button className="btn" onClick={() => { setOffset(sync?.offsetMs ?? 0); setDrift(sync?.driftPpm ?? 0); }}>Zurücksetzen</button>
        <button className="btn primary" onClick={async () => { await guard(engine.saveSyncModel(pid, video.id, offset, drift), toast, 'Sync gespeichert (nicht-destruktiv)'); onSaved(); }}>Speichern</button>
      </div>
    </div>
  );
}

function Runs({ pid, sources, toast }: { pid: string; sources: TelemetrySourceDto[]; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const { data: runs } = useLoad(() => engine.listRuns(pid), [pid], ['projects-changed']);
  const [src, setSrc] = useState<string>(sources.find((s) => s.kind === 'slopes')?.id ?? '');
  return (
    <div className="card col">
      <div className="row">
        <h2 className="sp" style={{ margin: 0 }}>Abfahrten & Lifte</h2>
        <select value={src} onChange={(e) => setSrc(e.target.value)}><option value="">beste Quelle automatisch</option>{sources.map((s) => <option key={s.id} value={s.id}>{KLABEL[s.kind ?? '']} · {s.label}</option>)}</select>
        <button className="btn primary" onClick={() => guard(engine.detectRuns(pid, src || undefined), toast, 'Runs erkannt')}>Runs erkennen</button>
      </div>
      <table className="t"><thead><tr><th>#</th><th>Art</th><th>Name</th><th>Start</th><th>Dauer</th><th>Strecke</th><th>Höhe</th><th>Max</th><th>Ø</th><th>Herkunft</th></tr></thead><tbody>
        {(runs ?? []).map((r, i) => (
          <tr key={r.id}><td>{i + 1}</td><td>{r.kind === 'run' ? <span className="badge acc">Abfahrt</span> : r.kind === 'lift' ? <span className="badge">Lift</span> : <span className="badge">Pause</span>}</td>
            <td>{r.name}</td><td>{fmt.time(r.startUtcMs)}</td><td>{fmt.dur(r.endUtcMs - r.startUtcMs)}</td><td>{((r.stats.distanceM ?? 0) / 1000).toFixed(2)} km</td>
            <td>{r.stats.verticalM} m</td><td>{fmt.kmh(r.stats.maxSpeedMs)}</td><td>{fmt.kmh(r.stats.avgSpeedMs)}</td><td className="small muted">{r.origin}</td></tr>
        ))}
      </tbody></table>
      {!runs?.length && <div className="muted small">Noch keine Runs erkannt. Slopes-Exporte liefern Lift/Run-Aktionen direkt; sonst wird anhand von Höhe und Geschwindigkeit segmentiert.</div>}
    </div>
  );
}

export { KINDS };
