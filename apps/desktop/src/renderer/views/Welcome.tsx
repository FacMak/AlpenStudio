import { useEffect, useState } from 'react';
import { engine, app } from '../api.ts';
import { useApp, guard } from '../App.tsx';

export function Welcome() {
  const { refreshStatus, toast } = useApp();
  const [recent, setRecent] = useState<string[]>([]);
  const [name, setName] = useState('AlpenStudio');
  const [busy, setBusy] = useState(false);
  const [tool, setTool] = useState<{ ffmpeg: string | null; nvenc: boolean; videotoolbox: boolean } | null>(null);
  const [platform, setPlatform] = useState('');
  useEffect(() => {
    app.info().then((i) => setPlatform(i.platform)).catch(() => undefined);
    app.settings().then((s) => setRecent((s.recentLibraries as string[] | undefined) ?? []));
    app.toolchain().then(setTool).catch(() => undefined);
  }, []);

  async function create() {
    const dir = await app.openDir('Speicherort der neuen Bibliothek (z. B. externe SSD)');
    if (!dir) return;
    setBusy(true);
    await guard(engine.createLibrary(dir, name), toast, 'Bibliothek angelegt');
    setBusy(false);
    refreshStatus();
  }
  async function open(dir?: string) {
    const d = dir ?? (await app.openDir('AlpenStudio-Bibliothek (*.library) öffnen'));
    if (!d) return;
    await guard(engine.openLibrary(d), toast);
    refreshStatus();
  }
  async function demo() {
    setBusy(true);
    const dir = await app.openDir('Ordner für Demo-Bibliothek und Demo-Daten wählen');
    if (!dir) { setBusy(false); return; }
    const d = await guard(app.createDemo(dir), toast);
    if (d) {
      await guard(engine.createLibrary(dir, 'AlpenStudio Demo'), toast);
      const r = await guard(engine.importPaths([d.dir]), toast);
      if (r) {
        await guard(engine.createSkiday({ localDate: d.localDate, title: `Demo ${d.resort}`, resortId: 'saalbach' }), toast);
        toast(`${r.imported.length} Demo-Dateien importiert, Skitag ${d.localDate} angelegt`);
      }
    }
    setBusy(false);
    refreshStatus();
  }

  return (
    <div className="welcome">
      <div className="box col" style={{ gap: 18 }}>
        <div>
          <h1>AlpenStudio</h1>
          <div className="muted">Actioncam-Medien-, Telemetrie- und Produktionsplattform · GoPro · Insta360 X6 · Garmin · Slopes</div>
        </div>
        <div className="grid g2">
          <div className="card col">
            <h2>Neue Bibliothek</h2>
            <div className="muted small">Portable Bibliothek (Ordner <span className="mono">*.library</span>) – ideal auf der externen SSD. Caches/Proxys bleiben lokal auf diesem Rechner.</div>
            <label className="f">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
            <button className="btn primary" disabled={busy} onClick={create}>Ordner wählen & anlegen</button>
          </div>
          <div className="card col">
            <h2>Bibliothek öffnen</h2>
            <div className="muted small">Laufwerksbuchstabe egal – Referenzen sind bibliotheksrelativ.</div>
            <button className="btn" onClick={() => open()}>Bibliothek öffnen…</button>
            {recent.length > 0 && <h3>Zuletzt verwendet</h3>}
            {recent.map((r) => <button key={r} className="btn ghost sm" style={{ justifyContent: 'flex-start' }} onClick={() => open(r)} title={r}>📁 {r}</button>)}
          </div>
        </div>
        <div className="card row">
          <div className="sp">
            <b>Demo ausprobieren</b>
            <div className="muted small">Erzeugt synthetische Testdaten (Saalbach-Skitag: Garmin-FIT, Slopes, GPX, drei Testvideos) und importiert sie in eine neue Demo-Bibliothek.</div>
          </div>
          <button className="btn" disabled={busy} onClick={demo}>{busy ? 'Arbeite…' : 'Demo-Bibliothek erstellen'}</button>
        </div>
        <div className="small muted">
          FFmpeg: {tool ? (tool.ffmpeg ? <span className="badge ok">{tool.ffmpeg.slice(0, 40)}</span> : <span className="badge err">nicht gefunden – bitte FFmpeg installieren ({platform === 'darwin' ? 'Terminal: brew install ffmpeg' : 'winget install Gyan.FFmpeg'})</span>) : '…'}
          {' '}{tool?.nvenc && <span className="badge acc">NVENC verfügbar</span>}
          {' '}{tool?.videotoolbox && <span className="badge acc">VideoToolbox verfügbar</span>}
        </div>
      </div>
    </div>
  );
}
