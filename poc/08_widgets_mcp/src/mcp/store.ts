/**
 * Library-backed state for the MCP server (PoC 1 portable library, schema v1). All writes are
 * non-destructive (no DELETE of media/originals is exposed) and audited in library_event ('mcp.*').
 */
import os from 'node:os';
import { uuidv7 } from '../../../../packages/engine/src/library/ids.ts';
import type { Library } from '../../../../packages/engine/src/library/library.ts';
import { tx } from '../../../../packages/engine/src/library/db.ts';
import { WIDGET_SCHEMA_VERSION, validateWidget, type WidgetDef } from '../widget/schema.ts';

export interface ProjectRow { id: string; name: string; skiday_id: string | null; created_utc_ms: number; updated_utc_ms: number }
export interface WidgetRow { id: string; project_id: string | null; name: string; type: string; schema_version: number; definition: WidgetDef; updated_utc_ms: number }

export class TelemyraStore {
  readonly lib: Library;
  constructor(lib: Library) { this.lib = lib; }
  private get db() { return this.lib.db; }

  listProjects(): ProjectRow[] {
    return this.db.prepare('SELECT id,name,skiday_id,created_utc_ms,updated_utc_ms FROM project ORDER BY created_utc_ms').all() as unknown as ProjectRow[];
  }

  getProject(id: string): ProjectRow | undefined {
    return this.db.prepare('SELECT id,name,skiday_id,created_utc_ms,updated_utc_ms FROM project WHERE id=?').get(id) as unknown as ProjectRow | undefined;
  }

  projectStatus(id: string) {
    const p = this.getProject(id);
    if (!p) return undefined;
    const one = (sql: string) => (this.db.prepare(sql).get(id) as { n: number }).n;
    const skiday = p.skiday_id ? this.db.prepare('SELECT local_date,title,resort_id FROM skiday WHERE id=?').get(p.skiday_id) : null;
    const jobs = this.db.prepare('SELECT status, COUNT(*) n FROM render_job WHERE project_id=? GROUP BY status').all(id) as { status: string; n: number }[];
    return {
      project: p, skiday,
      media: one('SELECT COUNT(*) n FROM project_media WHERE project_id=?'),
      offlineMedia: one("SELECT COUNT(*) n FROM project_media pm JOIN media_asset a ON a.id=pm.asset_id WHERE pm.project_id=? AND a.status='missing'"),
      runs: one("SELECT COUNT(*) n FROM run WHERE project_id=? AND kind='run'"),
      telemetrySources: one('SELECT COUNT(DISTINCT source_id) n FROM project_telemetry WHERE project_id=?'),
      syncOffsets: one('SELECT COUNT(*) n FROM sync_offset WHERE project_id=?'),
      widgets: one('SELECT COUNT(*) n FROM widget WHERE project_id=?'),
      renderJobs: Object.fromEntries(jobs.map((j) => [j.status, j.n])),
    };
  }

  telemetrySummary(projectId: string) {
    const rows = this.db.prepare(`SELECT s.format, s.parser_version, st.channel, st.unit, st.sample_count, st.rate_hz, st.quality, st.stats_json, pt.priority
      FROM project_telemetry pt JOIN telemetry_source s ON s.id=pt.source_id JOIN telemetry_stream st ON st.source_id=s.id
      WHERE pt.project_id=? ORDER BY st.channel, pt.priority`).all(projectId) as Record<string, unknown>[];
    return rows.map((r) => ({ ...r, stats: JSON.parse(String(r.stats_json)), stats_json: undefined }));
  }

  listWidgets(projectId?: string): WidgetRow[] {
    const rows = (projectId
      ? this.db.prepare('SELECT * FROM widget WHERE project_id=? ORDER BY updated_utc_ms').all(projectId)
      : this.db.prepare('SELECT * FROM widget ORDER BY updated_utc_ms').all()) as Record<string, unknown>[];
    return rows.map((r) => ({ id: String(r.id), project_id: (r.project_id as string) ?? null, name: String(r.name), type: String(r.type), schema_version: Number(r.schema_version), definition: JSON.parse(String(r.definition_json)) as WidgetDef, updated_utc_ms: Number(r.updated_utc_ms) }));
  }

