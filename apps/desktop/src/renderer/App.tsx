import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { engine, app, useEngineEvent, useLoad, type LibraryStatus, type ProjectDto } from './api.ts';
import { Welcome } from './views/Welcome.tsx';
import { Dashboard } from './views/Dashboard.tsx';
import { ImportView } from './views/Import.tsx';
import { MediaPool } from './views/MediaPool.tsx';
import { Projects } from './views/Projects.tsx';
import { TelemetrySync } from './views/TelemetrySync.tsx';
import { Montage } from './views/Montage.tsx';
import { Widgets } from './views/Widgets.tsx';
import { Maps } from './views/Maps.tsx';
import { Reframe360 } from './views/Reframe360.tsx';
import { RenderQueue } from './views/RenderQueue.tsx';
import { Settings } from './views/Settings.tsx';
import { AlpenMeshView } from './views/AlpenMesh.tsx';

export type View = 'dashboard' | 'import' | 'media' | 'projects' | 'telemetry' | 'montage' | 'widgets' | 'maps' | 'x360' | 'alpenmesh' | 'render' | 'settings';

interface Ctx {
  status: LibraryStatus;
  refreshStatus: () => void;
  projectId: string | null;
  setProjectId: (id: string | null) => void;
  project: ProjectDto | null;
  go: (v: View) => void;
  toast: (msg: string, kind?: 'ok' | 'err') => void;
}

const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppCtx);

const NAV: { id: View; label: string; ico: string; sep?: string; needsProject?: boolean; noLibrary?: boolean }[] = [
  { id: 'dashboard', label: 'Übersicht', ico: '◎' },
  { id: 'import', label: 'Import-Center', ico: '⇣', sep: 'Medien' },
  { id: 'media', label: 'Medienpool', ico: '▦' },
  { id: 'projects', label: 'Skitage & Projekte', ico: '⛷' },
  { id: 'telemetry', label: 'Telemetrie & Sync', ico: '∿', sep: 'Produktion', needsProject: true },
  { id: 'montage', label: 'Clip-Montage', ico: '▤', needsProject: true },
  { id: 'widgets', label: 'Widgets & KI', ico: '◔', needsProject: true },
  { id: 'maps', label: '3D-Skikarten', ico: '⛰', needsProject: true },
  { id: 'x360', label: '360° Reframing', ico: '◐', needsProject: true },
  { id: 'alpenmesh', label: 'AlpenMesh Player', ico: '♫', sep: 'Geräte', noLibrary: true },
  { id: 'render', label: 'Render-Queue', ico: '▶', sep: 'Ausgabe' },
  { id: 'settings', label: 'Einstellungen', ico: '⚙' },
];

