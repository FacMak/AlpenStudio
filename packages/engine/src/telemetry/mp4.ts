/**
 * Minimal read-only ISO-BMFF (MP4) box parser.
 * Reads only the box headers and the moov sample tables – the media data is
 * never loaded in full (GoPro files are multi-GB). Never writes.
 */
import { openSync, readSync, closeSync, fstatSync } from 'node:fs';

export interface Box {
  type: string;
  start: number; // offset of header
  size: number; // full size incl header
  headerSize: number;
}

export interface Mp4Sample {
  index: number;
  offset: number;
  size: number;
  /** decode time in track timescale units */
  dts: number;
  duration: number;
}

export interface Mp4Track {
  trackId: number;
  handler: string;
  format: string; // stsd sample entry type e.g. hvc1, mp4a, gpmd, tmcd
  timescale: number;
  durationUnits: number;
  creationTime?: Date;
  samples: Mp4Sample[];
}

export interface Mp4Info {
  fileSize: number;
  movieTimescale: number;
  movieDuration: number;
  creationTime?: Date; // NOTE: GoPro writes local wall-clock time here (no TZ)
  tracks: Mp4Track[];
  /** raw udta children (type -> bytes) – GoPro stores FIRM/CAME/GPMF/... here */
  udta: { type: string; data: Buffer }[];
}

const MAC_EPOCH_OFFSET_S = 2082844800; // 1904-01-01 -> 1970-01-01

export class FileReader {
  readonly fd: number;
  readonly size: number;
  constructor(path: string) {
    this.fd = openSync(path, 'r');
    this.size = fstatSync(this.fd).size;
  }
  read(offset: number, length: number): Buffer {
    const buf = Buffer.allocUnsafe(length);
    let got = 0;
    while (got < length) {
      const n = readSync(this.fd, buf, got, length - got, offset + got);
      if (n <= 0) throw new Error(`short read at ${offset + got}`);
      got += n;
    }
    return buf;
  }
  close(): void {
    closeSync(this.fd);
  }
}

function readBoxHeader(r: FileReader, pos: number, end: number): Box | null {
  if (pos + 8 > end) return null;
  const h = r.read(pos, 16 <= end - pos ? 16 : 8);
  let size = h.readUInt32BE(0);
  const type = h.toString('latin1', 4, 8);
  let headerSize = 8;
  if (size === 1) {
    size = Number(h.readBigUInt64BE(8));
    headerSize = 16;
  } else if (size === 0) {
    size = end - pos;
  }
  if (size < headerSize) return null;
  return { type, start: pos, size, headerSize };
}

function children(r: FileReader, parentStart: number, parentEnd: number): Box[] {
  const out: Box[] = [];
  let p = parentStart;
  while (p < parentEnd) {
    const b = readBoxHeader(r, p, parentEnd);
    if (!b) break;
    out.push(b);
    p += b.size;
  }
  return out;
}

function boxBody(r: FileReader, b: Box): Buffer {
  return r.read(b.start + b.headerSize, b.size - b.headerSize);
}

function findChild(r: FileReader, b: Box, type: string): Box | undefined {
  return children(r, b.start + b.headerSize, b.start + b.size).find((c) => c.type === type);
}

function macDate(sec: number): Date | undefined {
  if (!sec) return undefined;
  return new Date((sec - MAC_EPOCH_OFFSET_S) * 1000);
}

export function parseMp4(path: string): Mp4Info {
  const r = new FileReader(path);
  try {
    const top = children(r, 0, r.size);
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) throw new Error('no moov box');
    const info: Mp4Info = { fileSize: r.size, movieTimescale: 0, movieDuration: 0, tracks: [], udta: [] };
    for (const b of children(r, moov.start + moov.headerSize, moov.start + moov.size)) {
      if (b.type === 'mvhd') {
        const d = boxBody(r, b);
        const v = d[0];
        if (v === 1) {
          info.creationTime = macDate(Number(d.readBigUInt64BE(4)));
          info.movieTimescale = d.readUInt32BE(20);
          info.movieDuration = Number(d.readBigUInt64BE(24));
        } else {
          info.creationTime = macDate(d.readUInt32BE(4));
          info.movieTimescale = d.readUInt32BE(12);
          info.movieDuration = d.readUInt32BE(16);
        }
      } else if (b.type === 'udta') {
        for (const c of children(r, b.start + b.headerSize, b.start + b.size)) {
          info.udta.push({ type: c.type, data: boxBody(r, c) });
        }
      } else if (b.type === 'trak') {
        const t = parseTrak(r, b);
        if (t) info.tracks.push(t);
      }
    }
    return info;
  } finally {
    r.close();
  }
}

