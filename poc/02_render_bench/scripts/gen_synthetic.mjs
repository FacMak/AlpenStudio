// Generate synthetic test clips + a short stream-copied segment of the real GoPro clip.
// Output: MEDIA_DIR/*.mp4, results/gen_synthetic.json
// Originals are only READ (stream copy of a 10 s segment, all streams incl. GPMF).
import fs from 'node:fs';
import { run, media, saveResult, REAL_GOPRO, ffprobe, fileSize, tailErr } from './lib.mjs';

const force = process.argv.includes('--force');
const jobs = [
  {
    name: 'real_gopro_4k120_10s.mp4',
    args: ['-ss', '30', '-i', REAL_GOPRO, '-t', '10', '-map', '0:v', '-map', '0:a', '-map', '0:3', '-c', 'copy', '-copy_unknown', '-tag:v', 'hvc1', '-tag:d:0', 'gpmd'],
    note: 'stream copy of GX010257.MP4 from 30s, ~11s (keyframe-aligned), HEVC Main 8-bit 4K 119.88 + AAC + GPMF. '
      + '-map 0 fails: original tmcd track cannot be re-muxed by FFmpeg 9 into mp4 ("codec none"), so map v/a/gpmd explicitly.',
  },
  {
    name: 'syn_4k60_hevc8.mp4',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=60:duration=10', '-f', 'lavfi', '-i', 'sine=f=1000:d=10',
      '-c:v', 'hevc_nvenc', '-preset', 'p4', '-b:v', '80M', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-c:a', 'aac', '-shortest'],
  },
  {
    name: 'syn_4k60_h264.mp4',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=60:duration=10',
      '-c:v', 'h264_nvenc', '-preset', 'p4', '-b:v', '80M', '-pix_fmt', 'yuv420p'],
  },
  {
    name: 'syn_4k120_hevc8.mp4',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=120:duration=10',
      '-c:v', 'hevc_nvenc', '-preset', 'p4', '-b:v', '120M', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'],
  },
  {
    name: 'syn_4k60_hevc10.mp4',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=60:duration=10',
      '-c:v', 'hevc_nvenc', '-profile:v', 'main10', '-preset', 'p4', '-b:v', '100M', '-pix_fmt', 'p010le', '-tag:v', 'hvc1'],
  },
  {
    name: 'syn_8k30_hevc8.mp4',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=7680x4320:rate=30:duration=5',
      '-c:v', 'hevc_nvenc', '-preset', 'p4', '-b:v', '200M', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'],
  },
  {
    name: 'syn_8k30_hevc10.mp4',
    args: ['-f', 'lavfi', '-i', 'testsrc2=size=7680x4320:rate=30:duration=5',
      '-c:v', 'hevc_nvenc', '-profile:v', 'main10', '-preset', 'p4', '-b:v', '200M', '-pix_fmt', 'p010le', '-tag:v', 'hvc1'],
  },
];

const results = [];
for (const j of jobs) {
  const out = media(j.name);
  if (fs.existsSync(out) && !force) { results.push({ name: j.name, skipped: 'exists' }); continue; }
  const r = await run('ffmpeg', ['-hide_banner', '-y', ...j.args, out]);
  let probe = null;
  if (r.code === 0) {
    const p = ffprobe(out); const v = p.streams.find((s) => s.codec_type === 'video');
    probe = { codec: v.codec_name, profile: v.profile, w: v.width, h: v.height, pix_fmt: v.pix_fmt, fps: v.r_frame_rate, frames: v.nb_frames, streams: p.streams.map((s) => s.codec_tag_string) };
  }
  results.push({ name: j.name, ok: r.code === 0, seconds: +(r.ms / 1000).toFixed(1), bytes: fileSize(out), probe, note: j.note, err: r.code ? tailErr(r.stderr) : undefined });
  console.log(j.name, r.code === 0 ? 'ok' : 'FAIL', (r.ms / 1000).toFixed(1) + 's', r.code ? tailErr(r.stderr) : '');
}
saveResult('gen_synthetic.json', results);
