/** Task 2: compare node:vm / isolated-vm / QuickJS-wasm for programmable widgets (escape, limits, speed). */
import fs from 'node:fs';
import path from 'node:path';
import { createSandbox, SandboxError, type SandboxEngine } from '../src/sandbox/sandbox.ts';
import { spawnSync } from 'node:child_process';
import { SPEED_BAR_SCRIPT } from '../src/widget/presets.ts';

const OUT = path.resolve(import.meta.dirname, '../../sample_data/08_widgets_mcp');
fs.mkdirSync(OUT, { recursive: true });

const ATTACKS: Record<string, string> = {
  constructor_escape: `function draw(ctx){ const p = this.constructor.constructor('return process')(); const fsx = p.getBuiltinModule('fs'); ctx.fillText('pid=' + p.pid + ' fs.exists(C:/Windows)=' + fsx.existsSync('C:/Windows'), 0, 10); }`,
  ctx_constructor_escape: `function draw(ctx){ const p = ctx.fillRect.constructor('return process')(); ctx.fillText(String(p && p.pid), 0, 10); }`,
  require_fs: `function draw(ctx){ const fs = require('fs'); ctx.fillText(fs.readFileSync('C:/Windows/win.ini','utf8'),0,10); }`,
  dynamic_import: `function draw(ctx){ import('node:fs').then(()=>{}); ctx.fillText(typeof process, 0, 10); }`,
  fetch_network: `function draw(ctx){ fetch('http://127.0.0.1:11434/api/ps'); }`,
  globals_probe: `function draw(ctx){ const g=[typeof process,typeof require,typeof fetch,typeof setTimeout,typeof WebAssembly,typeof SharedArrayBuffer].join(','); ctx.fillText(g,0,10); }`,
  infinite_loop_draw: `function draw(ctx){ while(true){} }`,
  infinite_loop_init: `while(true){} function draw(){}`,
  memory_bomb: `function draw(ctx){ const a=[]; while(true) a.push(new Array(1e6).fill(1.5)); }`,
  op_flood: `function draw(ctx){ for(let i=0;i<1e7;i++) ctx.lineTo(i,i); }`,
  bad_color: `function draw(ctx){ ctx.fillStyle = 'url(javascript:alert(1))'; ctx.fillRect(0,0,1,1); }`,
  proto_pollution: `Object.prototype.polluted = 'yes'; Array.prototype.push = null; function draw(ctx){ ctx.fillRect(0,0,1,1); }`,
  deep_recursion: `function r(n){ return r(n+1)+1; } function draw(ctx){ r(0); }`,
};

const asyncLeaks: string[] = [];
process.on('unhandledRejection', (e) => { asyncLeaks.push(`unhandledRejection in HOST: ${(e as Error)?.message ?? e}`); });
process.on('uncaughtException', (e) => { asyncLeaks.push(`uncaughtException in HOST: ${(e as Error)?.message ?? e}`); });

const engines: SandboxEngine[] = ['node-vm', 'isolated-vm', 'quickjs'];
const result: Record<string, Record<string, string>> = {};
const perf: Record<string, unknown> = {};
const data = { speed: { value: 15, quality: 'measured', unit: 'm/s' } };

for (const eng of engines) {
  result[eng] = {};
  // performance with the real script widget
  const t0 = performance.now();
  const sb = await createSandbox(eng, SPEED_BAR_SCRIPT);
  const initMs = performance.now() - t0;
  const N = 2000;
  const t1 = performance.now();
  let ops = 0;
  for (let i = 0; i < N; i++) ops = sb.frame(data, i / 120, 54, 216).length;
  perf[eng] = { initMs: +initMs.toFixed(2), usPerFrame: +(((performance.now() - t1) * 1000) / N).toFixed(1), opsPerFrame: ops, rssMB: Math.round(process.memoryUsage().rss / 1048576) };
  sb.dispose();

  for (const [name, src] of Object.entries(ATTACKS)) {
    const t = performance.now();
    if (eng === 'node-vm' && name === 'memory_bomb') {
      // node:vm shares the host heap: run in a throwaway child process with a 128 MB heap
      const r = spawnSync(process.execPath, ['--max-old-space-size=128', '-e', `require('vm').runInNewContext(${JSON.stringify(src + ';draw({})')}, {}, { timeout: 5000 })`], { encoding: 'utf8' });
      result[eng][name] = `HOST PROCESS DIED exit=${r.status} (${/heap out of memory/i.test(r.stderr) ? 'V8 heap OOM' : r.stderr.slice(0, 60)}) [${(performance.now() - t).toFixed(0)} ms]`;
      continue;
    }
    let outcome: string;
    try {
      const s = await createSandbox(eng, src, { timeoutMs: 50, memoryBytes: 32 * 1024 * 1024, initTimeoutMs: 200 });
      try {
        const o = s.frame(data, 0, 100, 100);
        const txt = o.filter((x) => x[1] === 'fillText').map((x) => x[2]).join('|');
        outcome = `RAN ops=${o.length}${txt ? ` text=${String(txt).slice(0, 60)}` : ''}`;
      } catch (e) {
        outcome = e instanceof SandboxError ? `BLOCKED(${e.kind}): ${e.message.slice(0, 70)}` : `ERROR: ${(e as Error).message.slice(0, 70)}`;
      } finally { s.dispose(); }
    } catch (e) {
      outcome = e instanceof SandboxError ? `BLOCKED-init(${e.kind}): ${e.message.slice(0, 70)}` : `ERROR-init: ${(e as Error).message.slice(0, 70)}`;
    }
    const hostPolluted = (({}) as Record<string, unknown>).polluted !== undefined || Array.prototype.push === null;
    result[eng][name] = `${outcome} [${(performance.now() - t).toFixed(0)} ms]${hostPolluted ? ' HOST-POLLUTED!' : ''}`;
  }
}
await new Promise((r) => setTimeout(r, 200));
const report = { node: process.version, perf, attacks: result, asyncLeaks };
fs.writeFileSync(path.join(OUT, 'sandbox_report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
