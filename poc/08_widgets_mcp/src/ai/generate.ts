/**
 * Local, offline text/image -> widget generation via Ollama (127.0.0.1 only; spec rule 7).
 *
 * "AI proposes, schema disposes": the model fills a SMALL draft schema (Ollama structured output `format`),
 * which is mapped deterministically onto the full widget model and validated with zod. The model never
 * writes layout math, scripts or file paths.
 */
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import { ANCHORS, STREAM_KEYS, UNITS, Color, validateWidget, type WidgetDef, type WidgetInput } from '../widget/schema.ts';

// NOTE: OLLAMA_HOST on this machine is the *server bind* (0.0.0.0:11434 = reachable from LAN!), not a client URL.
export const OLLAMA = process.env.TELEMYRA_OLLAMA_URL ?? 'http://127.0.0.1:11434';

const AI_TYPES = ['speed_gauge', 'digital', 'altitude_graph', 'minimap', 'gforce', 'heart_rate', 'text', 'progress'] as const;

export const WidgetDraft = z.strictObject({
  name: z.string().min(1).max(60),
  type: z.enum(AI_TYPES),
  stream: z.enum(STREAM_KEYS),
  unit: z.enum(UNITS),
  decimals: z.int().min(0).max(2),
  label: z.string().max(24),
  position: z.enum(ANCHORS),
  size: z.enum(['small', 'medium', 'large']),
  color: Color,
  accent: Color,
  background: Color,
  /** only used by gauges; clamped in draftToWidget (small models ignore bounds for irrelevant fields) */
  gaugeMax: z.number(),
  animation: z.enum(['none', 'fade-in', 'pop-in', 'slide-in']),
});
export type WidgetDraft = z.infer<typeof WidgetDraft>;

export function draftJsonSchema(): Record<string, unknown> {
  const s = z.toJSONSchema(WidgetDraft) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

const POS: Record<(typeof ANCHORS)[number], [number, number]> = {
  'top-left': [0, 0], top: [0.5, 0], 'top-right': [1, 0], left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
  'bottom-left': [0, 1], bottom: [0.5, 1], 'bottom-right': [1, 1],
};
const SIZE = { small: 0.14, medium: 0.24, large: 0.34 };
const ASPECT: Partial<Record<WidgetDraft['type'], number>> = { digital: 2.4, heart_rate: 2.4, altitude_graph: 2.6, text: 8, progress: 20 };

export function draftToWidget(d: WidgetDraft): WidgetInput {
  const [x, y] = POS[d.position];
  const aspect = ASPECT[d.type] ?? 1;
  const size = d.type === 'text' ? 0.06 : d.type === 'progress' ? 0.025 : aspect > 1 ? SIZE[d.size] * 0.5 : SIZE[d.size];
  const anims: WidgetInput['animations'] = d.animation === 'fade-in' ? [{ property: 'opacity', keyframes: [{ t: 0, v: 0 }, { t: 0.6, v: 1, ease: 'ease-out' }] }]
    : d.animation === 'pop-in' ? [{ property: 'scale', keyframes: [{ t: 0, v: 0.5 }, { t: 0.5, v: 1, ease: 'back-out' }] }]
    : d.animation === 'slide-in' ? [{ property: 'offsetX', keyframes: [{ t: 0, v: x < 0.5 ? -0.3 : 0.3 }, { t: 0.6, v: 0, ease: 'ease-out' }] }] : [];
  const binding = { stream: d.stream, unit: d.unit, decimals: d.decimals, smoothingS: d.stream.startsWith('speed') ? 0.5 : 0 };
  const base = { schemaVersion: 1 as const, name: d.name, style: { color: d.color, accent: d.accent, background: d.background }, layout: { anchor: d.position, x, y, size, aspect }, animations: anims };
  switch (d.type) {
    case 'speed_gauge': return { ...base, type: 'speed_gauge', binding, props: { max: Math.min(400, Math.max(10, d.gaugeMax || 100)), label: d.label } };
    case 'digital': return { ...base, type: 'digital', binding, props: { label: d.label } };
    case 'heart_rate': return { ...base, type: 'heart_rate', binding: { ...binding, stream: 'heart_rate', unit: 'bpm' }, props: { label: d.label } };
    case 'altitude_graph': return { ...base, type: 'altitude_graph', binding, props: { label: d.label } };
    case 'minimap': return { ...base, type: 'minimap' };
    case 'gforce': return { ...base, type: 'gforce', binding: { ...binding, stream: 'gforce', unit: 'g' } };
    case 'text': return { ...base, type: 'text', props: { text: d.label || d.name } };
    case 'progress': return { ...base, type: 'progress', props: { mode: 'time', durationS: 60 } };
  }
}

const SYSTEM = `You design overlay widgets for ski action-cam videos (Telemyra). Answer ONLY with JSON matching the schema.
Streams: speed (m/s source), speed3d, altitude (m), heart_rate (bpm), position (GPS track, use with minimap), accl/gforce, distance.
Prefer km/h for speed, m for altitude, bpm for heart rate. Colors as #RRGGBB or #RRGGBBAA (background usually semi-transparent).
gaugeMax: sensible maximum for gauges in the chosen unit (e.g. 100 km/h for skiing). position = screen anchor.`;

export interface GenerateResult {
  ok: boolean;
  widget?: WidgetDef;
  draft?: unknown;
  errors?: string[];
  raw?: string;
  metrics: { totalMs: number; loadMs: number; promptTokens: number; evalTokens: number; tokPerS: number; vramUsedMiB?: number; model: string };
}

export function gpuMemUsedMiB(): number | undefined {
  try {
    return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true }).trim().split('\n')[0]);
  } catch { return undefined; }
}

