/**
 * Stable IDs: UUIDv7 (RFC 9562). Time-ordered (good B-tree locality in SQLite),
 * globally unique, generated offline on any machine – no central counter needed.
 */
import { randomBytes } from 'node:crypto';

let lastMs = -1;
let lastRand: Buffer | null = null;

/** Generate a RFC 9562 UUIDv7 string. Monotonic within one process (same-ms increments rand_a/rand_b). */
export function uuidv7(nowMs: number = Date.now()): string {
  const bytes = Buffer.alloc(16);
  let rand: Buffer;
  if (nowMs <= lastMs && lastRand) {
    // Same (or backwards) millisecond: increment the previous random part to keep ordering monotonic.
    nowMs = lastMs;
    rand = Buffer.from(lastRand);
    for (let i = rand.length - 1; i >= 0; i--) {
      rand[i] = (rand[i]! + 1) & 0xff;
      if (rand[i] !== 0) break;
    }
  } else {
    rand = randomBytes(10);
  }
  lastMs = nowMs;
  lastRand = rand;

  // 48-bit big-endian unix ms timestamp
  bytes.writeUIntBE(nowMs, 0, 6);
  rand.copy(bytes, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variant 10xx
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isUuid(s: unknown): s is string {
  return typeof s === 'string' && UUID_RE.test(s);
}

/** Extract the embedded creation timestamp (ms) of a UUIDv7. */
export function uuidv7Time(id: string): number {
  return parseInt(id.replace(/-/g, '').slice(0, 12), 16);
}
