import { useState } from 'react';
import { engine, app, useLoad } from '../api.ts';
import { useApp, guard } from '../App.tsx';

export function Settings() {
  const { toast, refreshStatus, status } = useApp();
  const { data: s, reload } = useLoad(() => app.settings(), []);
  const { data: info } = useLoad(() => app.info(), []);
  const { data: bridge, reload: rb } = useLoad(() => app.bridgeStatus(), []);
  const { data: ai } = useLoad(() => app.aiStatus(), []);
  const { data: plugins, reload: rp } = useLoad(() => app.pluginStatus(), []);
  const mcp = (s?.mcp as { enabled?: boolean; allowWrite?: boolean; port?: number } | undefined) ?? {};
  const [busy, setBusy] = useState(false);
  async function setMcp(p: Record<string, unknown>) { await guard(app.setSetting('mcp', { ...mcp, ...p }), toast, 'MCP-Einstellungen übernommen'); reload(); rb(); }
  const exe = info ? `${info.userData}` : '';
  const mcpCmd = info ? JSON.stringify({ mcpServers: { alpenstudio: { command: 'AlpenStudio-MCP (siehe unten)', args: [] } } }) : '';
  void mcpCmd;
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <div className="card col">
        <h2>Bibliothek</h2>
        <div className="kv"><div>Geöffnet</div><div className="mono">{status.root}</div><div>Lokale Caches</div><div className="mono">{status.cacheDir}</div></div>
        <div className="row">
          <button className="btn" onClick={async () => { await guard(engine.closeLibrary(), toast); refreshStatus(); }}>Bibliothek schließen</button>
          <label className="row small"><input type="checkbox" checked={s?.autoOpenLast !== false} onChange={async (e) => { await app.setSetting('autoOpenLast', e.target.checked); reload(); }} /> Beim Start zuletzt geöffnete Bibliothek laden</label>
        </div>
        <h3>Render-Ausgabe</h3>
        <div className="row"><span className="mono small sp">{String(s?.renderOutputDir ?? `Standard: ${info?.renderDefault ?? ''}`)}</span>
          <button className="btn sm" onClick={async () => { const d = await app.openDir('Ausgabeordner für Renderings'); if (d) { await app.setSetting('renderOutputDir', d); reload(); } }}>Ändern…</button></div>
        <h3>Version</h3>
        <div className="small muted">AlpenStudio {info?.version} · {info?.platform} · Einstellungen: <span className="mono">{exe}</span></div>
      </div>

      <div className="card col">
        <h2>MCP-Schnittstelle (Model Context Protocol)</h2>
        <div className="small muted">Lokaler MCP-Server für KI-Agenten (Claude Code, lokale Clients). Nur 127.0.0.1, Token-geschützt, alle Eingaben schema-validiert, Originalmedien nie veränderbar, Schreibaktionen im Ereignisprotokoll.</div>
        <label className="row"><input type="checkbox" checked={mcp.enabled !== false} onChange={(e) => setMcp({ enabled: e.target.checked })} /> MCP aktiviert</label>
        <label className="row"><input type="checkbox" checked={mcp.allowWrite === true} onChange={(e) => setMcp({ allowWrite: e.target.checked })} /> Schreibzugriff erlauben (Projekte, Sync, Widgets, Sequenzen, Karten)</label>
        <div className="small muted">Render-Jobs über MCP erfordern zusätzlich eine explizite Bestätigung (confirm=true).</div>
        <div className="kv"><div>Status</div><div>{bridge?.running ? <span className="badge ok">läuft · http://127.0.0.1:{bridge.port}/mcp</span> : <span className="badge err">aus</span>}</div></div>
        <h3>In Claude Code einbinden</h3>
        <pre className="mono small" style={{ whiteSpace: 'pre-wrap', background: '#0e1117', padding: 10, borderRadius: 8 }}>{info ? (info.platform === 'darwin' ? `claude mcp add alpenstudio -- /bin/sh "${info.mcpLauncher}"` : `claude mcp add alpenstudio -- "${info.mcpLauncher}"`) : '…'}</pre>
        <div className="small muted">Der stdio-Server leitet an die laufende App weiter (ein Schreiber pro Bibliothek) oder öffnet die zuletzt verwendete Bibliothek selbst, wenn die App nicht läuft. Token liegt lokal in den Einstellungen.</div>
      </div>

      <div className="card col">
        <h2>Lokale KI</h2>
        {ai?.available ? (
          <>
            <div className="small">Ollama erreichbar · Standardmodell <b>{ai.defaultModel}</b></div>
            <table className="t small"><tbody>{ai.models.map((m) => <tr key={m.name}><td>{m.name}</td><td>{m.sizeGb} GB</td><td>{m.vision ? <span className="badge acc">Bild</span> : ''}</td><td>{ai.loaded.includes(m.name) ? <span className="badge ok">geladen</span> : ''}</td></tr>)}</tbody></table>
          </>
        ) : <div className="notice small">Ollama nicht erreichbar ({ai?.error}). AlpenStudio verbindet sich ausschließlich mit http://127.0.0.1:11434.</div>}
        <div className="small muted">Nur lokale Modelle (keine Cloud-APIs). Beim Rendern werden Modelle entladen (VRAM-Freigabe) und danach bei Bedarf neu geladen.</div>
      </div>

      <div className="card col">
        <h2>Schnittprogramm-Integrationen</h2>
        <div className="small muted">After Effects (CEP-Panel) und DaVinci Resolve Studio (Workflow-Integration + Skript) sprechen über die lokale Bridge mit AlpenStudio.</div>
        <pre className="mono small" style={{ whiteSpace: 'pre-wrap', background: '#0e1117', padding: 10, borderRadius: 8, maxHeight: 200, overflow: 'auto' }}>{JSON.stringify(plugins ?? {}, null, 2)}</pre>
        <div className="row">
          <button className="btn" disabled={busy} onClick={async () => { setBusy(true); const r = await guard(app.installPlugins('aftereffects'), toast); setBusy(false); if (r) toast(r.notes.join(' · ')); rp(); }}>After-Effects-Panel installieren</button>
          <button className="btn" disabled={busy} onClick={async () => { setBusy(true); const r = await guard(app.installPlugins('resolve'), toast); setBusy(false); if (r) toast(r.notes.join(' · ')); rp(); }}>Resolve-Integration installieren</button>
        </div>
      </div>
    </div>
  );
}
