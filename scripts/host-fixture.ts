// Builds a throwaway AlpenStudio library for host-integration tests (AE / Resolve) and writes fixture.json.
// usage: node scripts/host-fixture.ts <dir>
import fs from 'node:fs';
import path from 'node:path';
import { Engine } from '../packages/engine/src/service/engine.ts';
import { makeDemoData } from '../packages/engine/src/service/demo.ts';
import { presetWidgets } from '../packages/engine/src/widgets/model.ts';

const dir = path.resolve(process.argv[2] ?? '.hosttest');
fs.mkdirSync(dir, { recursive: true });
const demo = await makeDemoData(path.join(dir, 'demo'), { videos: 1, videoSeconds: 3, width: 640, height: 360 });
const e = new Engine();
const st = e.createLibrary(path.join(dir, 'lib'), 'HostTest');
await e.importPaths([demo.dir]);
const day = e.createSkiday({ localDate: demo.localDate, title: 'Host-Test', resortId: 'saalbach' });
const pid = day.projectIds[0]!;
const slopes = e.listTelemetrySources(pid).find((s) => s.format === 'slopes')!;
const run = e.detectRuns(pid, slopes.id).find((r) => r.kind === 'run')!;
const ws = presetWidgets().filter((p) => ['Tacho km/h', 'Höhe', 'Herzfrequenz'].includes(p.name))
  .map((p) => e.saveWidget({ projectId: pid, name: p.name, type: p.type, definition: p.definition as unknown as Record<string, unknown> }));
const setId = e.saveWidgetSet({ projectId: pid, name: 'Host-Test-HUD', items: ws.map((w, z) => ({ widgetId: w.id, z, layout: {} })) });
const fixture = { libraryRoot: st.root, projectId: pid, setId, widgetIds: ws.map((w) => w.id), runStartUtcMs: run.startUtcMs + 10_000, runName: run.name };
e.closeLibrary();
fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fixture, null, 2));
console.log(JSON.stringify(fixture));
