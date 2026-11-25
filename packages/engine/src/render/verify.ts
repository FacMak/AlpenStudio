/** Post-export verification (PoC 2: DNxHR silently drops alpha → every alpha export is checked). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import { ffprobeBin } from '../service/probe.ts';

const pexec = promisify(execFile);

export async function verifyAlpha(file: string): Promise<{ hasAlpha: boolean; pixFmt: string; codec: string }> {
  let target = file;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    const first = fs.readdirSync(file).filter((f) => f.endsWith('.png')).sort()[0];
    if (!first) return { hasAlpha: false, pixFmt: 'none', codec: 'none' };
    target = `${file}/${first}`;
  }
  const { stdout } = await pexec(ffprobeBin(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,codec_name', '-of', 'json', target], { windowsHide: true });
  const s = (JSON.parse(stdout) as { streams: { pix_fmt: string; codec_name: string }[] }).streams[0] ?? { pix_fmt: '', codec_name: '' };
  return { hasAlpha: /^(yuva|rgba|argb|bgra|abgr|gbrap|ya)/.test(s.pix_fmt), pixFmt: s.pix_fmt, codec: s.codec_name };
}

export async function probeDuration(file: string): Promise<number> {
  const { stdout } = await pexec(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { windowsHide: true });
  return Math.round(Number(stdout.trim()) * 1000);
}
