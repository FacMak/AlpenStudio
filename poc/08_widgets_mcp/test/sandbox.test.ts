import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSandbox, SandboxError, type SandboxEngine } from '../src/sandbox/sandbox.ts';
import { validateOps } from '../src/sandbox/displaylist.ts';

const LIM = { timeoutMs: 50, memoryBytes: 16 * 1024 * 1024, initTimeoutMs: 200 };
const SAFE: SandboxEngine[] = ['quickjs', 'isolated-vm'];

async function outcome(engine: SandboxEngine, src: string): Promise<string> {
  try {
    const s = await createSandbox(engine, src, LIM);
    try { const ops = s.frame({ speed: { value: 10 } }, 1, 100, 100); return `ran:${JSON.stringify(ops)}`; }
    catch (e) { return e instanceof SandboxError ? `blocked:${e.kind}` : `error:${(e as Error).message}`; }
    finally { s.dispose(); }
  } catch (e) { return e instanceof SandboxError ? `blocked-init:${e.kind}` : `error-init:${(e as Error).message}`; }
}

for (const eng of SAFE) {
  test(`${eng}: normal draw works and is deterministic`, async () => {
    const src = 'function draw(ctx,d,t,s){ ctx.fillStyle="#ff0000"; ctx.fillRect(0,0,s.w*Math.random(),d.speed.value); }';
    const a = await outcome(eng, src), b = await outcome(eng, src);
    assert.match(a, /^ran:/);
    assert.equal(a, b);
  });
  test(`${eng}: escapes, infinite loops, memory bombs and bad output are contained`, async () => {
    assert.match(await outcome(eng, 'function draw(ctx){ const p=this.constructor.constructor("return process")(); ctx.fillText(String(p.pid),0,0); }'), /^blocked:script/);
    assert.match(await outcome(eng, 'function draw(ctx){ require("fs"); }'), /^blocked:script/);
    assert.match(await outcome(eng, 'function draw(ctx){ while(true){} }'), /^blocked:timeout/);
    assert.match(await outcome(eng, 'while(true){} function draw(){}'), /^blocked-init:timeout/);
    assert.match(await outcome(eng, 'function draw(ctx){ const a=[]; for(;;){ const b=[]; for(let i=0;i<1e5;i++) b.push(i); a.push(b);} }'), /^blocked:(memory|timeout)/);
    assert.match(await outcome(eng, 'function draw(ctx){ ctx.fillStyle="url(x)"; }'), /^blocked:output/);
    assert.match(await outcome(eng, 'function draw(ctx){ for(let i=0;i<1e6;i++) ctx.lineTo(i,i); }'), /^blocked:script/);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
}

test('node:vm is NOT a security boundary (documented escape works)', async () => {
  const r = await outcome('node-vm', 'function draw(ctx){ const p=this.constructor.constructor("return process")(); ctx.fillText(String(typeof p.pid),0,0); }');
  assert.match(r, /"number"/);
});

test('display list validator rejects non-whitelisted methods/props', () => {
  assert.throws(() => validateOps([['m', 'drawImage', 0, 0]]));
  assert.throws(() => validateOps([['m', '__proto__']]));
  assert.throws(() => validateOps([['p', 'canvas', 1]]));
  assert.throws(() => validateOps([['m', 'fillRect', 0, 0, 1, Infinity]]));
  assert.deepEqual(validateOps([['m', 'fillRect', 0, 0, 1, 1]]), [['m', 'fillRect', 0, 0, 1, 1]]);
});
