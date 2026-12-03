import { useEffect, useMemo, useRef, useState } from 'react';
import { engine, app, useLoad, useEngineEvent, fmt, type WidgetDto, type WidgetDefinition, type HandoffDto } from '../api.ts';
import { useApp, guard } from '../App.tsx';

const STREAMS = ['speed', 'altitude', 'heart_rate', 'distance', 'gforce', 'vertical_speed', 'position', 'time', 'temperature', 'cadence', 'slope'];
const UNITS = ['km/h', 'm/s', 'mph', 'kn', 'm', 'ft', 'km', 'mi', 'bpm', 'g', '°C', '°F', '%', 'rpm', 'm/min'];
const TYPES = ['speedometer', 'digital', 'graph', 'elevation', 'minimap', 'gforce', 'bar', 'clock', 'text', 'script'];
const ANCHORS = ['tl', 'tc', 'tr', 'cl', 'c', 'cr', 'bl', 'bc', 'br'];

export function Widgets() {
  const { projectId, toast, go } = useApp();
  const pid = projectId!;
  const { data: widgets } = useLoad(() => engine.listWidgets(pid), [pid], ['widgets-changed']);
  const { data: range } = useLoad(() => app.widgetDataRange(pid), [pid]);
  const { data: runs } = useLoad(() => engine.listRuns(pid), [pid]);
  const [selId, setSelId] = useState<string | null>(null);
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [t, setT] = useState<number | null>(null);
  const [img, setImg] = useState<string | null>(null);
  const [draft, setDraft] = useState<WidgetDefinition | null>(null);
  const [playing, setPlaying] = useState(false);
  const own = (widgets ?? []).filter((w) => w.projectId === pid);
  const [active, setActive] = useState<Set<string> | null>(null);
  const sel = own.find((w) => w.id === selId) ?? null;
  useEffect(() => { setDraft(sel ? (sel.definition as unknown as WidgetDefinition) : null); }, [sel?.id, sel?.updatedUtcMs]);
  useEffect(() => { if (range && t === null) { const r = runs?.find((x) => x.kind === 'run'); setT(r ? r.startUtcMs + 30_000 : range[0] + (range[1] - range[0]) * 0.3); } }, [range, runs]);
  const activeIds = active ?? new Set(own.map((w) => w.id));
  const defs = useMemo(() => own.filter((w) => activeIds.has(w.id)).map((w) => (w.id === selId && draft ? draft : (w.definition as unknown as WidgetDefinition))), [own, activeIds, draft, selId]);
  const W = aspect === '16:9' ? 1280 : 720;
  const H = aspect === '16:9' ? 720 : 1280;
  const startRef = range?.[0] ?? 0;
  const busy = useRef(false);
  useEffect(() => {
    if (t === null || busy.current) return;
    busy.current = true;
    app.widgetPreview(pid, defs, W, H, t, (t - startRef) / 1000).then(setImg).catch((e: Error) => toast(e.message, 'err')).finally(() => { busy.current = false; });
  }, [defs, t, aspect]);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setT((x) => (x === null ? x : range && x > range[1] ? range[0] : x + 200)), 200);
    return () => clearInterval(id);
  }, [playing, range]);

  async function addPreset(p: { name: string; type: string; definition: WidgetDefinition }) {
    const w = await guard(engine.saveWidget({ projectId: pid, name: p.name, type: p.type, definition: p.definition }), toast);
    if (w) setSelId(w.id);
  }
  async function saveDraft() {
    if (!sel || !draft) return;
    const v = await app.widgetValidate(draft);
    if (!v.ok) { toast(`Ungültig: ${v.errors?.join('; ')}`, 'err'); return; }
    await guard(engine.saveWidget({ id: sel.id, projectId: pid, name: sel.name, type: draft.type, definition: draft }), toast, 'Widget gespeichert');
  }

  return (
    <div className="grid" style={{ gridTemplateColumns: '280px 1fr 360px', alignItems: 'start' }}>
      <div className="col">
        <div className="card col">
          <h2>Widgets im Projekt</h2>
          {own.map((w) => (
            <div key={w.id} className={`seq-item row ${selId === w.id ? 'sel' : ''}`} onClick={() => setSelId(w.id)}>
              <input type="checkbox" checked={activeIds.has(w.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => { const n = new Set(activeIds); if (e.target.checked) n.add(w.id); else n.delete(w.id); setActive(n); }} />
              <span className="sp"><b>{w.name}</b><div className="muted">{w.type}</div></span>
              <button className="btn sm danger" onClick={(e) => { e.stopPropagation(); void guard(engine.deleteWidget(w.id), toast); }}>✕</button>
            </div>
          ))}
          {!own.length && <div className="muted small">Noch keine Widgets – Preset wählen oder per KI erzeugen.</div>}
        </div>
        <Presets onAdd={addPreset} />
        <ScriptAndTemplates pid={pid} onCreated={setSelId} toast={toast} />
        <AiPanel pid={pid} onCreated={setSelId} toast={toast} />
      </div>
      <div className="col">
        <div className="row">
          <div className="pill-toggle"><button className={aspect === '16:9' ? 'on' : ''} onClick={() => setAspect('16:9')}>16:9</button><button className={aspect === '9:16' ? 'on' : ''} onClick={() => setAspect('9:16')}>9:16</button></div>
          <button className="btn sm" onClick={() => setPlaying(!playing)}>{playing ? '⏸' : '▶'}</button>
          <span className="muted small sp">{t ? fmt.dateTime(t) : 'keine Telemetrie im Projekt'}</span>
          <select onChange={(e) => { const r = runs?.find((x) => x.id === e.target.value); if (r) setT(r.startUtcMs + 5000); }} value=""><option value="">Zu Run springen…</option>{(runs ?? []).filter((r) => r.kind === 'run').map((r) => <option key={r.id} value={r.id}>{r.name} · {fmt.time(r.startUtcMs)}</option>)}</select>
        </div>
        <div style={{ background: 'repeating-conic-gradient(#1a1f27 0% 25%, #141820 0% 50%) 50% / 24px 24px', borderRadius: 8, overflow: 'hidden', maxHeight: '64vh', display: 'flex', justifyContent: 'center' }}>
          {img && <img src={img} style={{ maxWidth: '100%', maxHeight: '64vh', objectFit: 'contain' }} />}
        </div>
        {range && <input type="range" min={range[0]} max={range[1]} step={100} value={t ?? range[0]} onChange={(e) => setT(Number(e.target.value))} />}
        <div className="muted small">Vorschau = exakt der Render-Pfad (Skia/@napi-rs/canvas, zeitbasiert). Datenqualität: „≈“/gestrichelt = interpoliert, „⇄“ = Ersatzquelle, „—“ = keine Daten.</div>
        <ExportAlpha pid={pid} defs={own.filter((w) => activeIds.has(w.id)).map((w) => w.id)} runs={runs ?? []} range={range ?? null} toast={toast} go={go} />
        <Handoffs pid={pid} widgetIds={own.filter((w) => activeIds.has(w.id)).map((w) => w.id)} toast={toast} />
      </div>
      <div className="card col">
        {sel && draft ? <Editor key={sel.id} w={sel} draft={draft} setDraft={setDraft} onSave={saveDraft} toast={toast} /> : <div className="empty">Widget auswählen, um es zu bearbeiten.</div>}
      </div>
    </div>
  );
}

