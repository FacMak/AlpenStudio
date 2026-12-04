// Encoder selection per platform (macOS port): NVENC (Windows reference), VideoToolbox (Apple Silicon), software.
// Only the argument building is tested here; VideoToolbox itself is only measurable on the Mac (docs/STATUS.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { videoEncoder, buildMontageArgs } from '../../src/render/montage.ts';
import { ffmpegArgs, mapVideoEncoder } from '../../src/maps/exporter.ts';

const arg = (a: string[], k: string) => a[a.indexOf(k) + 1];

test('videoEncoder: NVENC unchanged, VideoToolbox and software variants', () => {
  assert.equal(arg(videoEncoder({ codec: 'hevc', hw: 'nvenc', quality: 'fast' }, 3840), '-c:v'), 'hevc_nvenc');
  const vt = videoEncoder({ codec: 'hevc', hw: 'videotoolbox', quality: 'quality' }, 3840);
  assert.equal(arg(vt, '-c:v'), 'hevc_videotoolbox');
  assert.equal(arg(vt, '-q:v'), '75');
  assert.equal(arg(vt, '-tag:v'), 'hvc1');
  assert.equal(arg(videoEncoder({ codec: 'h264', hw: 'videotoolbox', quality: 'fast' }, 1920), '-c:v'), 'h264_videotoolbox');
  assert.equal(arg(videoEncoder({ codec: 'hevc', hw: null, quality: 'fast' }, 3840), '-c:v'), 'libx265');
  assert.equal(arg(videoEncoder({ codec: 'h264', hw: null, quality: 'fast' }, 1920), '-c:v'), 'libx264');
});

test('videoEncoder: H.264 above 4096 px switches to HEVC for every encoder (8K)', () => {
  for (const hw of ['nvenc', 'videotoolbox', null] as const) {
    assert.match(arg(videoEncoder({ codec: 'h264', hw, quality: 'fast' }, 7680), '-c:v')!, /hevc|x265/);
  }
});

test('videoEncoder: 10-bit HEVC on VideoToolbox requests main10 + p010le', () => {
  const a = videoEncoder({ codec: 'hevc', hw: 'videotoolbox', quality: 'fast', tenBit: true }, 3840);
  assert.equal(arg(a, '-profile:v'), 'main10');
  assert.equal(arg(a, '-pix_fmt'), 'p010le');
});

test('buildMontageArgs passes the chosen hardware encoder through', () => {
  const clips = [{ file: 'a.mp4', inMs: 0, outMs: 1000, mute: false, hasAudio: true }];
  const base = { width: 1920, height: 1080, fpsNum: 30, fpsDen: 1, codec: 'hevc' as const, quality: 'fast' as const };
  assert.ok(buildMontageArgs(clips, { ...base, hw: 'videotoolbox' }, 'o.mp4').args.includes('hevc_videotoolbox'));
  assert.ok(buildMontageArgs(clips, { ...base, hw: null }, 'o.mp4').args.includes('libx265'));
});

test('map export: NVENC stays the default, x264 and VideoToolbox selectable', () => {
  const o = { width: 1920, height: 1080, fps: 30, outDir: 'o', base: 'x', outputs: ['mp4' as const] };
  assert.ok(ffmpegArgs(o).includes('h264_nvenc'), 'default unchanged for existing callers');
  assert.ok(ffmpegArgs({ ...o, hw: null }).includes('libx264'));
  assert.equal(arg(mapVideoEncoder('videotoolbox'), '-c:v'), 'h264_videotoolbox');
});
