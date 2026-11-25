import { parentPort, workerData } from 'node:worker_threads';
import { remapRows, type Image8 } from './remap.ts';

const { src, dst, sw, sh, ch, ow, oh } = workerData as { src: SharedArrayBuffer; dst: SharedArrayBuffer; sw: number; sh: number; ch: number; ow: number; oh: number };
const S: Image8 = { width: sw, height: sh, channels: ch, data: new Uint8Array(src) };
const D: Image8 = { width: ow, height: oh, channels: ch, data: new Uint8Array(dst) };
parentPort!.on('message', (m: { hfov: number; R: number[]; y0: number; y1: number }) => {
  remapRows(S, { width: ow, height: oh, hfov: m.hfov, R: new Float64Array(m.R) }, D, m.y0, m.y1);
  parentPort!.postMessage(0);
});