function ScriptAndTemplates({ pid, onCreated, toast }: { pid: string; onCreated: (id: string) => void; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const [report, setReport] = useState<{ source: string; mapped: string[]; approximated: string[]; notImported: string[]; created: string[] } | null>(null);
  async function addScript() {
    const code = await app.scriptExample();
    const w = await guard(engine.saveWidget({ projectId: pid, name: 'Skript-Widget', type: 'script', definition: { version: 1, type: 'script', layout: { x: 0.05, y: 0.3, w: 0.3, h: 0.1, anchor: 'tl' }, script: { code } } }), toast, 'Skript-Widget angelegt');
    if (w) onCreated(w.id);
  }
  async function importTpl() {
    const files = await app.openFiles();
    const f = files.find((x) => /\.(aep|toptrn)$/i.test(x));
    if (!f) { if (files.length) toast('Bitte eine .aep- oder .toptrn-Datei wählen', 'err'); return; }
    const r = await guard(app.importTemplate(pid, f), toast);
    if (r) { setReport(r); toast(`${r.created.length} Widget(s) aus Vorlage übernommen`); if (r.created[0]) onCreated(r.created[0]); }
  }
  return (
    <div className="card col">
      <h2>Skripte & Vorlagen</h2>
      <div className="row"><button className="btn sm" onClick={addScript}>＋ Programmierbares Widget</button><button className="btn sm" onClick={importTpl}>Vorlage importieren (.aep / .toptrn)…</button></div>
      {report && (
        <div className="small col">
          <b>{report.source}: {report.created.length} Widget(s) – Vorschlag, nicht pixelgleich</b>
          {report.mapped.slice(0, 6).map((m, i) => <div key={i} className="muted">✓ {m}</div>)}
          {report.approximated.slice(0, 4).map((m, i) => <div key={i} style={{ color: 'var(--warn)' }}>≈ {m}</div>)}
          {report.notImported.slice(0, 6).map((m, i) => <div key={i} style={{ color: 'var(--err)' }}>✕ {m}</div>)}
        </div>
      )}
    </div>
  );
}

function Presets({ onAdd }: { onAdd: (p: { name: string; type: string; definition: WidgetDefinition }) => void }) {
  const { data } = useLoad(() => app.widgetPresets(), []);
  return (
    <div className="card col">
      <h2>Presets</h2>
      <div className="row">{(data ?? []).map((p) => <button key={p.name} className="btn sm" onClick={() => onAdd(p)}>＋ {p.name}</button>)}</div>
      <button className="btn sm" onClick={() => (data ?? []).forEach(onAdd)}>Komplettes Ski-HUD hinzufügen</button>
    </div>
  );
}

function AiPanel({ pid, onCreated, toast }: { pid: string; onCreated: (id: string) => void; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const { data: st } = useLoad(() => app.aiStatus(), []);
  const [prompt, setPrompt] = useState('Großer runder Tacho in km/h unten links, Akzentfarbe orange, max 120');
  const [image, setImage] = useState('');
  const [busy, setBusy] = useState(false);
  async function gen() {
    setBusy(true);
    const r = await guard(app.aiWidget(prompt, image || undefined), toast);
    setBusy(false);
    if (r) {
      const w = await guard(engine.saveWidget({ projectId: pid, name: `KI: ${prompt.slice(0, 30)}`, type: r.definition.type, definition: r.definition }), toast, `Widget von ${r.model} in ${(r.ms / 1000).toFixed(1)} s erzeugt`);
      if (w) onCreated(w.id);
    }
  }
  return (
    <div className="card col">
      <h2>Lokale KI (offline)</h2>
      {!st?.available ? <div className="notice small">Ollama nicht erreichbar. Installieren (ollama.com) und z. B. <span className="mono">ollama pull qwen3:4b</span> ausführen. Es werden ausschließlich lokale Modelle genutzt.</div> : (
        <>
          <div className="small muted">Modell: {st.defaultModel} · {st.models.length} installiert{st.paused && <span className="badge warn">pausiert (Render läuft)</span>}</div>
          <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <input placeholder="optional: Bildpfad (PNG/JPG) für Bild→Widget" value={image} onChange={(e) => setImage(e.target.value)} />
          <button className="btn primary" disabled={busy || st.paused} onClick={gen}>{busy ? 'Generiere…' : 'Widget erzeugen'}</button>
          <div className="muted small">KI-Vorschläge werden immer gegen das Widget-Schema validiert. Während finaler Renderjobs pausiert die KI und gibt den Grafikspeicher frei.</div>
        </>
      )}
    </div>
  );
}

function Editor({ w, draft, setDraft, onSave, toast }: { w: WidgetDto; draft: WidgetDefinition; setDraft: (d: WidgetDefinition) => void; onSave: () => void; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const [json, setJson] = useState(false);
  const [text, setText] = useState(JSON.stringify(draft, null, 2));
  const [portrait, setPortrait] = useState(false);
  useEffect(() => setText(JSON.stringify(draft, null, 2)), [draft]);
  const L = (portrait ? draft.portrait ?? draft.layout : draft.layout);
  const setL = (k: string, v: number | string) => {
    const nl = { ...L, [k]: v };
    setDraft(portrait ? { ...draft, portrait: nl as WidgetDefinition['layout'] } : { ...draft, layout: nl as WidgetDefinition['layout'] });
  };
  const b = draft.binding;
  const st = draft.style ?? {};
  const setB = (k: string, v: unknown) => setDraft({ ...draft, binding: { ...(b ?? { stream: 'speed' }), [k]: v } as WidgetDefinition['binding'] });
  const setS = (k: string, v: unknown) => setDraft({ ...draft, style: { ...st, [k]: v } });
  const fadeIn = () => setDraft({ ...draft, animations: [{ property: 'opacity', keyframes: [{ t: 0, value: 0 }, { t: 0.6, value: 1, easing: 'easeOut' }] }, { property: 'y', keyframes: [{ t: 0, value: 0.03 }, { t: 0.6, value: 0, easing: 'easeOut' }] }] });
  return (
    <>
      <div className="row"><h2 className="sp" style={{ margin: 0 }}>{w.name}</h2><button className="btn sm" onClick={() => setJson(!json)}>{json ? 'Formular' : 'JSON'}</button><button className="btn primary sm" onClick={onSave}>Speichern</button></div>
      {json ? (
        <>
          <textarea rows={28} className="mono" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn" onClick={async () => { try { const d = JSON.parse(text); const v = await app.widgetValidate(d); if (!v.ok) toast(v.errors!.join('; '), 'err'); else setDraft(d); } catch (e) { toast((e as Error).message, 'err'); } }}>Übernehmen & validieren</button>
        </>
      ) : (
        <>
          <label className="f">Typ<select value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.target.value as WidgetDefinition['type'] })}>{TYPES.map((x) => <option key={x}>{x}</option>)}</select></label>
          {draft.type === 'script' ? (
            <label className="f">Skript (läuft isoliert in QuickJS-Sandbox: nur Zeichenbefehle, kein Netz/Dateizugriff, 50-ms-Zeitlimit pro Frame)
              <textarea rows={18} className="mono" value={draft.script?.code ?? ''} onChange={(e) => setDraft({ ...draft, script: { code: e.target.value } })} />
            </label>
          ) : draft.type === 'text' ? <label className="f">Text<input value={draft.text ?? ''} onChange={(e) => setDraft({ ...draft, text: e.target.value })} /></label> : (
            <div className="grid g2">
              <label className="f">Datenquelle<select value={b?.stream ?? 'speed'} onChange={(e) => setB('stream', e.target.value)}>{STREAMS.map((x) => <option key={x}>{x}</option>)}</select></label>
              <label className="f">Einheit<select value={b?.unit ?? ''} onChange={(e) => setB('unit', e.target.value || undefined)}><option value="">Standard</option>{UNITS.map((x) => <option key={x}>{x}</option>)}</select></label>
              <label className="f">Dezimalen<input type="number" min={0} max={4} value={b?.decimals ?? 0} onChange={(e) => setB('decimals', Number(e.target.value))} /></label>
              <label className="f">Glättung (s)<input type="number" step={0.1} min={0} max={10} value={b?.smoothingS ?? 0} onChange={(e) => setB('smoothingS', Number(e.target.value))} /></label>
              <label className="f">Min<input type="number" value={b?.min ?? ''} onChange={(e) => setB('min', e.target.value === '' ? undefined : Number(e.target.value))} /></label>
              <label className="f">Max<input type="number" value={b?.max ?? ''} onChange={(e) => setB('max', e.target.value === '' ? undefined : Number(e.target.value))} /></label>
            </div>
          )}
          <h3>Stil</h3>
          <div className="grid g2">
            <label className="f">Beschriftung<input value={st.label ?? ''} onChange={(e) => setS('label', e.target.value || undefined)} /></label>
            <label className="f">Schrift<input value={st.font ?? ''} placeholder="Segoe UI" onChange={(e) => setS('font', e.target.value || undefined)} /></label>
            <label className="f">Textfarbe<input type="color" value={(st.color ?? '#FFFFFF').slice(0, 7)} onChange={(e) => setS('color', e.target.value.toUpperCase())} /></label>
            <label className="f">Akzent<input type="color" value={(st.accent ?? '#33C3F0').slice(0, 7)} onChange={(e) => setS('accent', e.target.value.toUpperCase())} /></label>
            <label className="f">Hintergrund<input type="color" value={(st.background ?? '#000000').slice(0, 7)} onChange={(e) => setS('background', e.target.value.toUpperCase() + (st.background?.slice(7) ?? '80'))} /></label>
            <label className="f">Deckkraft BG<input type="range" min={0} max={255} value={parseInt((st.background ?? '#00000080').slice(7, 9) || 'FF', 16)} onChange={(e) => setS('background', (st.background ?? '#000000').slice(0, 7) + Number(e.target.value).toString(16).padStart(2, '0').toUpperCase())} /></label>
          </div>
          <label className="row small"><input type="checkbox" checked={st.showQuality !== false} onChange={(e) => setS('showQuality', e.target.checked)} /> Datenqualität anzeigen (empfohlen)</label>
          <h3><span className="pill-toggle"><button className={!portrait ? 'on' : ''} onClick={() => setPortrait(false)}>Layout 16:9</button><button className={portrait ? 'on' : ''} onClick={() => setPortrait(true)}>Layout 9:16</button></span></h3>
          {portrait && !draft.portrait && <button className="btn sm" onClick={() => setDraft({ ...draft, portrait: { ...draft.layout } })}>Eigenes 9:16-Layout anlegen</button>}
          <div className="grid g2">
            {(['x', 'y', 'w', 'h'] as const).map((k) => <label key={k} className="f">{k} ({(L[k] * 100).toFixed(0)} %)<input type="range" min={k === 'w' || k === 'h' ? 0.02 : 0} max={1} step={0.005} value={L[k]} onChange={(e) => setL(k, Number(e.target.value))} /></label>)}
            <label className="f">Anker<select value={L.anchor} onChange={(e) => setL('anchor', e.target.value)}>{ANCHORS.map((x) => <option key={x}>{x}</option>)}</select></label>
          </div>
          <h3>Animation (Sekunden, FPS-unabhängig)</h3>
          <div className="row"><button className="btn sm" onClick={fadeIn}>Einblenden + Hochschieben</button><button className="btn sm" onClick={() => setDraft({ ...draft, animations: [] })}>Keine</button><span className="muted small">{draft.animations?.length ?? 0} Spuren</span></div>
        </>
      )}
    </>
  );
}

