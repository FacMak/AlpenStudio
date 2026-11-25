/**
 * AI widget service that obeys the PoC-2 render-signal protocol (broker HTTP + SSE, 127.0.0.1):
 *   register -> SSE 'render-start' -> abort in-flight generation, unload model (keep_alive:0),
 *   verify via /api/ps, ack 'released' -> broker lets the render start.
 *   'render-end' -> ack 'resumed'; model is reloaded lazily on the next request (no idle VRAM).
 * While a render is active, generate() refuses immediately (no queueing on the GPU).
 */
import { generateWidget, unloadModel, gpuMemUsedMiB, type GenerateOptions, type GenerateResult } from './generate.ts';

export interface PauseEvent { at: number; event: string; detail?: unknown }

export class AiWidgetService {
  readonly id = `ai-widgets-${process.pid}`;
  readonly log: PauseEvent[] = [];
  renderActive = false;
  epoch = 0;
  private inflight: AbortController | null = null;
  private sse: AbortController | null = null;
  private chain: Promise<void> = Promise.resolve();
  private model: string;
  private broker: string;

  constructor(opts: { broker?: string; model?: string } = {}) {
    this.broker = opts.broker ?? 'http://127.0.0.1:47820';
    this.model = opts.model ?? 'gemma4:12b';
  }

  private note(event: string, detail?: unknown) { this.log.push({ at: Date.now(), event, detail }); }
  private post(p: string, b: unknown) {
    return fetch(this.broker + p, { method: 'POST', body: JSON.stringify(b), headers: { 'content-type': 'application/json' } }).then((r) => r.json());
  }

  async start(): Promise<void> {
    const reg = (await this.post('/worker/register', { id: this.id })) as { epoch: number; renderActive: boolean };
    this.epoch = reg.epoch; this.renderActive = reg.renderActive;
    this.sse = new AbortController();
    const res = await fetch(`${this.broker}/events`, { signal: this.sse.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /event: (.*)/.exec(block)?.[1];
            const data = JSON.parse(/data: (.*)/.exec(block)?.[1] ?? '{}') as { epoch: number };
            if (ev === 'render-start') this.chain = this.chain.then(() => this.onRenderStart(data.epoch));
            if (ev === 'render-end') this.chain = this.chain.then(() => this.onRenderEnd(data.epoch));
          }
        }
      } catch { /* aborted */ }
    })();
  }

  private async onRenderStart(epoch: number) {
    this.renderActive = true; this.epoch = epoch;
    const vramBefore = gpuMemUsedMiB();
    this.inflight?.abort();
    const rel = await unloadModel(this.model);
    const vramAfter = gpuMemUsedMiB();
    const detail = { ...rel, vramBefore, vramAfter, freedMiB: vramBefore !== undefined && vramAfter !== undefined ? vramBefore - vramAfter : undefined };
    this.note('released', detail);
    await this.post('/worker/ack', { id: this.id, epoch, state: 'released', detail });
  }

  private async onRenderEnd(epoch: number) {
    this.renderActive = false; this.epoch = epoch;
    this.note('resumed');
    await this.post('/worker/ack', { id: this.id, epoch, state: 'resumed' });
  }

  async generate(o: Omit<GenerateOptions, 'signal' | 'guard' | 'model'>): Promise<GenerateResult & { attempts: number }> {
    this.inflight = new AbortController();
    try {
      await this.post('/worker/ack', { id: this.id, epoch: this.epoch, state: 'busy' });
      return await generateWidget({
        ...o, model: this.model, signal: this.inflight.signal,
        guard: () => { if (this.renderActive) throw new Error('AI paused: final render active'); },
      });
    } finally {
      this.inflight = null;
      if (!this.renderActive) await this.post('/worker/ack', { id: this.id, epoch: this.epoch, state: 'loaded' }).catch(() => {});
    }
  }

  async stop(): Promise<void> {
    this.sse?.abort();
    await this.chain;
  }
}