function parseTrak(r: FileReader, trak: Box): Mp4Track | null {
  const tkhd = findChild(r, trak, 'tkhd');
  const mdia = findChild(r, trak, 'mdia');
  if (!tkhd || !mdia) return null;
  const tk = boxBody(r, tkhd);
  const trackId = tk[0] === 1 ? tk.readUInt32BE(20) : tk.readUInt32BE(12);
  const mdhd = boxBody(r, findChild(r, mdia, 'mdhd')!);
  let timescale: number, durationUnits: number, creationTime: Date | undefined;
  if (mdhd[0] === 1) {
    creationTime = macDate(Number(mdhd.readBigUInt64BE(4)));
    timescale = mdhd.readUInt32BE(20);
    durationUnits = Number(mdhd.readBigUInt64BE(24));
  } else {
    creationTime = macDate(mdhd.readUInt32BE(4));
    timescale = mdhd.readUInt32BE(12);
    durationUnits = mdhd.readUInt32BE(16);
  }
  const hdlr = boxBody(r, findChild(r, mdia, 'hdlr')!);
  const handler = hdlr.toString('latin1', 8, 12);
  const minf = findChild(r, mdia, 'minf');
  const stbl = minf && findChild(r, minf, 'stbl');
  if (!stbl) return null;
  const kids = children(r, stbl.start + stbl.headerSize, stbl.start + stbl.size);
  const get = (t: string) => {
    const b = kids.find((k) => k.type === t);
    return b ? boxBody(r, b) : undefined;
  };
  const stsd = get('stsd');
  const format = stsd && stsd.length >= 16 ? stsd.toString('latin1', 12, 16) : '????';
  const stts = get('stts');
  const stsz = get('stsz');
  const stsc = get('stsc');
  const stco = get('stco');
  const co64 = get('co64');

  // sizes
  const sizes: number[] = [];
  if (stsz) {
    const fixed = stsz.readUInt32BE(4);
    const count = stsz.readUInt32BE(8);
    for (let i = 0; i < count; i++) sizes.push(fixed || stsz.readUInt32BE(12 + i * 4));
  }
  // chunk offsets
  const chunkOffsets: number[] = [];
  if (stco) {
    const n = stco.readUInt32BE(4);
    for (let i = 0; i < n; i++) chunkOffsets.push(stco.readUInt32BE(8 + i * 4));
  } else if (co64) {
    const n = co64.readUInt32BE(4);
    for (let i = 0; i < n; i++) chunkOffsets.push(Number(co64.readBigUInt64BE(8 + i * 8)));
  }
  // sample-to-chunk
  const stscEntries: { first: number; per: number }[] = [];
  if (stsc) {
    const n = stsc.readUInt32BE(4);
    for (let i = 0; i < n; i++) {
      stscEntries.push({ first: stsc.readUInt32BE(8 + i * 12), per: stsc.readUInt32BE(12 + i * 12) });
    }
  }
  // time-to-sample
  const durations: number[] = [];
  if (stts) {
    const n = stts.readUInt32BE(4);
    for (let i = 0; i < n; i++) {
      const cnt = stts.readUInt32BE(8 + i * 8);
      const delta = stts.readUInt32BE(12 + i * 8);
      for (let k = 0; k < cnt; k++) durations.push(delta);
    }
  }
  const samples: Mp4Sample[] = [];
  let sampleIdx = 0;
  let dts = 0;
  for (let c = 0; c < chunkOffsets.length; c++) {
    const chunkNo = c + 1;
    let per = 0;
    for (const e of stscEntries) if (e.first <= chunkNo) per = e.per;
    let off = chunkOffsets[c]!;
    for (let k = 0; k < per && sampleIdx < sizes.length; k++) {
      const size = sizes[sampleIdx]!;
      const duration = durations[sampleIdx] ?? 0;
      samples.push({ index: sampleIdx, offset: off, size, dts, duration });
      off += size;
      dts += duration;
      sampleIdx++;
    }
  }
  return { trackId, handler, format, timescale, durationUnits, creationTime, samples };
}

/** Read the payloads of a track (e.g. all GPMF samples). */
export function readTrackSamples(path: string, track: Mp4Track): Buffer[] {
  const r = new FileReader(path);
  try {
    return track.samples.map((s) => r.read(s.offset, s.size));
  } finally {
    r.close();
  }
}
