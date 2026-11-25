/** Bridges sandboxes into the renderer (ScriptRunner). Failing scripts render an error box, never crash the render. */
import type { WidgetDef } from '../widget/schema.ts';
import type { ScriptRunner } from '../widget/render.ts';
import type { DrawOp } from './displaylist.ts';
import { createSandbox, DEFAULT_LIMITS, SandboxError, type SandboxLimits, type WidgetSandbox } from './sandbox.ts';

export interface PreparedScripts extends ScriptRunner { errors: Map<string, string>; dispose(): void }

const errorOps = (w: number, h: number, msg: string): DrawOp[] => [
  ['p', 'strokeStyle', '#ff3b3b'], ['p', 'lineWidth', 3], ['m', 'strokeRect', 0, 0, w, h],
  ['p', 'fillStyle', '#ff3b3b'], ['p', 'font', `bold ${Math.max(8, Math.round(h * 0.12))}px sans-serif`], ['m', 'fillText', `script: ${msg}`.slice(0, 60), 4, h / 2],
];

export async function prepareScripts(widgets: WidgetDef[], limits: SandboxLimits = DEFAULT_LIMITS): Promise<PreparedScripts> {
  const boxes = new Map<string, WidgetSandbox>();
  const errors = new Map<string, string>();
  for (const w of widgets) {
    if (w.type !== 'script') continue;
    const key = w.id ?? w.name;
    try { boxes.set(key, await createSandbox(w.props.engine, w.props.source, limits)); }
    catch (e) { errors.set(key, e instanceof SandboxError ? `${e.kind}: ${e.message}` : String(e)); }
  }
  return {
    errors,
    run(w, data, tS, bw, bh) {
      const key = w.id ?? w.name;
      const sb = boxes.get(key);
      if (!sb) return errorOps(bw, bh, errors.get(key) ?? 'not prepared');
      try { return sb.frame(data, tS, bw, bh); }
      catch (e) {
        const msg = e instanceof SandboxError ? e.kind : 'error';
        errors.set(key, String((e as Error).message));
        return errorOps(bw, bh, msg);
      }
    },
    dispose() { for (const b of boxes.values()) b.dispose(); },
  };
}
