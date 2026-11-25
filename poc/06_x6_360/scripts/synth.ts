// Generate synthetic equirect clips + ground truth JSON into poc/sample_data/06_x6_360/.
// usage: node scripts/synth.ts [4k|8k|all]
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SynthScene, DEFAULT_SCENE, cameraDrift } from '../src/synth.ts';
import { openEncoder } from '../src/ffio.ts';

const OUT = join(import.meta.dirname, '..', '..', 'sample_data', '06_x6_360');
mkdirSync(OUT, { recursive: true });
const which = process.argv[2] ?? 'all';

async function make(name: string, W: number, H: number, duration: number) {
  const t0 = performance.now();
  const scene = new SynthScene({ ...DEFAULT_SCENE, W, H, duration });
  const tBg = performance.now() - t0;
  const fps = DEFAULT_SCENE.fps, n = Math.round(duration * fps);
  const enc = openEncoder({ width: W, height: H, fps, pixFmt: 'rgb24', out: join(OUT, `${name}.mp4`),
    codec: ['-c:v', 'hevc_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '18', '-pix_fmt', 'yuv420p', '-g', '30', '-tag:v', 'hvc1'] });
  const frame = new Uint8Array(W * H * 3);
  const gt: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    const vis = scene.render(t, frame);
    const c = scene.targetCam(t);
    gt.push({ frame: i, t: +t.toFixed(4), yaw: +c.yaw.toFixed(4), pitch: +c.pitch.toFixed(4), visible: +vis.toFixed(3), cameraDrift: +scene.driftDeg(t).toFixed(4), cameraDriftTrue: +cameraDrift(t).toFixed(4) });
    await enc.write(frame);
  }
  await enc.close();
  writeFileSync(join(OUT, `${name}.gt.json`), JSON.stringify({ name, width: W, height: H, fps, targetRadiusDeg: DEFAULT_SCENE.targetRadiusDeg, occluder: DEFAULT_SCENE.occluder, frames: gt }, null, 0));
  console.log(`${name}: ${W}x${H} ${n} frames, bg ${tBg.toFixed(0)} ms, total ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

if (which === '4k' || which === 'all') await make('synth_4k', 3840, 1920, 15);
if (which === '8k' || which === 'all') await make('synth_8k', 7680, 3840, 4);
