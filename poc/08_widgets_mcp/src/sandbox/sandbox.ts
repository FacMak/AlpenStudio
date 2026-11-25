/**
 * Programmable widget sandboxes. User script defines `function draw(ctx, data, t, size)`;
 * ctx is a recording proxy (displaylist.ts), output is validated JSON ops.
 *
 *  - quickjs   : QuickJS compiled to WASM (quickjs-emscripten, MIT). Separate JS engine + separate heap.
 *                Memory limit, stack limit, interrupt-deadline. No host APIs at all. RECOMMENDED.
 *  - isolated-vm: separate V8 isolate (native addon, ISC). Memory limit + timeout. Prebuilds only for
 *                Node ABI 137/147 (win32-x64) – Electron needs a local rebuild (node-gyp, MSVC).
 *  - node-vm   : node:vm context. NOT a security boundary (escape via constructor chain) – test only.
 */
import vm from 'node:vm';
import { getQuickJS, shouldInterruptAfterDeadline, type QuickJSWASMModule } from 'quickjs-emscripten';
import { SANDBOX_PRELUDE, SANDBOX_SUFFIX, validateOps, type DrawOp } from './displaylist.ts';

export interface SandboxLimits {
  /** max wall time per draw() call */
  timeoutMs: number;
  /** heap limit */
  memoryBytes: number;
  /** max time for initial script evaluation */
  initTimeoutMs: number;
}
export const DEFAULT_LIMITS: SandboxLimits = { timeoutMs: 20, memoryBytes: 16 * 1024 * 1024, initTimeoutMs: 200 };

export interface WidgetSandbox {
  readonly engine: 'quickjs' | 'isolated-vm' | 'node-vm';
  frame(data: unknown, tS: number, w: number, h: number): DrawOp[];
  dispose(): void;
}

export class SandboxError extends Error {
  readonly kind: 'timeout' | 'memory' | 'script' | 'output';
  constructor(kind: SandboxError['kind'], msg: string) { super(msg); this.kind = kind; }
}

let qjsModule: Promise<QuickJSWASMModule> | null = null;
export function loadQuickJS(): Promise<QuickJSWASMModule> { return (qjsModule ??= getQuickJS()); }

function classify(msg: string): SandboxError['kind'] {
  if (/interrupted|timed? ?out|Script execution timed out/i.test(msg)) return 'timeout';
  if (/out of memory|memory limit|Array buffer allocation failed|Isolate was disposed/i.test(msg)) return 'memory';
  return 'script';
}

export async function createQuickJsSandbox(source: string, limits: SandboxLimits = DEFAULT_LIMITS): Promise<WidgetSandbox> {
  const QuickJS = await loadQuickJS();
  const rt = QuickJS.newRuntime();
  rt.setMemoryLimit(limits.memoryBytes);
  rt.setMaxStackSize(256 * 1024);
  const ctx = rt.newContext();
  const dispose = () => { try { ctx.dispose(); } catch { /* already */ } try { rt.dispose(); } catch { /* already */ } };
  rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.initTimeoutMs));
  const r = ctx.evalCode(SANDBOX_PRELUDE + '\n' + source + '\n' + SANDBOX_SUFFIX, 'widget.js');
  if (r.error) {
    const e = ctx.dump(r.error); r.error.dispose(); dispose();
    const msg = typeof e === 'object' && e ? `${e.name ?? 'Error'}: ${e.message ?? JSON.stringify(e)}` : String(e);
    throw new SandboxError(classify(msg), msg);
  }
  r.value.dispose();
  const fn = ctx.getProp(ctx.global, '__frame');
  return {
    engine: 'quickjs',
    frame(data, tS, w, h) {
      rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs));
      const args = [ctx.newString(JSON.stringify(data)), ctx.newNumber(tS), ctx.newNumber(w), ctx.newNumber(h)];
      const res = ctx.callFunction(fn, ctx.undefined, ...args);
      args.forEach((a) => a.dispose());
      if (res.error) {
        const e = ctx.dump(res.error); res.error.dispose();
        const msg = typeof e === 'object' && e ? `${e.name ?? 'Error'}: ${e.message ?? ''}` : String(e);
        throw new SandboxError(classify(msg), msg);
      }
      const json = ctx.getString(res.value); res.value.dispose();
      try { return validateOps(JSON.parse(json)); } catch (err) { throw new SandboxError('output', (err as Error).message); }
    },
    dispose() { try { fn.dispose(); } catch { /* */ } dispose(); },
  };
}

export async function createIvmSandbox(source: string, limits: SandboxLimits = DEFAULT_LIMITS): Promise<WidgetSandbox> {
  const ivm = (await import('isolated-vm')).default;
  const iso = new ivm.Isolate({ memoryLimit: Math.max(8, Math.round(limits.memoryBytes / 1048576)) });
  const context = iso.createContextSync();
  const wrap = (e: unknown) => { const msg = (e as Error)?.message ?? String(e); return new SandboxError(iso.isDisposed ? 'memory' : classify(msg), msg); };
  try {
    iso.compileScriptSync(SANDBOX_PRELUDE + '\n' + source + '\n' + SANDBOX_SUFFIX).runSync(context, { timeout: limits.initTimeoutMs });
  } catch (e) { const err = wrap(e); if (!iso.isDisposed) iso.dispose(); throw err; }
  const fn = context.global.getSync('__frame', { reference: true });
  return {
    engine: 'isolated-vm',
    frame(data, tS, w, h) {
      let json: string;
      try { json = fn.applySync(undefined, [JSON.stringify(data), tS, w, h], { timeout: limits.timeoutMs }) as string; }
      catch (e) { throw wrap(e); }
      try { return validateOps(JSON.parse(json)); } catch (err) { throw new SandboxError('output', (err as Error).message); }
    },
    dispose() { if (!iso.isDisposed) iso.dispose(); },
  };
}

/** node:vm – for comparison ONLY. Documented escape: this.constructor.constructor('return process')(). */
export function createNodeVmSandbox(source: string, limits: SandboxLimits = DEFAULT_LIMITS): WidgetSandbox {
  const context = vm.createContext({});
  try { vm.runInContext(SANDBOX_PRELUDE + '\n' + source + '\n' + SANDBOX_SUFFIX, context, { timeout: limits.initTimeoutMs }); }
  catch (e) { const m = (e as Error).message; throw new SandboxError(classify(m), m); }
  return {
    engine: 'node-vm',
    frame(data, tS, w, h) {
      context.__args = [JSON.stringify(data), tS, w, h];
      let json: string;
      try { json = vm.runInContext('__frame(...__args)', context, { timeout: limits.timeoutMs }) as string; }
      catch (e) { const m = (e as Error).message; throw new SandboxError(classify(m), m); }
      try { return validateOps(JSON.parse(json)); } catch (err) { throw new SandboxError('output', (err as Error).message); }
    },
    dispose() { /* GC */ },
  };
}

export type SandboxEngine = 'quickjs' | 'isolated-vm' | 'node-vm';
export async function createSandbox(engine: SandboxEngine, source: string, limits: SandboxLimits = DEFAULT_LIMITS): Promise<WidgetSandbox> {
  if (engine === 'quickjs') return createQuickJsSandbox(source, limits);
  if (engine === 'isolated-vm') return createIvmSandbox(source, limits);
  return createNodeVmSandbox(source, limits);
}