  getWidget(id: string): WidgetRow | undefined { return this.listWidgets().find((w) => w.id === id); }

  createWidget(projectId: string | null, input: unknown, actor: string): { ok: true; widget: WidgetRow } | { ok: false; errors: string[] } {
    if (projectId && !this.getProject(projectId)) return { ok: false, errors: [`project ${projectId} not found`] };
    const v = validateWidget(input);
    if (!v.ok) return v;
    const id = uuidv7();
    const def = { ...v.value, id };
    this.lib.assertWritable();
    tx(this.db, () => {
      this.db.prepare('INSERT INTO widget(id,project_id,name,type,schema_version,definition_json,script_rel_path,updated_utc_ms) VALUES (?,?,?,?,?,?,NULL,?)')
        .run(id, projectId, def.name, def.type, WIDGET_SCHEMA_VERSION, JSON.stringify(def), Date.now());
      this.audit('mcp.create_widget', actor, { widgetId: id, projectId, type: def.type });
    });
    return { ok: true, widget: this.getWidget(id)! };
  }

  /** JSON merge-patch style update; the merged result must validate against the full schema. */
  updateWidget(id: string, patch: Record<string, unknown>, actor: string): { ok: true; widget: WidgetRow } | { ok: false; errors: string[] } {
    const cur = this.getWidget(id);
    if (!cur) return { ok: false, errors: [`widget ${id} not found`] };
    const merged = mergePatch(structuredClone(cur.definition) as unknown as Record<string, unknown>, patch);
    merged.id = id;
    const v = validateWidget(merged);
    if (!v.ok) return v;
    this.lib.assertWritable();
    tx(this.db, () => {
      this.db.prepare('UPDATE widget SET name=?, type=?, definition_json=?, updated_utc_ms=? WHERE id=?').run(v.value.name, v.value.type, JSON.stringify(v.value), Date.now(), id);
      this.audit('mcp.update_widget', actor, { widgetId: id, patchKeys: Object.keys(patch) });
    });
    return { ok: true, widget: this.getWidget(id)! };
  }

  queueRender(projectId: string, preset: Record<string, unknown>, actor: string) {
    if (!this.getProject(projectId)) return { ok: false as const, errors: [`project ${projectId} not found`] };
    const id = uuidv7();
    this.lib.assertWritable();
    tx(this.db, () => {
      this.db.prepare("INSERT INTO render_job(id,project_id,preset_json,status,host,created_utc_ms) VALUES (?,?,?,'queued',?,?)").run(id, projectId, JSON.stringify(preset), os.hostname(), Date.now());
      this.audit('mcp.queue_render', actor, { jobId: id, projectId, preset });
    });
    return { ok: true as const, jobId: id, status: 'queued' };
  }

  renderQueue() { return this.db.prepare('SELECT id,project_id,status,progress,created_utc_ms FROM render_job ORDER BY created_utc_ms').all(); }

  audit(kind: string, actor: string, details: Record<string, unknown>): void {
    this.lib.logEvent(kind, { actor, ...details });
  }

  auditLog(limit = 50) {
    return (this.db.prepare("SELECT at_utc_ms,kind,details_json FROM library_event WHERE kind LIKE 'mcp.%' ORDER BY at_utc_ms DESC LIMIT ?").all(limit) as { at_utc_ms: number; kind: string; details_json: string }[])
      .map((r) => ({ at: new Date(r.at_utc_ms).toISOString(), kind: r.kind, details: JSON.parse(r.details_json) }));
  }
}

