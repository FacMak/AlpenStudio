// After Effects end-to-end test of the AlpenStudio CEP panel against the REAL running AlpenStudio app.
// Prereqs: AlpenStudio running with the fixture library (scripts/host-fixture.ts), AE 2026 running with the
// AlpenStudio panel open and CEP remote debugging enabled (.debug file, port 8099).
// usage: node scripts/ae-e2e.mjs <fixture.json> <evidenceDir> [--quit]
import fs from 'node:fs';
import path from 'node:path';

const [fixtureFile, evDir] = process.argv.slice(2);
const fx = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
fs.mkdirSync(evDir, { recursive: true });
const settings = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, 'AlpenStudio', 'settings.json'), 'utf8'));
const BRIDGE = `http://127.0.0.1:${settings.bridgeActivePort ?? 47831}`;
const H = { 'x-alpenstudio-token': settings.bridgeToken, 'content-type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { startedAt: new Date().toISOString(), steps: [] };
const step = (name, ok, data) => { report.steps.push({ name, ok, ...data }); console.log(`${ok ? 'OK ' : 'FAIL'} ${name}`, data ? JSON.stringify(data).slice(0, 300) : ''); };

const targets = await (await fetch('http://127.0.0.1:8099/json/list')).json();
const t = targets.find((x) => x.title === 'AlpenStudio');
if (!t) throw new Error('AlpenStudio panel not found on CEP debug port');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
let seq = 0;
const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
const cdp = (method, params = {}) => new Promise((ok) => { const id = ++seq; pending.set(id, ok); ws.send(JSON.stringify({ id, method, params })); });
async function js(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
}
const es = (code) => js(`es(${JSON.stringify(code)})`);
const panelLog = () => js(`document.getElementById('log').textContent`);

try {
  await js('connect()');
  const st = await js(`document.getElementById('st').textContent`);
  step('panel connects to AlpenStudio bridge', /alpenstudio/i.test(st), { status: st });

  const comp = await es(`(function(){ if (app.project) app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES); app.newProject();
    var c = app.project.items.addComp('AlpenStudioTest', 1280, 720, 1, 4, 30); c.openInViewer();
    return tmObj({ ok: app.project.activeItem === c, name: c.name }); })()`);
  step('throwaway comp 1280x720@30 active', comp.ok, comp);

  const startIso = new Date(fx.runStartUtcMs).toISOString().slice(0, 23);
  await js(`document.getElementById('project').value = ${JSON.stringify(fx.projectId)}; loadWidgets()`);
  await js(`document.getElementById('widget').value = 'set:${fx.setId}'; document.getElementById('start').value = '${startIso}'; true`);
  const t0 = Date.now();
  await js(`document.getElementById('render').onclick()`);
  const log1 = await panelLog();
  const imp = await es(`(function(){ var c = app.project.activeItem; var L = c.layer(1); var it = L.source;
    return tmObj({ ok: true, layers: c.numLayers, file: it.mainSource.file.fsName, hasAlpha: it.mainSource.hasAlpha, alphaMode: String(it.mainSource.alphaMode),
      premul: it.mainSource.alphaMode === AlphaMode.PREMULTIPLIED, straight: it.mainSource.alphaMode === AlphaMode.STRAIGHT, w: it.width, h: it.height, fps: it.frameRate, dur: it.duration, comment: L.comment }); })()`);
  step('"Overlay rendern" → ProRes 4444 imported with alpha', imp.layers === 1 && imp.hasAlpha === true && imp.w === 1280 && imp.h === 720 && Math.abs(imp.fps - 30) < 0.01,
    { ...imp, seconds: (Date.now() - t0) / 1000, panelLog: log1.split('\n').slice(0, 3) });

  // move the layer (host-side edit that must survive the round trip), select it, start handoff
  await es(`(function(){ var L = app.project.activeItem.layer(1); L.property('Position').setValue([400, 300]); L.selected = true; return tmObj({ ok: true }); })()`);
  await js(`window.__editDone = document.getElementById('edit').onclick(); true`);
  let h = null;
  for (let i = 0; i < 30 && !h; i++) { await sleep(500); h = (await (await fetch(`${BRIDGE}/api/handoffs`, { headers: H })).json()).find((x) => x.host === 'aftereffects' && x.status === 'open'); }
  step('"In AlpenStudio bearbeiten" opens handoff in AlpenStudio', !!h, h && { token: h.token.slice(0, 8), context: h.context });
  if (h) {
    // simulate the user's "Rendern & zurückgeben" in AlpenStudio (same code path as the UI button)
    const c = await (await fetch(`${BRIDGE}/api/handoff/${h.token}/complete`, { method: 'POST', headers: H, body: '{}' })).json();
    step('AlpenStudio completes handoff (re-render)', c.status === 'rendering', { status: c.status });
    await js('window.__editDone');
    const log2 = await panelLog();
    const rep = await es(`(function(){ var L = app.project.activeItem.layer(1); var it = L.source;
      return tmObj({ ok: true, file: it.mainSource.file.fsName, hasAlpha: it.mainSource.hasAlpha, straight: it.mainSource.alphaMode === AlphaMode.STRAIGHT,
        pos: L.property('Position').value.join(','), comment: L.source.comment }); })()`);
    step('footage replaced, alpha kept, host transform preserved', rep.file !== imp.file && rep.hasAlpha === true && rep.pos.indexOf('400,300') === 0 && /rev=1/.test(rep.comment),
      { ...rep, panelLog: log2.split('\n').slice(0, 2) });
  }
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) fs.writeFileSync(path.join(evDir, 'ae-panel.png'), Buffer.from(shot.result.data, 'base64'));
} catch (e) {
  step('exception', false, { error: String(e?.stack ?? e) });
}
report.ok = report.steps.every((s) => s.ok);
fs.writeFileSync(path.join(evDir, 'ae-e2e-report.json'), JSON.stringify(report, null, 2));
if (process.argv.includes('--quit')) { try { await es(`(function(){ app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES); app.quit(); return tmObj({ok:true}); })()`); } catch { /* AE gone */ } }
ws.close();
console.log(report.ok ? 'AE E2E: BESTANDEN' : 'AE E2E: FEHLER');
process.exit(report.ok ? 0 : 1);
