import { engine, app, useLoad, fmt } from '../api.ts';
import { useApp, guard } from '../App.tsx';

const ST: Record<string, string> = { queued: 'badge', running: 'badge acc', done: 'badge ok', failed: 'badge err', cancelled: 'badge warn', interrupted: 'badge warn' };
const KIND: Record<string, string> = { montage: 'Montage', 'montage+widgets': 'Montage + Widgets', 'widget-alpha': 'Widget-Overlay (Alpha)', map: '3D-Karte' };

export function RenderQueue() {
  const { toast } = useApp();
  const { data: jobs } = useLoad(() => engine.listRenderJobs(), [], ['render-changed']);
  const { data: dir } = useLoad(() => app.renderDir(), []);
  const { data: projects } = useLoad(() => engine.listProjects(), []);
  const pname = new Map((projects ?? []).map((p) => [p.id, p.name]));
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row"><span className="muted small sp">Ausgabeordner (lokal, nicht in der Bibliothek): <span className="mono">{dir}</span></span>{dir && <button className="btn sm" onClick={() => app.openPath(dir)}>Ordner öffnen</button>}</div>
      <div className="notice info small">Während ein Job läuft, pausiert die lokale KI und gibt den Grafikspeicher frei (Standard). Exporte laufen nacheinander über NVDEC/NVENC (RTX 3060: ein Encoder-Chip).</div>
      <div className="card">
        <table className="t">
          <thead><tr><th>Erstellt</th><th>Projekt</th><th>Art</th><th>Status</th><th style={{ width: 220 }}>Fortschritt</th><th>Ausgabe</th><th></th></tr></thead>
          <tbody>
            {(jobs ?? []).map((j) => (
              <tr key={j.id}>
                <td className="small">{fmt.dateTime(j.createdUtcMs)}</td>
                <td>{pname.get(j.projectId) ?? '–'}</td>
                <td>{KIND[(j.preset.kind as string) ?? ''] ?? String(j.preset.kind)}{j.preset.source === 'host' && <span className="badge acc">Host</span>}</td>
                <td><span className={ST[j.status] ?? 'badge'}>{j.status}</span>{j.error && <div className="small" style={{ color: 'var(--err)', maxWidth: 360 }}>{j.error}</div>}</td>
                <td>{j.status === 'running' || j.status === 'done' ? <div className="progress"><div style={{ width: `${Math.round(j.progress * 100)}%` }} /></div> : null}
                  <span className="muted small">{j.status === 'running' ? `${Math.round(j.progress * 100)} %` : j.finishedUtcMs && j.startedUtcMs ? `${((j.finishedUtcMs - j.startedUtcMs) / 1000).toFixed(1)} s` : ''}</span></td>
                <td className="mono small" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }} title={j.outputName ?? ''}>{j.status === 'done' && j.outputName ? j.outputName.split(/[\\/]/).pop() : ''}</td>
                <td className="row">
                  {j.status === 'done' && j.outputName && <button className="btn sm" onClick={() => app.showItem(j.outputName!)}>Zeigen</button>}
                  {(j.status === 'queued' || j.status === 'running') && <button className="btn sm danger" onClick={() => guard(engine.cancelRender(j.id), toast)}>Abbrechen</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!jobs?.length && <div className="empty">Keine Render-Jobs. Exporte starten aus Clip-Montage, Widgets oder 3D-Karten.</div>}
      </div>
    </div>
  );
}
