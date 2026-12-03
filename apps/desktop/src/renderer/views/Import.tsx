import { useState } from 'react';
import { engine, app, useEngineEvent, fmt, type ScanItem, type ImportResult, type ImportProgress } from '../api.ts';
import { useApp, guard } from '../App.tsx';

const DEV: Record<string, string> = { gopro: 'GoPro', insta360: 'Insta360', garmin: 'Garmin', slopes: 'Slopes', unknown: '–' };

export function ImportView() {
  const { toast, go } = useApp();
  const [paths, setPaths] = useState<string[]>([]);
  const [items, setItems] = useState<ScanItem[] | null>(null);
  const [over, setOver] = useState(false);
  const [prog, setProg] = useState<ImportProgress | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [running, setRunning] = useState(false);
  useEngineEvent(['import-progress'], (_c, p) => setProg(p as ImportProgress));

  async function addPaths(p: string[]) {
    if (!p.length) return;
    const all = [...new Set([...paths, ...p])];
    setPaths(all);
    setItems(await engine.scan(all));
    setResult(null);
  }
  async function run() {
    setRunning(true);
    setResult(null);
    const r = await guard(engine.importPaths(paths), toast);
    setRunning(false);
    if (r) { setResult(r); toast(`${r.imported.length} importiert, ${r.duplicates.length} Duplikate übersprungen`); }
  }

  const use = (items ?? []).filter((i) => i.kind !== 'ignored');
  const ign = (items ?? []).filter((i) => i.kind === 'ignored');
  const bytes = use.reduce((a, i) => a + i.size, 0);
  const groups = new Map<string, ScanItem[]>();
  for (const i of use) {
    const k = i.recordingId ? `${DEV[i.device]} Aufnahme ${i.recordingId}` : `${DEV[i.device] === '–' ? '' : DEV[i.device] + ' · '}${i.kind}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }

  return (
    <div className="col" style={{ gap: 14 }}>
      <div
        className={`drop ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void addPaths([...e.dataTransfer.files].map((f) => window.alpenstudio.pathForFile(f))); }}
      >
        <div style={{ fontSize: 28 }}>⇣</div>
        <div>Speicherkarte, Kamera-Ordner oder Dateien hierher ziehen</div>
        <div className="small">GoPro (DCIM, GX/GH-Kapitel) · Insta360 X6 (2:1-Export aus Insta360 Studio) · Garmin .fit · Slopes .slopes/.kmz/.gpx · GPX/KML/GeoJSON · Audio · Grafiken/SVG · Schriften · Vorlagen</div>
        <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
          <button className="btn" onClick={async () => addPaths(await app.openFiles())}>Dateien/Ordner wählen…</button>
        </div>
      </div>

      <div className="notice info small">
        <b>Copy-first & nicht-destruktiv:</b> Quellen werden nur gelesen, in die Bibliothek kopiert, per SHA-256 verifiziert und schreibgeschützt abgelegt.
        Duplikate werden mehrstufig erkannt (Größe → Teil-Hash → voller SHA-256) – zeitgleiche Clips verschiedener Kameras sind nie Duplikate.
        <br /><b>GoPro-Cloud:</b> Es gibt keine offizielle öffentliche Cloud-API. Lade Medien über <a href="https://gopro.com/de/at/login" target="_blank" rel="noreferrer">GoPro Quik (Web)</a> herunter und importiere den Download-Ordner hier.
      </div>

      {items && (
        <div className="card col">
          <div className="row">
            <h2 className="sp" style={{ margin: 0 }}>{use.length} Dateien · {fmt.bytes(bytes)}</h2>
            {ign.length > 0 && <span className="badge" title={ign.slice(0, 20).map((i) => `${i.name}: ${i.note}`).join('\n')}>{ign.length} ignoriert (LRV/THM/unbekannt)</span>}
            <button className="btn" onClick={() => { setPaths([]); setItems(null); }}>Leeren</button>
            <button className="btn primary" disabled={running || !use.length} onClick={run}>{running ? 'Importiere…' : 'Importieren'}</button>
          </div>
          {running && prog && (
            <div className="col">
              <div className="progress"><div style={{ width: `${prog.bytesTotal ? ((prog.bytesDone ?? 0) / prog.bytesTotal) * 100 : (prog.index / Math.max(1, prog.total)) * 100}%` }} /></div>
              <div className="small muted">{prog.phase} · {prog.index + 1}/{prog.total} · {prog.file}</div>
            </div>
          )}
          <div style={{ maxHeight: 360, overflow: 'auto' }}>
            <table className="t">
              <thead><tr><th>Gruppe</th><th>Datei</th><th>Art</th><th>Größe</th><th>Geändert</th></tr></thead>
              <tbody>
                {[...groups].map(([g, list]) => list.map((i, k) => (
                  <tr key={i.path}><td className="muted small">{k === 0 ? g : ''}</td><td title={i.path}>{i.name}{i.chapter ? <span className="badge">Kapitel {i.chapter}</span> : null}</td><td>{i.kind}</td><td>{fmt.bytes(i.size)}</td><td className="small muted">{fmt.dateTime(i.mtimeMs)}</td></tr>
                )))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result && (
        <div className="card col">
          <h2>Import abgeschlossen</h2>
          <div className={`notice ${result.errors.length ? 'err' : 'ok'}`}>
            {result.imported.length} importiert · {result.duplicates.length} Duplikate · {result.telemetrySources.length} Telemetriequellen erkannt · {result.errors.length} Fehler
            {result.verified && !result.errors.length && <div><b>✓ Alle Kopien verifiziert – die Speicherkarte kann formatiert werden.</b></div>}
          </div>
          {result.errors.map((e, i) => <div key={i} className="small" style={{ color: 'var(--err)' }}>{e.file}: {e.error}</div>)}
          {result.duplicates.slice(0, 20).map((d, i) => <div key={i} className="small muted">Duplikat: {d.file} – {d.reason}</div>)}
          <div className="row"><button className="btn" onClick={() => go('media')}>Zum Medienpool</button><button className="btn" onClick={() => go('projects')}>Skitag anlegen</button></div>
        </div>
      )}
    </div>
  );
}
