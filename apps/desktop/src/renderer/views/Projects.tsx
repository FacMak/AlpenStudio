import { useState } from 'react';
import { engine, useLoad, fmt } from '../api.ts';
import { useApp, guard } from '../App.tsx';

export const RESORTS = [
  { id: 'saalbach', name: 'Saalbach Hinterglemm Leogang Fieberbrunn', center: [12.6364, 47.3913] as [number, number] },
  { id: 'flachau', name: 'Salzburger Sportwelt – Flachau', center: [13.3922, 47.3434] as [number, number] },
  { id: 'zauchensee', name: 'Salzburger Sportwelt – Zauchensee', center: [13.4566, 47.2853] as [number, number] },
  { id: 'other', name: 'Anderes Skigebiet', center: [13.0, 47.3] as [number, number] },
];

export function Projects() {
  const { toast, setProjectId, projectId, go } = useApp();
  const { data: days } = useLoad(() => engine.listSkidays(), [], ['projects-changed']);
  const { data: projects } = useLoad(() => engine.listProjects(), [], ['projects-changed']);
  const { data: sugg } = useLoad(() => engine.suggestSkidays(), [], ['projects-changed', 'media-changed']);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [title, setTitle] = useState('');
  const [resort, setResort] = useState('saalbach');

  async function create(d = date, t = title) {
    const r = await guard(engine.createSkiday({ localDate: d, title: t || undefined, resortId: resort }), toast, 'Skitag + Projekt angelegt');
    if (r?.projectIds[0]) setProjectId(r.projectIds[0]);
    setTitle('');
  }
  const pmap = new Map((projects ?? []).map((p) => [p.id, p]));

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="card col">
        <h2>Neuer Skitag</h2>
        <div className="row">
          <label className="f">Datum<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label className="f" style={{ flex: 1 }}>Titel<input placeholder="z. B. Saalbach mit Freunden" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="f">Skigebiet<select value={resort} onChange={(e) => setResort(e.target.value)}>{RESORTS.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <button className="btn primary" style={{ alignSelf: 'flex-end' }} onClick={() => create()}>Anlegen</button>
        </div>
        <div className="muted small">Alle Medien mit Aufnahmedatum dieses Tages (Europe/Vienna) werden automatisch dem Projekt zugeordnet; weitere über den Medienpool.</div>
        {!!sugg?.length && (
          <div className="row small">Vorschläge aus importierten Medien: {sugg.slice(0, 8).map((s) => <button key={s.localDate} className="btn sm" onClick={() => create(s.localDate, '')}>{s.localDate} ({s.mediaCount})</button>)}</div>
        )}
      </div>
      {(days ?? []).map((d) => (
        <div key={d.id} className="card col">
          <div className="row">
            <h2 className="sp" style={{ margin: 0 }}>⛷ {d.title}</h2>
            <span className="badge">{d.localDate}</span>
            <span className="badge acc">{RESORTS.find((r) => r.id === d.resortId)?.name ?? d.resortId ?? 'kein Skigebiet'}</span>
          </div>
          {d.projectIds.map((pid) => {
            const p = pmap.get(pid);
            if (!p) return null;
            return (
              <div key={pid} className="row" style={{ background: pid === projectId ? '#1d2a36' : '#12161d', padding: 10, borderRadius: 8 }}>
                <div className="sp">
                  <b>{p.name}</b>
                  <div className="muted small">{p.mediaIds.length} Medien · {p.telemetrySourceIds.length} Telemetriequellen · Priorität: {((p.settings.telemetryPreference as string[]) ?? []).join(' → ')} · geändert {fmt.dateTime(p.updatedUtcMs)}</div>
                </div>
                <button className="btn" onClick={() => { setProjectId(pid); go('telemetry'); }}>Telemetrie & Sync</button>
                <button className="btn" onClick={() => { setProjectId(pid); go('montage'); }}>Montage</button>
                <button className="btn primary" onClick={() => setProjectId(pid)}>{pid === projectId ? 'Aktiv' : 'Aktivieren'}</button>
              </div>
            );
          })}
        </div>
      ))}
      {!days?.length && <div className="empty">Noch keine Skitage.</div>}
    </div>
  );
}