export function mergePatch(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (v === null) delete target[k];
    else if (typeof v === 'object' && !Array.isArray(v) && typeof target[k] === 'object' && target[k] !== null && !Array.isArray(target[k])) mergePatch(target[k] as Record<string, unknown>, v as Record<string, unknown>);
    else target[k] = v;
  }
  return target;
}

/** Seed a demo project with skiday, media, telemetry rows and one widget (for tests/demos). */
export function seedDemo(lib: Library): { projectId: string } {
  const db = lib.db;
  const now = Date.now();
  const skiday = uuidv7(), project = uuidv7(), asset = uuidv7(), fitAsset = uuidv7(), src = uuidv7(), src2 = uuidv7();
  tx(db, () => {
    db.prepare("INSERT INTO skiday(id,local_date,tz,title,resort_id,created_utc_ms) VALUES (?,?,?,?,?,?)").run(skiday, '2026-01-15', 'Europe/Vienna', 'Saalbach Powder Day', 'saalbach', now);
    db.prepare('INSERT INTO project(id,skiday_id,name,created_utc_ms,updated_utc_ms) VALUES (?,?,?,?,?)').run(project, skiday, 'Saalbach 2026-01-15', now, now);
    db.prepare("INSERT INTO media_asset(id,kind,status,captured_utc_ms,duration_ms,width,height,fps_num,fps_den,codec,created_utc_ms,updated_utc_ms) VALUES (?,'video','ready',?,?,3840,2160,120,1,'hevc',?,?)").run(asset, Date.UTC(2026, 0, 15, 9), 62_000, now, now);
    db.prepare("INSERT INTO media_asset(id,kind,status,created_utc_ms,updated_utc_ms) VALUES (?,'telemetry','ready',?,?)").run(fitAsset, now, now);
    db.prepare('INSERT INTO project_media(project_id,asset_id) VALUES (?,?),(?,?)').run(project, asset, project, fitAsset);
    db.prepare("INSERT INTO telemetry_source(id,asset_id,format,parser_version) VALUES (?,?,'gpmf','poc3-1'),(?,?,'fit','poc3-1')").run(src, asset, src2, fitAsset);
    const st = db.prepare('INSERT INTO telemetry_stream(id,source_id,channel,unit,sample_count,rate_hz,quality,stats_json) VALUES (?,?,?,?,?,?,?,?)');
    st.run(uuidv7(), src, 'speed', 'm/s', 620, 10, 'measured', JSON.stringify({ min: 0, max: 21.4, mean: 11.2, interpolatedPct: 6.5, missingS: 3 }));
    st.run(uuidv7(), src, 'gps', 'deg', 620, 10, 'measured', JSON.stringify({ fix3dPct: 97 }));
    st.run(uuidv7(), src, 'accel', 'm/s2', 12400, 200, 'measured', JSON.stringify({ maxG: 1.6 }));
    st.run(uuidv7(), src2, 'hr', 'bpm', 62, 1, 'fallback', JSON.stringify({ min: 118, max: 171, note: 'GoPro has no HR -> Garmin fallback' }));
    db.prepare('INSERT INTO project_telemetry(project_id,source_id,channel,priority) VALUES (?,?,?,1),(?,?,?,2)').run(project, src, '*', project, src2, '*');
    db.prepare("INSERT INTO run(id,project_id,seq,kind,start_utc_ms,end_utc_ms,name,origin) VALUES (?,?,1,'run',?,?,'Zwölfer Nordabfahrt','auto')").run(uuidv7(), project, Date.UTC(2026, 0, 15, 9), Date.UTC(2026, 0, 15, 9, 1));
    db.prepare("INSERT INTO sync_offset(id,project_id,asset_id,offset_ms,drift_ppm,method,updated_utc_ms) VALUES (?,?,?,?,?,'gps',?)").run(uuidv7(), project, fitAsset, 1234.5, 12.3, now);
  });
  return { projectId: project };
}
