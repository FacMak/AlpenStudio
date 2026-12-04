import { useState } from 'react';
import { engine, app, useLoad, fmt } from '../api.ts';
import { useApp, guard } from '../App.tsx';

export function Dashboard() {
  const { status, go, toast, refreshStatus } = useApp();
  const { data: events } = useLoad(() => engine.libraryEvents(12), [], ['media-changed', 'projects-changed', 'render-changed']);
  const { data: notes } = useLoad(() => engine.listNotifications(), [], ['projects-changed']);
  const { data: tool } = useLoad(() => app.toolchain(), []);
  const { data: ai } = useLoad(() => app.aiStatus(), []);
  const { data: bridge } = useLoad(() => app.bridgeStatus(), []);
  const [prep, setPrep] = useState<Awaited<ReturnType<typeof engine.prepare>> | null>(null);
  const [busy, setBusy] = useState(false);
  const c = status.counts ?? {};

  async function prepare(mode: 'size' | 'full') {
    if (!confirm('Bibliothek prüfen, Datenbank konsolidieren und für das Auswerfen vorbereiten? Die Bibliothek wird danach geschlossen.')) return;
    setBusy(true);
    const r = await guard(engine.prepare(mode), toast);
    setBusy(false);
    if (r) setPrep(r);
    refreshStatus();
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="grid g4">
        {[['Medien', c.media, 'media'], ['Telemetriequellen', c.telemetry, 'telemetry'], ['Skitage', c.skidays, 'projects'], ['Render-Jobs', c.renderJobs, 'render']].map(([l, v, to]) => (
          <div key={l as string} className="card" style={{ cursor: 'pointer' }} onClick={() => go(to as never)}>
            <div className="muted small">{l}</div>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{(v as number) ?? 0}</div>
          </div>
        ))}
      </div>
      <div className="grid g2">
        <div className="card col">
          <h2>Bibliothek</h2>
          <div className="kv">
            <div>Name</div><div>{status.name}</div>
            <div>Pfad</div><div className="mono">{status.root}</div>
            <div>ID</div><div className="mono">{status.id}</div>
            <div>Modus</div><div>{status.readOnly ? <span className="badge warn">nur lesen (von anderem Rechner gesperrt)</span> : <span className="badge ok">Schreibzugriff</span>}</div>
            <div>Lokaler Cache</div><div className="mono">{status.cacheDir}</div>
            <div>Transfer-Prüfung</div><div>{status.transferCheck === 'ok' ? <span className="badge ok">DB unverändert seit Vorbereitung</span> : status.transferCheck === 'mismatch' ? <span className="badge err">DB weicht ab – Backup prüfen</span> : <span className="muted">–</span>}</div>
          </div>
          {(status.recovery as { actions?: unknown[] } | null) && <div className="notice">Wiederherstellung nach unsauberem Trennen durchgeführt – siehe Ereignisprotokoll.</div>}
          <div className="row">
            <button className="btn primary" disabled={busy || status.readOnly} onClick={() => prepare('size')}>⏏ Für anderen Rechner vorbereiten</button>
            <button className="btn" disabled={busy || status.readOnly} onClick={() => prepare('full')}>… mit vollständiger Hash-Prüfung</button>
          </div>
          {prep && (
            <div className={`notice ${prep.ok ? 'ok' : 'err'}`}>
              {prep.ok ? `✓ ${prep.files.total} Dateien (${fmt.bytes(prep.files.bytes)}) geprüft in ${(prep.durationMs / 1000).toFixed(1)} s – sicher auswerfen möglich.` : `Probleme: ${prep.blockers.join(', ')}`}
            </div>
          )}
        </div>
        <div className="card col">
          <h2>System</h2>
          <div className="kv">
            <div>FFmpeg</div><div>{tool?.ffmpeg ? <span className="badge ok">ok</span> : <span className="badge err">fehlt</span>} {tool?.nvenc && <span className="badge acc">NVENC</span>} {tool?.videotoolbox && <span className="badge acc">VideoToolbox</span>}</div>
            <div>Lokale KI</div><div>{ai?.available ? <><span className="badge ok">Ollama</span> <span className="muted small">{ai.models.length} Modelle · Standard {ai.defaultModel}</span></> : <span className="badge warn">nicht verfügbar</span>}</div>
            <div>MCP / Host-Bridge</div><div>{bridge?.running ? <><span className="badge ok">127.0.0.1:{bridge.port}</span> {bridge.allowWrite ? <span className="badge warn">Schreiben erlaubt</span> : <span className="badge">nur lesen</span>}</> : <span className="badge">aus</span>}</div>
          </div>
          <h3>Offene Hinweise</h3>
          {(notes ?? []).filter((n) => !n.acknowledged).slice(0, 5).map((n) => (
            <div key={n.id} className="notice small row"><span className="sp">{n.message}</span><button className="btn sm" onClick={() => engine.ackNotification(n.id)}>OK</button></div>
          ))}
          {!(notes ?? []).some((n) => !n.acknowledged) && <div className="muted small">Keine.</div>}
        </div>
      </div>
      <div className="card">
        <h2>Ereignisprotokoll</h2>
        <table className="t"><tbody>
          {(events ?? []).map((e, i) => <tr key={i}><td className="muted small">{fmt.dateTime(e.at)}</td><td>{e.kind}</td><td className="muted small">{e.host}</td><td className="mono small">{JSON.stringify(e.details).slice(0, 120)}</td></tr>)}
        </tbody></table>
      </div>
    </div>
  );
}
