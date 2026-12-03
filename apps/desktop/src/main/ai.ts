/**
 * Local AI (offline only, CLAUDE.md rule 7) via a locally running Ollama server (127.0.0.1:11434).
 * - text/image → widget JSON using Ollama structured outputs (JSON schema), validated by the engine
 * - render pause: unload all loaded models (keep_alive:0) and verify via /api/ps before a final render;
 *   models reload lazily on the next AI request.
 */
import fs from 'node:fs';
import { WIDGET_JSON_SCHEMA, validateWidgetDefinition, type WidgetDefinition } from '@alpenstudio/engine/widgets/model.ts';

// Only loopback is accepted (rule 7). OLLAMA_HOST is deliberately ignored: it configures the Ollama
// *server* bind address (on this machine 0.0.0.0:11434) and is not a client URL.
const RAW = process.env.ALPENSTUDIO_OLLAMA_URL?.replace(/\/$/, '') || 'http://127.0.0.1:11434';
const HOST = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(RAW) ? RAW : 'http://127.0.0.1:11434';

let paused = 0;
let current: AbortController | null = null;

async function j<T>(p: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(HOST + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal });
  if (!r.ok) throw new Error(`Ollama ${p}: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

export interface AiStatus {
  available: boolean;
  models: { name: string; sizeGb: number; vision: boolean }[];
  loaded: string[];
  paused: boolean;
  defaultModel: string | null;
  error?: string;
}

const VISION_HINT = /(llava|vision|vl|gemma3|gemma4|minicpm-v|moondream|qwen2\.5vl|qwen3-vl|llama3\.2-vision)/i;

export const aiService = {
  async status(): Promise<AiStatus> {
    try {
      const tags = await j<{ models: { name: string; size: number }[] }>('/api/tags');
      const ps = await j<{ models: { name: string }[] }>('/api/ps');
      const models = tags.models.map((m) => ({ name: m.name, sizeGb: Math.round((m.size / 1e9) * 10) / 10, vision: VISION_HINT.test(m.name) }));
      const pref = process.env.ALPENSTUDIO_AI_MODEL;
      const def = models.find((m) => m.name === pref) ?? [...models].filter((m) => m.sizeGb <= 10).sort((a, b) => b.sizeGb - a.sizeGb)[0] ?? models[0];
      return { available: true, models, loaded: ps.models.map((m) => m.name), paused: paused > 0, defaultModel: def?.name ?? null };
    } catch (e) {
      return { available: false, models: [], loaded: [], paused: paused > 0, defaultModel: null, error: (e as Error).message };
    }
  },

  async generateWidget(prompt: string, imagePath?: string, model?: string): Promise<{ definition: WidgetDefinition; model: string; ms: number; raw: string }> {
    if (paused > 0) throw new Error('KI pausiert während eines Renderjobs');
    const st = await this.status();
    if (!st.available) throw new Error(`Lokale KI (Ollama) nicht erreichbar: ${st.error ?? ''}`);
    const m = model ?? (imagePath ? st.models.find((x) => x.vision)?.name : undefined) ?? st.defaultModel;
    if (!m) throw new Error('Kein lokales Modell installiert (z. B. `ollama pull gemma3:4b`)');
    current = new AbortController();
    const t0 = Date.now();
    const sys = 'Du erzeugst Telemetrie-Overlay-Widgets für Ski-Actioncam-Videos als JSON nach dem vorgegebenen Schema. '
      + 'Layout-Koordinaten sind normiert (0..1) relativ zur Bildfläche. Farben als #RRGGBB oder #RRGGBBAA. '
      + 'Datenquellen (binding.stream): speed, altitude, heart_rate, distance, gforce, vertical_speed, position, time. Antworte nur mit JSON.';
    const body: Record<string, unknown> = {
      model: m, stream: false, format: WIDGET_JSON_SCHEMA, options: { temperature: 0.2 },
      messages: [{ role: 'system', content: sys }, { role: 'user', content: prompt, ...(imagePath ? { images: [fs.readFileSync(imagePath).toString('base64')] } : {}) }],
    };
    try {
      const r = await j<{ message: { content: string } }>('/api/chat', body, current.signal);
      const parsed = JSON.parse(r.message.content) as unknown;
      const v = validateWidgetDefinition(parsed);
      if (!v.ok) throw new Error(`KI-Ausgabe ungültig: ${v.errors.join('; ')}`);
      return { definition: v.value, model: m, ms: Date.now() - t0, raw: r.message.content };
    } finally {
      current = null;
    }
  },

  async pauseForRender(): Promise<void> {
    paused++;
    current?.abort();
    try {
      const ps = await j<{ models: { name: string }[] }>('/api/ps');
      await Promise.all(ps.models.map((x) => j('/api/generate', { model: x.name, keep_alive: 0 })));
      for (let i = 0; i < 20; i++) {
        const again = await j<{ models: unknown[] }>('/api/ps');
        if (!again.models.length) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch { /* Ollama not running → nothing to free */ }
  },

  resumeAfterRender(): void {
    paused = Math.max(0, paused - 1);
  },
};
