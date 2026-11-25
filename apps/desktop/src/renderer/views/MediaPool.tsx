import { useMemo, useState } from 'react';
import { engine, app, useLoad, useEngineEvent, fmt, mediaUrl, type MediaDto } from '../api.ts';
import { useApp, guard } from '../App.tsx';

const TZ = 'Europe/Vienna';
const dayOf = (ms: number | null) => (ms ? new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)) : 'ohne Datum');

function laneOf(m: MediaDto): string {
  if (m.kind === 'telemetry') return `Telemetrie · ${m.device?.model ?? m.name.split('.').pop()}`;
  return `${m.device?.kind ?? (m.projection === 'equirect_2to1' ? 'insta360' : 'Kamera')}${m.device?.model ? ' ' + m.device.model : ''}${m.label ? ' · ' + m.label : ''}`;
}

export function MediaPool() {
  const { projectId, project, toast } = useApp();
  const { data: media, reload } = useLoad(() => engine.listMedia(), [], ['media-changed']);
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<'timeline' | 'list'>('timeline');
  const [kind, setKind] = useState<string>('');
  const days = useMemo(() => {
    const m = new Map<string, MediaDto[]>();
    for (const x of media ?? []) if (!kind || x.kind === kind) m.set(dayOf(x.capturedUtcMs), [...(m.get(dayOf(x.capturedUtcMs)) ?? []), x]);
    return [...m].sort((a, b) => b[0].localeCompare(a[0]));
  }, [media, kind]);
  const cur = media?.find((m) => m.id === sel) ?? null;

  return (
    <div className="split" style={{ height: 'calc(100vh - 90px)', margin: -18 }}>
      <div className="left col" style={{ gap: 14 }}>
        <div className="row">
          <div className="pill-toggle"><button className={mode === 'timeline' ? 'on' : ''} onClick={() => setMode('timeline')}>Zeitleiste</button><button className={mode === 'list' ? 'on' : ''} onClick={() => setMode('list')}>Liste</button></div>
          <select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Alle Arten</option>{['video', 'audio', 'image', 'telemetry', 'graphic', 'font', 'template'].map((k) => <option key={k}>{k}</option>)}</select>
          <span className="sp" />
          <span className="muted small">{media?.length ?? 0} Medien · {(media ?? []).filter((m) => !m.online).length} offline</span>
        </div>
        {!media?.length && <div className="empty">Noch keine Medien. Über das Import-Center hinzufügen.</div>}
        {days.map(([day, list]) => mode === 'timeline' ? <DayTimeline key={day} day={day} list={list} sel={sel} onSel={setSel} /> : (
          <div key={day} className="card">
            <h2>{day === 'ohne Datum' ? day : fmt.date(list[0]!.capturedUtcMs)}</h2>
            <table className="t"><thead><tr><th>Zeit</th><th>Name</th><th>Art</th><th>Gerät</th><th>Dauer</th><th>Format</th><th></th></tr></thead><tbody>
              {list.map((m) => (
                <tr key={m.id} className={sel === m.id ? 'sel' : ''} onClick={() => setSel(m.id)}>
                  <td>{fmt.time(m.capturedUtcMs)}{m.timeSource === 'manual' && <span className="badge warn" title="manuell korrigiert">✎</span>}</td>
                  <td>{m.label ?? m.name}</td><td>{m.kind}</td><td className="muted small">{m.device ? `${m.device.kind} ${m.device.model ?? ''}` : '–'}</td>
                  <td>{fmt.dur(m.durationMs)}</td><td className="small muted">{m.width ? `${m.width}×${m.height} ${fmt.fps(m.fpsNum, m.fpsDen)}` : ''}</td>
                  <td>{!m.online && <span className="badge err">offline</span>}{m.hasTelemetry && <span className="badge acc">Telemetrie</span>}{m.projection === 'equirect_2to1' && <span className="badge">360°</span>}</td>
                </tr>
              ))}
            </tbody></table>
          </div>
        ))}
      </div>
      <div className="right">{cur ? <MediaDetail m={cur} projectId={projectId} inProject={!!project?.mediaIds.includes(cur.id)} onChange={reload} toast={toast} /> : <div className="empty">Medium auswählen</div>}</div>
    </div>
  );
}

