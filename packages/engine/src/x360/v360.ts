// FFmpeg v360 helpers. Verified (scripts/seam_v360.ts, bench_reframe.ts):
//  * AlpenStudio yaw/pitch == v360 yaw/pitch (rorder ypr), MAD 0.38 LSB vs Node remap.
//  * v360 runtime commands are CUMULATIVE unless the filter is created with reset_rot=1.
import { wrapDeg } from './sphere.ts';

export interface V360Key { t: number; yaw: number; pitch: number; roll?: number; hfov?: number; vfov?: number }

/** sendcmd script; requires `v360=...:reset_rot=1` so values are absolute. */
export function buildV360Commands(keys: V360Key[], target = 'v360'): string {
  return keys.map((k) => {
    const parts = [`${target} yaw ${wrapDeg(k.yaw).toFixed(4)}`, `${target} pitch ${k.pitch.toFixed(4)}`];
    if (k.roll !== undefined) parts.push(`${target} roll ${k.roll.toFixed(4)}`);
    if (k.hfov !== undefined) parts.push(`${target} h_fov ${k.hfov.toFixed(4)}`);
    if (k.vfov !== undefined) parts.push(`${target} v_fov ${k.vfov.toFixed(4)}`);
    return `${k.t.toFixed(4)} ${parts.join(', ')};`;
  }).join('\n') + '\n';
}