function ExportAlpha({ pid, defs, runs, range, toast, go }: { pid: string; defs: string[]; runs: { id: string; kind: string; name: string | null; startUtcMs: number; endUtcMs: number }[]; range: [number, number] | null; toast: (m: string, k?: 'ok' | 'err') => void; go: (v: never) => void }) {
  const [runId, setRunId] = useState('');
  const [size, setSize] = useState('3840x2160');
  const [fps, setFps] = useState('60000/1001');
  const [format, setFormat] = useState<'prores4444' | 'png'>('prores4444');
  async function run() {
    const r = runs.find((x) => x.id === runId);
    const a = r?.startUtcMs ?? range?.[0];
    const b = r?.endUtcMs ?? Math.min(range?.[1] ?? 0, (range?.[0] ?? 0) + 60_000);
    if (!a || !b || !defs.length) { toast('Widgets und Zeitbereich wählen', 'err'); return; }
    const [W, H] = size.split('x').map(Number);
    const [n, d] = fps.split('/').map(Number);
    const j = await guard(engine.queueRender({ projectId: pid, preset: { kind: 'widget-alpha', widgetIds: defs, startUtcMs: a, endUtcMs: b, width: W, height: H, fpsNum: n, fpsDen: d, format } }), toast, 'Alpha-Export eingereiht');
    if (j) go('render' as never);
  }
  return (
    <div className="card col">
      <h2>Overlay mit Transparenz exportieren (für AE / Resolve)</h2>
      <div className="row">
        <select value={runId} onChange={(e) => setRunId(e.target.value)}><option value="">erste Minute der Telemetrie</option>{runs.map((r) => <option key={r.id} value={r.id}>{r.name ?? r.kind} · {fmt.time(r.startUtcMs)} ({fmt.dur(r.endUtcMs - r.startUtcMs)})</option>)}</select>
        <select value={size} onChange={(e) => setSize(e.target.value)}>{['1920x1080', '3840x2160', '1080x1920', '2160x3840'].map((s) => <option key={s}>{s}</option>)}</select>
        <select value={fps} onChange={(e) => setFps(e.target.value)}>{['30000/1001', '60000/1001', '120000/1001', '25/1', '50/1'].map((s) => <option key={s}>{s}</option>)}</select>
        <select value={format} onChange={(e) => setFormat(e.target.value as 'png')}><option value="prores4444">ProRes 4444 (Alpha)</option><option value="png">PNG-Sequenz (Alpha)</option></select>
        <button className="btn primary" onClick={run}>Exportieren</button>
        <button className="btn" title="Erzeugt einen DaVinci-Resolve-Fusion-Titel mit eingebetteten Geschwindigkeitswerten (Edit-Seite → Effekte → Titel → AlpenStudio); Schrift, Farbe und Position sind im Resolve-Inspector editierbar." onClick={async () => {
          const r = runs.find((x) => x.id === runId);
          const a = r?.startUtcMs ?? range?.[0];
          const b = r?.endUtcMs ?? Math.min(range?.[1] ?? 0, (range?.[0] ?? 0) + 60_000);
          if (!a || !b) { toast('Kein Zeitbereich mit Telemetrie', 'err'); return; }
          const t = await guard(app.installResolveTitle({ projectId: pid, startUtcMs: a, endUtcMs: b, name: `AlpenStudio Speed ${r?.name ?? ''}`.trim() }), toast);
          if (t) toast(`Resolve-Titel „${t.name}“ installiert (${t.samples} Werte${t.missing ? `, ${t.missing} ohne Daten → „--“` : ''}). Resolve neu starten, falls er nicht erscheint.`);
        }}>Als Resolve-Titel installieren</button>
      </div>
      <div className="muted small">DNxHR unterstützt keine Transparenz – daher ProRes 4444 bzw. PNG. Jeder Export wird automatisch auf Alpha geprüft.</div>
    </div>
  );
}

