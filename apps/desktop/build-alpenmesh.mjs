// Baut das AlpenMesh-USB-Programm (Go, apps/alpenmesh/app) für den Bereich „AlpenMesh Player“ in AlpenStudio.
// Ergebnis: dist/alpenmesh/<os>-<arch>/AlpenMeshStudio[.exe] (wird von electron-builder nach resources/alpenmesh kopiert).
//   node build-alpenmesh.mjs                         für diesen Rechner; ohne Go nur Warnung (App läuft, Bereich zeigt Hinweis)
//   node build-alpenmesh.mjs --target darwin-arm64 --required    für das Mac-Paket (Fehler, wenn Go fehlt)
//   node build-alpenmesh.mjs --target windows-amd64 --required   für den Windows-Installer
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'alpenmesh', 'app');
const argv = process.argv.slice(2);
const required = argv.includes('--required');
const ti = argv.indexOf('--target');
const hostOs = process.platform === 'win32' ? 'windows' : process.platform;
const hostArch = process.arch === 'x64' ? 'amd64' : process.arch;
const [goos, goarch] = (ti >= 0 ? argv[ti + 1] : `${hostOs}-${hostArch}`).split('-');

function findGo() {
  const cands = ['go', '/opt/homebrew/bin/go', '/usr/local/go/bin/go', '/usr/local/bin/go', 'C:\\Program Files\\Go\\bin\\go.exe'];
  for (const c of cands) {
    try { execFileSync(c, ['version'], { stdio: 'ignore' }); return c; } catch { /* next */ }
  }
  return null;
}

const go = findGo();
if (!go) {
  const msg = 'Go nicht gefunden – AlpenMesh Player wird nicht mitgebaut (Mac: brew install go, Windows: winget install GoLang.Go).';
  if (required) { console.error(`FEHLER: ${msg}`); process.exit(1); }
  console.warn(`Hinweis: ${msg}`);
  process.exit(0);
}
const outDir = path.join(here, 'dist', 'alpenmesh', `${goos}-${goarch}`);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const exe = path.join(outDir, goos === 'windows' ? 'AlpenMeshStudio.exe' : 'AlpenMeshStudio');
const ldflags = goos === 'windows' ? '-s -w -H windowsgui' : '-s -w';
execFileSync(go, ['build', '-trimpath', '-ldflags', ldflags, '-o', exe, '.'], {
  cwd: src, stdio: 'inherit',
  // Abhängigkeiten liegen in third_party (replace in go.mod) – kein Netz nötig
  env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0', GOFLAGS: '-mod=mod', GOPROXY: 'off' },
});
console.log(`AlpenMesh-Programm gebaut: ${path.relative(here, exe)}`);
