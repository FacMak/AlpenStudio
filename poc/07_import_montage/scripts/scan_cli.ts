/** node scripts/scan_cli.ts <dir> [...] – prints the grouped import items of a card/folder */
import { scanSource } from '../src/scanner.ts';
for (const dir of process.argv.slice(2)) {
  const r = await scanSource(dir);
  console.log(`== ${dir} layout=${r.layout.kind} [${r.layout.hints.join(', ')}] ${Math.round(r.ms)} ms`);
  console.log(`   ignored=${JSON.stringify(r.ignored)} unknown=${JSON.stringify(r.unknown)} orphanSidecars=${JSON.stringify(r.orphanSidecars)}`);
  for (const i of r.items) {
    const m = i.meta;
    console.log(`  ${i.kind.padEnd(9)} ${i.chapters.map((c) => c.name).join('+')}` +
      (i.sidecars.length ? ` [${i.sidecars.map((s) => s.role + ':' + s.file.name).join(', ')}]` : '') +
      ` dev=${i.device.vendor}${i.device.model ? '/' + i.device.model : ''}${i.device.serialHash ? '#' + i.device.serialHash : ''}(${i.device.confidence})` +
      (m.width ? ` ${m.width}x${m.height}@${(m.fpsNum! / m.fpsDen!).toFixed(3)} ${m.codec} ${m.durationMs}ms ${m.projection}` : '') +
      ` t=${new Date(i.captured.utcMs).toISOString()}(${i.captured.source})` + (i.warnings.length ? ` WARN: ${i.warnings.join(' | ')}` : ''));
  }
}