export function App() {
  const [status, setStatus] = useState<LibraryStatus>({ open: false });
  const [view, setView] = useState<View>('dashboard');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: string }[]>([]);
  // AlpenMesh bleibt nach dem ersten Öffnen geladen (laufende Uploads/Firmware-Updates überleben den Bereichswechsel)
  const [meshOpened, setMeshOpened] = useState(false);
  useEffect(() => { if (view === 'alpenmesh') setMeshOpened(true); }, [view]);
  const refreshStatus = () => { engine.status().then(setStatus).catch(() => setStatus({ open: false })); };
  useEffect(refreshStatus, []);
  useEngineEvent(['library', 'media-changed', 'projects-changed'], refreshStatus);
  useEngineEvent(['log'], (_c, m) => toast(String(m)));
  useEngineEvent(['handoff'], () => { toast('Bearbeitungsanfrage aus Schnittprogramm empfangen'); setView('widgets'); });

  const { data: project } = useLoad(() => (projectId && status.open ? engine.getProject(projectId) : Promise.resolve(null)), [projectId, status.open], ['projects-changed']);
  const { data: allProjects } = useLoad(() => (status.open ? engine.listProjects() : Promise.resolve([])), [status.open, status.id], ['projects-changed']);
  useEffect(() => {
    if (!status.open) { setProjectId(null); return; }
    const list = allProjects ?? [];
    if (!projectId || !list.some((p) => p.id === projectId)) setProjectId(list[0]?.id ?? null);
  }, [status.open, status.id, allProjects]);

  function toast(msg: string, kind: 'ok' | 'err' = 'ok') {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 8000 : 4000);
  }

  const ctx: Ctx = { status, refreshStatus, projectId, setProjectId, project: project ?? null, go: setView, toast };

  // Ohne Bibliothek: Startseite + Bereiche, die keine Bibliothek brauchen (AlpenMesh Player)
  const nav = status.open ? NAV : [{ id: 'dashboard' as View, label: 'Bibliothek', ico: '📁' }, ...NAV.filter((n) => n.noLibrary)];
  const cur = nav.find((n) => n.id === view) ?? nav[0]!;
  let body: ReactNode;
  if (!status.open) body = cur.id === 'dashboard' ? <Welcome /> : null;
  else if (cur.needsProject && !projectId) body = <NoProject />;
  else switch (view) {
    case 'dashboard': body = <Dashboard />; break;
    case 'import': body = <ImportView />; break;
    case 'media': body = <MediaPool />; break;
    case 'projects': body = <Projects />; break;
    case 'telemetry': body = <TelemetrySync key={projectId} />; break;
    case 'montage': body = <Montage key={projectId} />; break;
    case 'widgets': body = <Widgets key={projectId} />; break;
    case 'maps': body = <Maps key={projectId} />; break;
    case 'x360': body = <Reframe360 key={projectId} />; break;
    case 'alpenmesh': body = null; break;
    case 'render': body = <RenderQueue />; break;
    case 'settings': body = <Settings />; break;
  }

  return (
    <AppCtx.Provider value={ctx}>
      <div className="shell">
        <aside className="side">
          <div className="brand"><div className="logo">A</div>AlpenStudio</div>
          {nav.map((n) => (
            <div key={n.id}>
              {n.sep && <div className="nav-sep">{n.sep}</div>}
              <button className={`nav ${cur.id === n.id ? 'active' : ''}`} onClick={() => setView(n.id)}>
                <span className="ico">{n.ico}</span>{n.label}
              </button>
            </div>
          ))}
          {status.open && (
            <div className="side-foot">
              <div title={status.root}>📁 {status.name}</div>
              <div className="small">{status.readOnly ? <span className="badge warn">nur lesen</span> : <span className="badge ok">bereit</span>} {status.counts?.media ?? 0} Medien</div>
            </div>
          )}
        </aside>
        <main className="main">
          <div className="topbar">
            <h1>{status.open || cur.id !== 'dashboard' ? cur.label : 'Willkommen'}</h1>
            <div className="grow" />
            {status.open && cur.id !== 'alpenmesh' && <ProjectPicker />}
          </div>
          <div className={`content ${['maps', 'x360', 'alpenmesh'].includes(cur.id) || !status.open ? 'flush' : ''}`}>
            {body}
            {meshOpened && <AlpenMeshView active={cur.id === 'alpenmesh'} />}
          </div>
        </main>
      </div>
      <Toasts toasts={toasts} />
    </AppCtx.Provider>
  );
}

function ProjectPicker() {
  const { projectId, setProjectId } = useApp();
  const { data } = useLoad(() => engine.listProjects(), [], ['projects-changed']);
  if (!data?.length) return <span className="muted small">Noch kein Projekt – unter „Skitage & Projekte“ anlegen</span>;
  return (
    <label className="row small muted">Projekt
      <select value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value || null)}>
        {data.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  );
}

function NoProject() {
  const { go } = useApp();
  return (
    <div className="empty">
      <p>Für diesen Bereich bitte zuerst ein Projekt wählen oder anlegen.</p>
      <button className="btn primary" onClick={() => go('projects')}>Skitage & Projekte öffnen</button>
    </div>
  );
}

function Toasts({ toasts }: { toasts: { id: number; msg: string; kind: string }[] }) {
  return <div className="toast-wrap">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}</div>;
}

export async function guard<T>(p: Promise<T>, toast: (m: string, k?: 'ok' | 'err') => void, okMsg?: string): Promise<T | undefined> {
  try {
    const r = await p;
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast((e as Error).message, 'err');
    return undefined;
  }
}

export { app };
