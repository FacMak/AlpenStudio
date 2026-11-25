/**
 * Minimal read-only RIFX (big-endian RIFF) walker for Adobe After Effects .aep files.
 * AE's project format is undocumented; we only walk the generic chunk tree and pull out
 * UTF-8 string chunks (`Utf8`) with their ancestor path (e.g. Fold/Item/Layr/...).
 * Never writes. Unknown chunk payloads are skipped, not interpreted.
 */
import fs from 'node:fs';

export interface RifxChunk {
  id: string;
  /** for LIST chunks: the list type (e.g. 'Item', 'Layr', 'tdgp') */
  listType?: string;
  offset: number;
  size: number;
  children?: RifxChunk[];
  /** decoded payload for Utf8 chunks */
  text?: string;
}

export function parseRifx(buf: Buffer): RifxChunk {
  if (buf.toString('latin1', 0, 4) !== 'RIFX') throw new Error('not a RIFX file');
  const size = buf.readUInt32BE(4);
  const form = buf.toString('latin1', 8, 12);
  const root: RifxChunk = { id: 'RIFX', listType: form, offset: 0, size, children: [] };
  root.children = walk(buf, 12, Math.min(buf.length, 8 + size), 0);
  return root;
}

function walk(buf: Buffer, start: number, end: number, depth: number): RifxChunk[] {
  const out: RifxChunk[] = [];
  let p = start;
  while (p + 8 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    const size = buf.readUInt32BE(p + 4);
    const body = p + 8;
    if (body + size > end || !/^[\x20-\x7e]{4}$/.test(id)) break; // corrupt / unknown framing -> stop this level
    const c: RifxChunk = { id, offset: p, size };
    if (id === 'LIST' && size >= 4 && depth < 64) {
      c.listType = buf.toString('latin1', body, body + 4);
      // 'btdk' lists hold binary blobs in AE (not nested chunks)
      if (c.listType !== 'btdk') c.children = walk(buf, body + 4, body + size, depth + 1);
    } else if (id === 'Utf8') {
      c.text = buf.toString('utf8', body, body + size);
    }
    out.push(c);
    p = body + size + (size & 1); // word aligned
  }
  return out;
}

export function readRifxFile(file: string): RifxChunk {
  return parseRifx(fs.readFileSync(file));
}

/** Flatten all Utf8 strings with their LIST ancestry path. */
export function collectStrings(root: RifxChunk): { path: string; text: string; offset: number }[] {
  const out: { path: string; text: string; offset: number }[] = [];
  const rec = (c: RifxChunk, path: string[]) => {
    for (const ch of c.children ?? []) {
      if (ch.text !== undefined) out.push({ path: path.join('/'), text: ch.text, offset: ch.offset });
      if (ch.children) rec(ch, [...path, ch.listType ?? ch.id]);
    }
  };
  rec(root, []);
  return out;
}
