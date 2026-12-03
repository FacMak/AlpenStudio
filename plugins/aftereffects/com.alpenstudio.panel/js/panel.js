// AlpenStudio – AE CEP panel. Talks to the AlpenStudio desktop bridge (127.0.0.1:47831, header x-alpenstudio-token).
// Uses window.__adobe_cep__.evalScript directly (what CSInterface.js wraps) – no vendored Adobe files.
// Endpoints: GET /api/status, GET /api/projects, GET /api/projects/:id/widgets, POST /api/render,
// GET /api/render-jobs/:id, POST /api/handoff, GET /api/handoff/:token.
let BRIDGE = (localStorage.getItem('alpenstudio.bridge') || 'http://127.0.0.1:47831');
const $ = (id) => document.getElementById(id);
const log = (m) => { $('log').textContent = new Date().toLocaleTimeString() + ' ' + m + '\n' + $('log').textContent; };
const evalES = (code) => new Promise((res) => window.__adobe_cep__.evalScript(code, res));
const es = async (code) => { const r = await evalES(code); try { return JSON.parse(r); } catch { throw new Error('ExtendScript: ' + r); } };
const q = (s) => JSON.stringify(String(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token = '';

async function api(method, p, body) {
  const r = await fetch(BRIDGE + p, { method, headers: { 'content-type': 'application/json', 'x-alpenstudio-token': token, 'x-alpenstudio-client': 'aftereffects-panel' },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${j.error || ''}`);
  return j;
}

// AE frameRate (float) -> rational (29.97 -> 30000/1001)
function fpsRational(f) {
  for (const b of [24, 25, 30, 48, 50, 60, 100, 120, 240]) {
    if (Math.abs(f - b) < 1e-3) return { fpsNum: b, fpsDen: 1 };
    if (Math.abs(f - (b * 1000) / 1001) < 1e-3) return { fpsNum: b * 1000, fpsDen: 1001 };
  }
  return { fpsNum: Math.round(f * 1000), fpsDen: 1000 };
}
const enc = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${String(v).replace(/[;=]/g, '_')}`).join(';');

async function connect() {
  try {
    const t = await es('alpenstudioReadToken()');
    token = t.ok ? t.token : '';
    if (t.ok && t.port && !localStorage.getItem('alpenstudio.bridge')) BRIDGE = 'http://127.0.0.1:' + t.port;
    const s = await api('GET', '/api/status');
    $('st').textContent = `${s.app} ${s.version}` + (t.ok ? '' : ' (kein Token!)');
    const projects = await api('GET', '/api/projects');
    $('project').innerHTML = projects.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
    await loadWidgets();
  } catch (e) { $('st').textContent = 'nicht erreichbar – AlpenStudio starten'; log(e.message); }
}
async function loadWidgets() {
  const pid = $('project').value; if (!pid) return;
  const w = await api('GET', `/api/projects/${pid}/widgets`);
  $('widget').innerHTML = (w.sets || []).map((s) => `<option value="set:${s.id}">Set: ${s.name}</option>`).join('') +
    (w.widgets || []).map((x) => `<option value="w:${x.id}">${x.name || x.type || x.id}</option>`).join('');
}
function selection() {
  const v = $('widget').value || '';
  return v.startsWith('set:') ? { widgetSetId: v.slice(4) } : { widgetIds: v ? [v.slice(2)] : [] };
}

async function waitJob(id) {
  for (let i = 0; i < 3600; i++) {
    const j = await api('GET', `/api/render-jobs/${id}`);
    if (j.status === 'done' && j.outputPath) return j;
    if (j.status === 'failed' || j.status === 'cancelled') throw new Error(`Render ${j.status}: ${j.error || ''}`);
    if (i % 5 === 0) log(`Render ${Math.round((j.progress || 0) * 100)} %`);
    await sleep(1000);
  }
  throw new Error('Render-Timeout');
}

$('render').onclick = async () => {
  try {
    const c = await es('alpenstudioCompInfo()'); if (!c.ok) return log(c.error);
    if (!$('start').value) return log('Start-UTC angeben');
    const startUtcMs = Date.parse($('start').value + 'Z');
    const endUtcMs = startUtcMs + Math.round(c.workAreaDuration * 1000);
    const sel = selection(); const fr = fpsRational(c.frameRate);
    const job = await api('POST', '/api/render', { projectId: $('project').value, kind: 'widget-alpha', ...sel, startUtcMs, endUtcMs,
      width: c.width, height: c.height, ...fr, format: 'prores4444' });
    log('Render-Job ' + job.id);
    const done = await waitJob(job.id);
    const tag = enc({ project: $('project').value, widgets: (sel.widgetIds || []).join(','), set: sel.widgetSetId, start: startUtcMs, end: endUtcMs, job: job.id, rev: 0 });
    const out = await es(`alpenstudioImport(${q(done.outputPath)}, ${q(tag)}, ${c.workAreaStart})`);
    log('Import ' + JSON.stringify(out));
  } catch (e) { log('FEHLER ' + e.message); }
};

$('edit').onclick = async () => {
  try {
    const t = await es('alpenstudioSelected()'); if (!t.ok) return log(t.error);
    const fr = fpsRational(Number(t.frameRate));
    const h = await api('POST', '/api/handoff', { host: 'aftereffects', projectId: t.project, widgetIds: t.widgets ? t.widgets.split(',') : [],
      widgetSetId: t.set || undefined, context: { layerName: t.layerName, width: Number(t.width), height: Number(t.height), ...fr,
        durationMs: Math.round(Number(t.durationS) * 1000), startUtcMs: Number(t.start), endUtcMs: Number(t.end), job: t.job } });
    log('Übergabe an AlpenStudio offen (' + h.token.slice(0, 8) + ') – in AlpenStudio bearbeiten und „Zurück an Host“ wählen');
    for (let i = 0; i < 7200; i++) {           // up to 2 h
      await sleep(1000);
      const s = await api('GET', `/api/handoff/${h.token}`);
      if (s.status === 'cancelled') return log('Übergabe abgebrochen');
      if (s.status === 'done' && s.outputPath && s.version > 0) {
        const tag = enc({ project: t.project, widgets: t.widgets, set: t.set, start: t.start, end: t.end, job: t.job, rev: s.version, handoff: h.token });
        const out = await es(`alpenstudioReplace("job", ${q(t.job)}, ${q(s.outputPath)}, ${q(tag)})`);
        return log('Aktualisiert ' + JSON.stringify(out));
      }
    }
  } catch (e) { log('FEHLER ' + e.message); }
};

$('project').onchange = () => loadWidgets().catch((e) => log(e.message));
$('refresh').onclick = connect;
// default start = now (user must set the real run time)
$('start').value = new Date().toISOString().slice(0, 23);
connect();
