/** Per-machine app settings (NOT part of the portable library). */
import fs from 'node:fs';
import path from 'node:path';

export class Settings {
  private data: Record<string, unknown> = {};
  constructor(private file: string) {
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.data = {}; }
  }
  all(): Record<string, unknown> { return { ...this.data }; }
  get(k: string): unknown { return this.data[k]; }
  set(k: string, v: unknown): void {
    if (v === undefined || v === null) delete this.data[k]; else this.data[k] = v;
    this.save();
  }
  pushRecent(root: string): void {
    const rec = ((this.data.recentLibraries as string[] | undefined) ?? []).filter((r) => path.resolve(r) !== path.resolve(root));
    rec.unshift(root);
    this.data.recentLibraries = rec.slice(0, 8);
    this.data.lastLibrary = root;
    this.save();
  }
  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