export interface GenerateOptions {
  prompt: string;
  imagePng?: Buffer;
  model?: string;
  keepAlive?: string | number;
  signal?: AbortSignal;
  /** called before the request; throw to refuse (e.g. render active) */
  guard?: () => Promise<void> | void;
}

/**
 * NOTE (measured): Ollama's JSON-schema grammar enforces structure/enums/patterns but NOT numeric
 * min/max -> zod validation is mandatory; on failure we do ONE repair round with the validator errors.
 */
export async function generateWidget(o: GenerateOptions & { maxRepairs?: number }): Promise<GenerateResult & { attempts: number }> {
  const model = o.model ?? process.env.TELEMYRA_AI_MODEL ?? 'gemma4:12b';
  await o.guard?.();
  const t0 = performance.now();
  const msg: Record<string, unknown> = { role: 'user', content: o.prompt };
  if (o.imagePng) msg.images = [o.imagePng.toString('base64')];
  const messages: Record<string, unknown>[] = [{ role: 'system', content: SYSTEM }, msg];
  const metrics = { totalMs: 0, loadMs: 0, promptTokens: 0, evalTokens: 0, tokPerS: 0, vramUsedMiB: undefined as number | undefined, model };
  let last: GenerateResult | null = null;
  const maxAttempts = 1 + (o.maxRepairs ?? 1);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await o.guard?.();
    const res = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST', signal: o.signal,
      body: JSON.stringify({
        model, stream: false, think: false, keep_alive: o.keepAlive ?? '10m', format: draftJsonSchema(),
        messages, options: { temperature: 0.2, num_predict: 400, num_ctx: 4096 },
      }),
    });
    if (!res.ok) throw new Error(`ollama ${res.status}: ${await res.text()}`);
    const j = (await res.json()) as { message: { content: string }; load_duration?: number; prompt_eval_count?: number; eval_count?: number; eval_duration?: number };
    metrics.loadMs += Math.round((j.load_duration ?? 0) / 1e6);
    metrics.promptTokens += j.prompt_eval_count ?? 0;
    metrics.evalTokens += j.eval_count ?? 0;
    metrics.tokPerS = j.eval_count && j.eval_duration ? +(j.eval_count / (j.eval_duration / 1e9)).toFixed(1) : metrics.tokPerS;
    metrics.totalMs = Math.round(performance.now() - t0);
    metrics.vramUsedMiB = gpuMemUsedMiB();
    const raw = j.message.content;
    let parsed: unknown;
    let errors: string[] = [];
    try { parsed = JSON.parse(raw); } catch { errors = ['model output is not JSON']; }
    if (!errors.length) {
      const d = WidgetDraft.safeParse(parsed);
      if (d.success) {
        const v = validateWidget(draftToWidget(d.data));
        if (v.ok) return { ok: true, widget: v.value, draft: d.data, raw, metrics, attempts: attempt };
        errors = v.errors;
      } else errors = d.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    }
    last = { ok: false, draft: parsed, errors, raw, metrics };
    messages.push({ role: 'assistant', content: raw }, { role: 'user', content: `Validation failed: ${errors.join('; ')}. Return corrected JSON only.` });
  }
  return { ...last!, attempts: maxAttempts };
}

/** Unload a model and wait until Ollama reports it gone (frees VRAM). */
export async function unloadModel(model: string): Promise<{ releaseMs: number; verified: boolean }> {
  const t0 = performance.now();
  await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) }).then((r) => r.text());
  for (let i = 0; i < 200; i++) {
    const ps = (await (await fetch(`${OLLAMA}/api/ps`)).json()) as { models: { name: string }[] };
    if (!ps.models.some((m) => m.name === model || m.name.startsWith(model.split(':')[0]! + ':'))) return { releaseMs: Math.round(performance.now() - t0), verified: true };
    await new Promise((r) => setTimeout(r, 100));
  }
  return { releaseMs: Math.round(performance.now() - t0), verified: false };
}

export async function loadedModels(): Promise<{ name: string; size_vram: number }[]> {
  return ((await (await fetch(`${OLLAMA}/api/ps`)).json()) as { models: { name: string; size_vram: number }[] }).models;
}
