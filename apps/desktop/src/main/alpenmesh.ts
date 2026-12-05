/**
 * AlpenMesh Player (Skihelm-MP3-Player AlpenMesh Light 2) als Bereich von AlpenStudio.
 *
 * Das USB-Programm ist das geprüfte Go-Programm aus apps/alpenmesh/app. AlpenStudio startet es unsichtbar
 * (AM_EMBEDDED=1), liest die lokale Adresse (127.0.0.1, Zufallsschlüssel) aus der ersten Ausgabezeile und zeigt die
 * Oberfläche im eigenen Fenster an. Das Programm endet von selbst, sobald AlpenStudio seine Eingabe schließt – auch
 * wenn AlpenStudio abstürzt. Siehe docs/ARCHITECTURE_DECISIONS.md (AlpenMesh in AlpenStudio).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Fest im Go-Programm (listenAddr); die einzige http-Adresse, die AlpenStudio-Fenster laden dürfen (maps.ts). */
export const ALPENMESH_ORIGIN = 'http://127.0.0.1:47391';
export function isAlpenMeshUrl(url: string): boolean {
  return url === ALPENMESH_ORIGIN || url.startsWith(`${ALPENMESH_ORIGIN}/`);
}

export interface AlpenMeshStatus {
  running: boolean;
  url: string | null;
  /** Grund, warum der Player nicht läuft (für die Anzeige). */
  error: string | null;
  binary: string | null;
}

/** Go-Bezeichnungen für die aktuelle Plattform (Ordnername der Builds: dist/alpenmesh/<os>-<arch>). */
export function goTarget(platform = process.platform, arch = process.arch): { os: string; arch: string; exe: string } {
  const os = platform === 'win32' ? 'windows' : platform;
  return { os, arch: arch === 'x64' ? 'amd64' : arch, exe: platform === 'win32' ? 'AlpenMeshStudio.exe' : 'AlpenMeshStudio' };
}

export class AlpenMeshSidecar {
  private child: ChildProcess | null = null;
  private url: string | null = null;
  private error: string | null = null;
  private starting: Promise<AlpenMeshStatus> | null = null;
  private stopping = false;

  private readonly candidates: () => string[];
  private readonly onChange: (s: AlpenMeshStatus) => void;

  /** @param candidates mögliche Pfade des Programms, der erste vorhandene wird genutzt */
  constructor(candidates: () => string[], onChange: (s: AlpenMeshStatus) => void = () => undefined) {
    this.candidates = candidates;
    this.onChange = onChange;
  }

  binary(): string | null {
    return this.candidates().find((p) => fs.existsSync(p)) ?? null;
  }

  status(): AlpenMeshStatus {
    return { running: !!this.url, url: this.url, error: this.error, binary: this.binary() };
  }

  /** Startet das Programm (falls nötig) und liefert die Adresse der Oberfläche. Mehrfachaufrufe sind harmlos. */
  start(): Promise<AlpenMeshStatus> {
    if (this.url) return Promise.resolve(this.status());
    if (this.starting) return this.starting;
    this.starting = this.launch().finally(() => { this.starting = null; });
    return this.starting;
  }

  private launch(): Promise<AlpenMeshStatus> {
    const bin = this.binary();
    if (!bin) {
      this.error = 'Das AlpenMesh-Programm fehlt in diesem Build. Beim Bauen aus dem Quellcode wird Go benötigt (Mac: brew install go), danach „npm run start“ erneut ausführen.';
      return Promise.resolve(this.status());
    }
    this.error = null;
    return new Promise<AlpenMeshStatus>((resolve) => {
      let settled = false;
      const done = (err: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) { this.error = err; this.stopChild(); }
        resolve(this.status());
        this.onChange(this.status());
      };
      const child = spawn(bin, [], {
        env: { ...process.env, AM_EMBEDDED: '1' },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      this.child = child;
      let buf = '';
      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (d: string) => {
        if (settled) return;
        buf += d;
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl).trim();
        if (line === 'BUSY') {
          done('AlpenMesh Studio läuft bereits separat (eigenes Fenster oder zweites AlpenStudio). Bitte dort schließen und „Erneut versuchen“ wählen.');
        } else if (/^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]+/.test(line)) {
          this.url = line;
          done(null);
        } else {
          done(`Unerwartete Antwort des AlpenMesh-Programms: ${line.slice(0, 120)}`);
        }
      });
      child.on('error', (e) => done(`AlpenMesh-Programm startet nicht: ${e.message}`));
      child.on('exit', (code) => {
        if (this.child === child) { this.child = null; this.url = null; }
        if (!settled) { done(`AlpenMesh-Programm beendet (Code ${code})`); return; }
        if (this.stopping) return; // AlpenStudio wird beendet: niemand mehr zu benachrichtigen
        if (!this.error) this.error = `AlpenMesh-Programm unerwartet beendet (Code ${code ?? 'Signal'})`;
        this.onChange(this.status());
      });
      // stdin offen halten: schließt AlpenStudio sie, endet das Programm
      child.stdin!.on('error', () => undefined);
      const timer = setTimeout(() => done('AlpenMesh-Programm antwortet nicht (10 s)'), 10_000);
    });
  }

  private stopChild(): void {
    const c = this.child;
    this.child = null;
    this.url = null;
    if (!c) return;
    try { c.stdin?.end(); } catch { /* ignore */ }
    // das Programm endet nach geschlossener Eingabe selbst; falls nicht, hart beenden
    setTimeout(() => { if (c.exitCode === null) c.kill(); }, 1500).unref();
  }

  get isRunning(): boolean {
    return !!this.child && this.child.exitCode === null;
  }

  /**
   * Beim Beenden von AlpenStudio. Muss *vor* dem Schließen der Fenster fertig sein (before-quit): läuft das Programm
   * beim Herunterfahren noch, bleibt Electron hängen (unter Linux/xvfb beobachtet, 04.12.2026).
   */
  stop(): Promise<void> {
    this.stopping = true;
    const c = this.child;
    this.child = null;
    this.url = null;
    if (!c || c.exitCode !== null) return Promise.resolve();
    const exited = new Promise<void>((r) => c.once('exit', () => r()));
    try { c.stdin?.end(); } catch { /* ignore */ }
    const t = setTimeout(() => { if (c.exitCode === null) c.kill(); }, 1500);
    return Promise.race([exited, new Promise<void>((r) => setTimeout(r, 3000))]).finally(() => clearTimeout(t));
  }
}

/** Pfade, an denen AlpenStudio das Programm sucht: gepackte App (resources/alpenmesh) und Entwicklungs-Build. */
export function sidecarCandidates(resourcesPath: string, isPackaged: boolean, mainDir: string): string[] {
  const t = goTarget();
  const dev = path.join(mainDir, '..', 'alpenmesh', `${t.os}-${t.arch}`, t.exe);
  return isPackaged ? [path.join(resourcesPath, 'alpenmesh', t.exe), dev] : [dev];
}
