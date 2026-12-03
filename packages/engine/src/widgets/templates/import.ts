/**
 * Template import (After Effects .aep, Telemetry Overlay .toptrn) → AlpenStudio WidgetDefinitions.
 * Always a *proposal* with a fidelity report (spec rule 8): what was mapped, what is approximated,
 * what cannot be imported. The source file is only read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { inspectAep, aepToWidgets, type ImportReport } from './aep.ts';
import { toptrnToWidgets } from './toptrn.ts';
import type { TemplateWidget } from './types.ts';
import { validateWidgetDefinition, type WidgetDefinition, type Anchor, type StreamName } from '../model.ts';

export interface TemplateImportResult {
  source: string;
  format: 'aep' | 'toptrn';
  widgets: { name: string; definition: WidgetDefinition }[];
  mapped: string[];
  approximated: string[];
  notImported: string[];
}

const ANCHOR: Record<string, Anchor> = { center: 'c', 'bottom-left': 'bl', 'bottom-right': 'br', 'top-left': 'tl', 'top-right': 'tr' };
const STREAM: Record<string, StreamName> = { speed: 'speed', speed3d: 'speed', altitude: 'altitude', heart_rate: 'heart_rate', cadence: 'cadence', distance: 'distance', temperature: 'temperature', accl: 'gforce', position: 'position' };
const UNITS = new Set(['km/h', 'm/s', 'mph', 'kn', 'm', 'ft', 'km', 'mi', 'bpm', 'g', '°C', '°F', '%', 'rpm', 'm/min']);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Reference frame for size conversion (template sizes are relative to the short edge). */
const REF_W = 1920;
const REF_H = 1080;

export function mapTemplateWidget(w: TemplateWidget, notes: string[]): WidgetDefinition | null {
  const typeMap: Record<string, WidgetDefinition['type']> = {
    speed_gauge: 'speedometer', digital: 'digital', heart_rate: 'digital', altitude_graph: 'elevation', minimap: 'minimap', gforce: 'gforce', progress: 'bar', text: 'text',
  };
  const type = typeMap[w.type];
  if (!type) { notes.push(`${w.name}: Typ ${w.type} wird nicht unterstützt`); return null; }
  const short = Math.min(REF_W, REF_H);
  const size = Math.max(0.03, Math.min(1, w.layout.size));
  const square = ['speedometer', 'minimap', 'gforce'].includes(type);
  const wn = clamp01(square ? (size * short) / REF_W : (size * short * 2.2) / REF_W);
  const hn = clamp01(square ? (size * short) / REF_H : (size * short * 0.55) / REF_H);
  const def: WidgetDefinition = {
    version: 1, type,
    layout: { x: clamp01(w.layout.x), y: clamp01(w.layout.y), w: Math.max(0.02, wn), h: Math.max(0.02, hn), anchor: ANCHOR[w.layout.anchor] ?? 'c' },
  };
  const b = w.binding;
  if (b || ['speedometer', 'digital', 'elevation', 'gforce', 'bar'].includes(type)) {
    const raw = b?.stream ?? (w.type === 'heart_rate' ? 'heart_rate' : w.type === 'altitude_graph' ? 'altitude' : 'speed');
    const stream = STREAM[raw] ?? 'speed';
    if (raw === 'speed3d') notes.push(`${w.name}: 3D-Geschwindigkeit → 2D-Geschwindigkeit (AlpenStudio-Stream „speed“)`);
    if (raw === 'accl') notes.push(`${w.name}: Beschleunigungskomponente → G-Kraft-Betrag`);
    const unit = b?.unit && UNITS.has(b.unit) ? b.unit : undefined;
    def.binding = { stream, unit, decimals: b?.decimals, smoothingS: b?.smoothingS };
    const p = w.props ?? {};
    if (typeof p.min === 'number') def.binding.min = p.min;
    if (typeof p.max === 'number') def.binding.max = p.max;
    if (type === 'elevation') def.binding.windowS = 600;
  }
  const hex = (c: string | undefined) => (c && /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(c) ? c.toUpperCase() : undefined);
  if (w.style) def.style = { color: hex(w.style.color), accent: hex(w.style.accent), background: hex(w.style.background), label: w.type === 'heart_rate' ? 'HR' : undefined };
  const v = validateWidgetDefinition(def);
  if (!v.ok) { notes.push(`${w.name}: nach Abbildung ungültig (${v.errors.join('; ')})`); return null; }
  return v.value;
}

export function importTemplateBuffer(buf: Buffer, fileName: string): TemplateImportResult {
  const ext = path.extname(fileName).toLowerCase();
  let rep: ImportReport;
  let format: TemplateImportResult['format'];
  if (ext === '.aep') { rep = aepToWidgets(inspectAep(buf), fileName); format = 'aep'; }
  else if (ext === '.toptrn' || ext === '.json') { rep = toptrnToWidgets(buf.toString('utf8'), fileName); format = 'toptrn'; }
  else throw new Error(`Nicht unterstütztes Vorlagenformat: ${ext} (unterstützt: .aep, .toptrn)`);
  const notImported = [...rep.notImported];
  const approximated = [...rep.approximated, 'Größen relativ zur kurzen Bildkante (Referenz 1920×1080) in AlpenStudio-Layout umgerechnet'];
  const widgets = rep.widgets.map((w) => ({ name: w.name, definition: mapTemplateWidget(w, approximated) })).filter((x): x is { name: string; definition: WidgetDefinition } => x.definition !== null);
  return { source: fileName, format, widgets, mapped: rep.mapped, approximated, notImported };
}

export function importTemplateFile(file: string): TemplateImportResult {
  return importTemplateBuffer(fs.readFileSync(file), path.basename(file));
}
