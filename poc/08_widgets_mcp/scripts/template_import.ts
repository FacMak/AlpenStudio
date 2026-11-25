/** Task 3: import real templates (read-only) -> validate -> render at 16:9 and 9:16. */
import fs from 'node:fs';
import path from 'node:path';
import { inspectAep, aepToWidgets } from '../src/templates/aep.ts';
import { toptrnToWidgets } from '../src/templates/toptrn.ts';
import { validateWidget, type WidgetDef } from '../src/widget/schema.ts';
import { renderFrame } from '../src/widget/render.ts';
import { demoTelemetry } from '../src/widget/fixture.ts';

const OUT = path.resolve(import.meta.dirname, '../../sample_data/08_widgets_mcp/import');
fs.mkdirSync(OUT, { recursive: true });
const AEP = process.env.AEP ?? 'D:/Creative/Adobe/Adobe Vorlagen/Angabe_GTEtemplatesAELite_Gopro Geschwindogkeit_AME/tmpAEtoAMEProject-links unten.aep';
const TOPTRN = process.env.TOPTRN ?? 'F:/gopro alt/GX010021 pattern.toptrn';
const { view } = demoTelemetry();
const summary: Record<string, unknown> = {};

for (const [kind, file] of [['aep', AEP], ['toptrn', TOPTRN]] as const) {
  if (!fs.existsSync(file)) { summary[kind] = { error: `missing ${file}` }; continue; }
  const t0 = performance.now();
  const buf = fs.readFileSync(file); // read-only
  const rep = kind === 'aep' ? aepToWidgets(inspectAep(buf), path.basename(file)) : toptrnToWidgets(buf.toString('utf8'), path.basename(file));
  const ms = performance.now() - t0;
  const valid: WidgetDef[] = [];
  const invalid: string[] = [];
  for (const w of rep.widgets) { const v = validateWidget(w); if (v.ok) valid.push(v.value); else invalid.push(...v.errors); }
  for (const [W, H] of [[1920, 1080], [1080, 1920]]) {
    const { canvas } = renderFrame(valid, view, 12, W!, H!, { background: '#2b4a63' });
    fs.writeFileSync(path.join(OUT, `${kind}_${W}x${H}.png`), await canvas.encode('png'));
  }
  fs.writeFileSync(path.join(OUT, `${kind}_import_report.json`), JSON.stringify({ ...rep, invalid }, null, 2));
  summary[kind] = { file: path.basename(file), parseMs: +ms.toFixed(1), widgets: rep.widgets.length, valid: valid.length, invalid, mapped: rep.mapped.length, approximated: rep.approximated.length, notImported: rep.notImported.length };
}
console.log(JSON.stringify(summary, null, 2));
