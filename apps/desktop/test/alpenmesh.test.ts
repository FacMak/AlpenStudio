import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AlpenMeshSidecar, type AlpenMeshStatus } from '../src/main/alpenmesh.ts';

// Ersatz für das Go-Programm: meldet eine Adresse und endet, sobald stdin geschlossen wird (wie AM_EMBEDDED=1)
function fakeSidecar(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amfake-'));
  const js = path.join(dir, 'fake.cjs');
  fs.writeFileSync(js, "process.stdout.write('http://127.0.0.1:47391/?t=abc123&e=1\\n'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));");
  const sh = path.join(dir, 'AlpenMeshStudio');
  fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}"\n`, { mode: 0o755 });
  return sh;
}

test('Beenden: nach stop() keine Meldung mehr an das (schon geschlossene) Fenster', { skip: process.platform === 'win32' }, async () => {
  const events: AlpenMeshStatus[] = [];
  const bin = fakeSidecar();
  const am = new AlpenMeshSidecar(() => [bin], (s) => events.push(s));
  const st = await am.start();
  assert.equal(st.running, true);
  assert.match(st.url ?? '', /t=abc123/);
  const before = events.length;
  await am.stop();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(events.length, before, `nach stop() gemeldet: ${JSON.stringify(events.slice(before))}`);
  assert.equal(am.isRunning, false);
});