function DayTimeline({ day, list, sel, onSel }: { day: string; list: MediaDto[]; sel: string | null; onSel: (id: string) => void }) {
  const timed = list.filter((m) => m.capturedUtcMs);
  if (!timed.length) return null;
  const t0 = Math.min(...timed.map((m) => m.capturedUtcMs!)) - 60_000;
  const t1 = Math.max(...timed.map((m) => m.capturedUtcMs! + (m.durationMs ?? 60_000))) + 60_000;
  const span = t1 - t0;
  const pxPerMs = Math.max(1100 / span, 0.0006);
  const lanes = new Map<string, MediaDto[]>();
  for (const m of timed) lanes.set(laneOf(m), [...(lanes.get(laneOf(m)) ?? []), m]);
  const width = span * pxPerMs + 160;
  const ticks: number[] = [];
  const step = span > 6 * 3600e3 ? 3600e3 : span > 3600e3 ? 900e3 : 300e3;
  for (let t = Math.ceil(t0 / step) * step; t < t1; t += step) ticks.push(t);
  return (
    <div className="card">
      <div className="row"><h2 className="sp">{fmt.date(timed[0]!.capturedUtcMs)}</h2><span className="muted small">{day} · {list.length} Medien · {fmt.time(t0 + 60_000)}–{fmt.time(t1 - 60_000)}</span></div>
      <div className="timeline">
        <div style={{ width, position: 'relative', height: 20, borderBottom: '1px solid var(--line)' }}>
          {ticks.map((t) => <div key={t} className="small muted" style={{ position: 'absolute', left: 160 + (t - t0) * pxPerMs, top: 2 }}>{fmt.time(t).slice(0, 5)}</div>)}
        </div>
        {[...lanes].map(([lane, ms]) => (
          <div key={lane} className="lane" style={{ width }}>
            <div className="lane-label" title={lane}>{lane}</div>
            {ms.map((m) => (
              <div key={m.id} className={`clip ${m.kind === 'telemetry' ? 'tel' : ''} ${!m.online ? 'off' : ''} ${sel === m.id ? 'sel' : ''}`}
                style={{ left: 160 + (m.capturedUtcMs! - t0) * pxPerMs, width: Math.max(6, (m.durationMs ?? 20_000) * pxPerMs) }}
                title={`${m.name}\n${fmt.time(m.capturedUtcMs)} · ${fmt.dur(m.durationMs)}`} onClick={() => onSel(m.id)}>
                {m.label ?? m.name}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function MediaDetail({ m, projectId, inProject, onChange, toast }: { m: MediaDto; projectId: string | null; inProject: boolean; onChange: () => void; toast: (s: string, k?: 'ok' | 'err') => void }) {
  const [label, setLabel] = useState(m.label ?? '');
  const [time, setTime] = useState(m.capturedUtcMs ? new Date(m.capturedUtcMs).toISOString().slice(0, 19) : '');
  const [proxy, setProxy] = useState(0);
  const [prog, setProg] = useState<number | null>(null);
  useEngineEvent(['proxy'], (_c, p) => { const x = p as { assetId: string; progress: number; done?: boolean }; if (x.assetId === m.id) { setProg(x.done ? null : x.progress); if (x.done) setProxy((n) => n + 1); } });
  const { data: ps } = useLoad(() => app.proxyStatus(m.id), [m.id, proxy]);

  async function save() {
    const patch: Record<string, unknown> = { label: label || null };
    const parsed = time ? Date.parse(time + 'Z') : NaN;
    if (Number.isFinite(parsed) && parsed !== m.capturedUtcMs) patch.capturedUtcMs = parsed;
    await guard(engine.updateMediaOverrides(m.id, patch), toast, 'Metadaten gespeichert (Original unverändert)');
    onChange();
  }
  return (
    <div className="col">
      <h2 style={{ margin: 0, wordBreak: 'break-all' }}>{m.label ?? m.name}</h2>
      {!m.online && <div className="notice err">Original nicht gefunden (offline). Ist die Bibliothek vollständig?</div>}
      {m.kind === 'video' && m.online && (
        <div className="video-box">
          <video key={`${m.id}-${proxy}`} src={mediaUrl(m.id)} controls preload="metadata" />
        </div>
      )}
      {m.kind === 'video' && (
        <div className="row small">
          {ps?.exists ? <span className="badge ok">Proxy vorhanden</span> : <span className="badge">Original-Wiedergabe</span>}
          {!ps?.exists && <button className="btn sm" disabled={prog !== null} onClick={() => { setProg(0); void guard(app.ensureProxy(m.id), toast); }}>{prog !== null ? `Proxy ${Math.round(prog * 100)} %` : 'Proxy erzeugen (1080p)'}</button>}
        </div>
      )}
      <div className="kv">
        <div>Datei</div><div className="mono">{m.name}</div>
        <div>Aufnahme (UTC)</div><div>{m.capturedUtcMs ? new Date(m.capturedUtcMs).toISOString().replace('T', ' ').slice(0, 19) : '–'} <span className="badge">{m.timeSource}</span></div>
        <div>Lokal</div><div>{fmt.dateTime(m.capturedUtcMs)}</div>
        <div>Dauer</div><div>{fmt.dur(m.durationMs)}</div>
        <div>Format</div><div>{m.width ? `${m.width}×${m.height} · ${fmt.fps(m.fpsNum, m.fpsDen)} · ${m.codec}` : m.kind}</div>
        <div>Projektion</div><div>{m.projection ?? '–'}</div>
        <div>Gerät</div><div>{m.device ? `${m.device.kind} ${m.device.model ?? ''}` : '–'}</div>
        <div>Größe</div><div>{fmt.bytes(m.sizeBytes)}</div>
        <div>SHA-256</div><div className="mono" style={{ wordBreak: 'break-all' }}>{m.sha256?.slice(0, 32)}…</div>
        <div>Pfad (relativ)</div><div className="mono" style={{ wordBreak: 'break-all' }}>{m.relPath}</div>
      </div>
      {m.timeSource === 'camera_clock' && <div className="notice small">Zeit stammt aus der Kamerauhr (GoPro: Lokalzeit ohne Zeitzone, oft ±30 s). GPS-Zeit wird bevorzugt, sobald vorhanden.</div>}
      <h3>Manuelle Korrektur</h3>
      <label className="f">Bezeichnung (z. B. Kamera A / Helm)<input value={label} onChange={(e) => setLabel(e.target.value)} /></label>
      <label className="f">Aufnahmezeit UTC<input type="datetime-local" step={1} value={time} onChange={(e) => setTime(e.target.value)} /></label>
      <div className="row">
        <button className="btn primary" onClick={save}>Speichern</button>
        {projectId && (inProject
          ? <button className="btn" onClick={async () => { await guard(engine.removeMediaFromProject(projectId, [m.id]), toast, 'Aus Projekt entfernt'); onChange(); }}>Aus Projekt entfernen</button>
          : <button className="btn" onClick={async () => { await guard(engine.addMediaToProject(projectId, [m.id]), toast, 'Zum Projekt hinzugefügt'); onChange(); }}>Zum Projekt hinzufügen</button>)}
      </div>
    </div>
  );
}