function Handoffs({ pid, widgetIds, toast }: { pid: string; widgetIds: string[]; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const { data, reload } = useLoad(() => app.bridgeStatus(), []);
  useEngineEvent(['handoff', 'render-changed'], reload);
  const open = (data?.handoffs ?? []).filter((h: HandoffDto) => h.status === 'open' || h.status === 'rendering');
  if (!open.length) return null;
  return (
    <div className="card col">
      <h2>Bearbeitungsanfragen aus Schnittprogrammen</h2>
      {open.map((h) => (
        <div key={h.token} className="notice info row small">
          <span className="sp"><b>{h.host === 'aftereffects' ? 'After Effects' : h.host === 'resolve' ? 'DaVinci Resolve' : h.host}</b> · {String(h.context.layerName ?? h.context.clipName ?? '')} · Status {h.status} · v{h.version}</span>
          {h.status === 'open' && <button className="btn sm primary" onClick={async () => {
            const c = h.context as { startUtcMs?: number; endUtcMs?: number; width?: number; height?: number; fpsNum?: number; fpsDen?: number; durationMs?: number };
            const range = await app.widgetDataRange(pid);
            const start = c.startUtcMs ?? range?.[0] ?? Date.now();
            await guard(app.completeHandoff(h.token, { kind: 'widget-alpha', widgetIds: h.widgetIds.length ? h.widgetIds : widgetIds, startUtcMs: start, endUtcMs: c.endUtcMs ?? start + (c.durationMs ?? 10_000), width: c.width ?? 1920, height: c.height ?? 1080, fpsNum: c.fpsNum ?? 30, fpsDen: c.fpsDen ?? 1, format: 'prores4444' }), toast, 'Wird gerendert und an das Schnittprogramm zurückgegeben');
            reload();
          }}>Rendern & zurückgeben</button>}
        </div>
      ))}
    </div>
  );
}
