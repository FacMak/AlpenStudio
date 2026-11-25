// Multi-threaded CPU remap (worker_threads + SharedArrayBuffer), rows split across workers.
import { Worker } from 'node:worker_threads';
import type { RectilinearView } from './sphere.ts';

export class RemapPool {
  private workers: Worker[] = [];
  readonly src: Uint8Array; readonly dst: Uint8Array;
  readonly oh: number;
  constructor(sw: number, sh: number, ch: number, ow: number, oh: number, n = 8) {
    this.oh = oh;
    this.src = new Uint8Array(new SharedArrayBuffer(sw * sh * ch));
    this.dst = new Uint8Array(new SharedArrayBuffer(ow * oh * ch));
    for (let i = 0; i < n; i++) {
      this.workers.push(new Worker(new URL('./remapWorker.ts', import.meta.url), { workerData: { src: this.src.buffer, dst: this.dst.buffer, sw, sh, ch, ow, oh } }));
    }
  }
  async run(view: RectilinearView): Promise<Uint8Array> {
    const n = this.workers.length, rows = Math.ceil(this.oh / n);
    await Promise.all(this.workers.map((w, i) => new Promise<void>((res) => {
      w.once('message', () => res());
      w.postMessage({ hfov: view.hfov, R: Array.from(view.R), y0: i * rows, y1: Math.min(this.oh, (i + 1) * rows) });
    })));
    return this.dst;
  }
  async close() { await Promise.all(this.workers.map((w) => w.terminate())); }
}
