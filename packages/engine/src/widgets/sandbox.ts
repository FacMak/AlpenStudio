/**
 * Programmable widgets (PoC 8): user JS `function draw(ctx, data, t, size)` runs in QuickJS compiled to
 * WASM (separate engine + heap, memory/stack limits, interrupt deadline, no host APIs). The ctx is a
 * recording proxy; the resulting JSON display list is validated against a whitelist and replayed on the
 * real canvas. node:vm is NOT used (no security boundary).
 */
import { getQuickJS, shouldInterruptAfterDeadline, type QuickJSWASMModule } from 'quickjs-emscripten';
import { SANDBOX_PRELUDE, SANDBOX_SUFFIX, validateOps, replayOps, type DrawOp } from './displaylist.ts';
import type { WidgetDefinition } from './model.ts';

export interface SandboxLimits { timeoutMs: number; memoryBytes: number; initTimeoutMs: number }
export const DEFAULT_LIMITS: SandboxLimits = { timeoutMs: 50, memoryBytes: 16 * 1024 * 1024, initTimeoutMs: 300 };

export class SandboxError extends Error {
  readonly kind: 'timeout' | 'memory' | 'script' | 'output';
  constructor(kind: SandboxError['kind'], msg: string) { super(msg); this.kind = kind; }
}

export interface WidgetSandbox {
  frame(data: unknown, tS: number, w: number, h: number): DrawOp[];
  dispose(): void;
}

let qjs: Promise<QuickJSWASMModule> | null = null;
const loadQuickJS = () => (qjs ??= getQuickJS());

const classify = (m: string): SandboxError['kind'] => (/interrupted|timed? ?out/i.test(m) ? 'timeout' : /out of memory|memory/i.test(m) ? 'memory' : 'script');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const errText = (e: any) => (typeof e === 'object' && e ? `${e.name ?? 'Error'}: ${e.message ?? JSON.stringify(e)}` : String(e));

export async function createSandbox(source: string, limits: SandboxLimits = DEFAULT_LIMITS): Promise<WidgetSandbox> {
  if (source.length > 64_000) throw new SandboxError('script', 'Skript zu lang (max. 64 KB)');
  const Q = await loadQuickJS();
  const rt = Q.newRuntime();
  rt.setMemoryLimit(limits.memoryBytes);
  rt.setMaxStackSize(256 * 1024);
  const ctx = rt.newContext();
  const disposeAll = () => { try { ctx.dispose(); } catch { /* */ } try { rt.dispose(); } catch { /* */ } };
  rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.initTimeoutMs));
  const r = ctx.evalCode(`${SANDBOX_PRELUDE}\n${source}\n${SANDBOX_SUFFIX}`, 'widget.js');
  if (r.error) { const m = errText(ctx.dump(r.error)); r.error.dispose(); disposeAll(); throw new SandboxError(classify(m), m); }
  r.value.dispose();
  const fn = ctx.getProp(ctx.global, '__frame');
  return {
    frame(data, tS, w, h) {
      rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeoutMs));
      const args = [ctx.newString(JSON.stringify(data)), ctx.newNumber(tS), ctx.newNumber(w), ctx.newNumber(h)];
      const res = ctx.callFunction(fn, ctx.undefined, ...args);
      args.forEach((a) => a.dispose());
      if (res.error) { const m = errText(ctx.dump(res.error)); res.error.dispose(); throw new SandboxError(classify(m), m); }
      const json = ctx.getString(res.value);
      res.value.dispose();
      try { return validateOps(JSON.parse(json)); } catch (e) { throw new SandboxError('output', (e as Error).message); }
    },
    dispose() { try { fn.dispose(); } catch { /* */ } disposeAll(); },
  };
}

/** Sandboxes for all script widgets of a set, keyed by source code (synchronous per-frame use). */
export class ScriptHost {
  private boxes = new Map<string, WidgetSandbox | SandboxError>();
  static async prepare(defs: WidgetDefinition[], limits?: SandboxLimits): Promise<ScriptHost> {
    const h = new ScriptHost();
    for (const d of defs) {
      const code = d.type === 'script' ? d.script?.code : undefined;
      if (!code || h.boxes.has(code)) continue;
      try { h.boxes.set(code, await createSandbox(code, limits)); } catch (e) { h.boxes.set(code, e instanceof SandboxError ? e : new SandboxError('script', String(e))); }
    }
    return h;
  }
  get(code: string): WidgetSandbox | SandboxError | undefined { return this.boxes.get(code); }
  dispose(): void { for (const b of this.boxes.values()) if (!(b instanceof Error)) b.dispose(); this.boxes.clear(); }
}

export { replayOps, type DrawOp };

export const SCRIPT_EXAMPLE = `// Programmierbares Widget: draw(ctx, data, t, size)
// data: { speed, altitude, heart_rate, gforce, vertical_speed, distance } in Basiseinheiten (m/s, m, bpm, g, m/s, m),
//       je { v, q } (q: 0 gemessen, 1 interpoliert, 2 geschätzt, 3 Ersatzquelle) oder null; data.time = UTC ms
// t: Sekunden seit Clipstart · size: { w, h } der Widget-Fläche. Nur Zeichenbefehle, kein Netzwerk/Dateizugriff.
function draw(ctx, data, t, size) {
  const kmh = data.speed ? data.speed.v * 3.6 : null;
  const f = kmh === null ? 0 : Math.min(1, kmh / 100);
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.fillStyle = f > 0.7 ? '#FF5D73' : '#33C3F0';
  ctx.fillRect(0, size.h * 0.7, size.w * f, size.h * 0.3);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold ' + Math.round(size.h * 0.5) + 'px Segoe UI';
  ctx.textBaseline = 'middle';
  ctx.fillText(kmh === null ? '—' : kmh.toFixed(0) + ' km/h', size.w * 0.05, size.h * 0.35);
}
`;
