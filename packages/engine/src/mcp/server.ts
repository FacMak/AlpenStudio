/**
 * AlpenStudio MCP server (Model Context Protocol).
 * Permission levels:
 *   read   – always available while MCP is enabled (status, media pool, projects, telemetry, …)
 *   write  – only with allowWrite=true (create/modify projects, sync, runs, sequences, widgets, map scenes)
 *   render – write + explicit `confirm: true` in the call (queue render jobs)
 * Hard rules: strict zod validation of every input, no tool can delete or modify original media,
 * every write is recorded in the library audit log (library_event kind 'mcp.<tool>').
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Engine } from '../service/engine.ts';
import { validateWidgetDefinition, WIDGET_JSON_SCHEMA, WIDGET_TYPES, STREAMS, presetWidgets } from '../widgets/model.ts';

export interface McpOptions {
  allowWrite: boolean;
  name?: string;
  version?: string;
  onAudit?: (tool: string, args: unknown) => void;
}

type Json = Record<string, unknown> | unknown[];

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }], structuredContent: (Array.isArray(data) ? { items: data } : data) as Record<string, unknown> };
}
function fail(msg: string) {
  return { content: [{ type: 'text' as const, text: msg }], isError: true };
}

const id = z.string().uuid();
const metric = z.enum(['position', 'speed', 'altitude', 'heart_rate']);

export function createAlpenStudioMcpServer(engine: Engine, opts: McpOptions): McpServer {
  const server = new McpServer({ name: opts.name ?? 'alpenstudio', version: opts.version ?? '0.1.0' }, {
    instructions: 'AlpenStudio: Actioncam-Medien-, Telemetrie- und Produktionsplattform. Lesende Tools sind immer verfügbar; schreibende nur, '
      + 'wenn in AlpenStudio "MCP: Schreibzugriff erlauben" aktiv ist. Originalmedien werden nie verändert oder gelöscht. '
      + 'Render-Jobs benötigen confirm=true.',
  });

  const guard = <A>(level: 'read' | 'write' | 'render', tool: string, fn: (a: A) => unknown | Promise<unknown>) => async (a: A) => {
    try {
      if (!engine.isOpen) return fail('Keine Bibliothek geöffnet. Bitte in AlpenStudio eine Bibliothek öffnen.');
      if (level !== 'read') {
        if (!opts.allowWrite) return fail(`Schreibzugriff über MCP ist deaktiviert (Tool ${tool}). In AlpenStudio unter Einstellungen → MCP aktivieren.`);
        if (engine.library.readOnly) return fail('Bibliothek ist schreibgeschützt geöffnet.');
        if (level === 'render' && (a as { confirm?: boolean }).confirm !== true) return fail('Render-Jobs benötigen confirm=true (Bestätigungsstufe).');
        engine.audit(`mcp.${tool}`, a);
        opts.onAudit?.(tool, a);
      }
      return ok(await fn(a));
    } catch (e) {
      return fail((e as Error).message);
    }
  };

  const R = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

  // ------------------------------------------------------------- read tools
  server.registerTool('library_status', { title: 'Bibliotheksstatus', description: 'Status der geöffneten portablen Bibliothek (Zähler, Recovery, Lock, Schreibschutz).', inputSchema: {}, annotations: R },
    guard('read', 'library_status', () => engine.status()));

  server.registerTool('list_media', {
    title: 'Medienpool', description: 'Chronologische Liste der Medien (optional gefiltert nach Zeit, Art, Projekt).',
    inputSchema: { fromUtcMs: z.number().int().optional(), toUtcMs: z.number().int().optional(), kind: z.enum(['video', 'audio', 'image', 'telemetry', 'graphic', 'font', 'template', 'map']).optional(), projectId: id.optional(), limit: z.number().int().min(1).max(1000).default(200) },
    annotations: R,
  }, guard('read', 'list_media', (a: { fromUtcMs?: number; toUtcMs?: number; kind?: import('../service/engine.ts').MediaKind; projectId?: string; limit: number }) =>
    engine.listMedia(a).slice(0, a.limit).map((m) => ({ id: m.id, name: m.name, label: m.label, kind: m.kind, capturedUtcMs: m.capturedUtcMs, timeSource: m.timeSource, durationMs: m.durationMs, width: m.width, height: m.height, fps: m.fpsNum && m.fpsDen ? m.fpsNum / m.fpsDen : null, projection: m.projection, device: m.device, online: m.online, hasTelemetry: m.hasTelemetry }))));

  server.registerTool('list_skidays', { title: 'Skitage', description: 'Alle Skitage mit zugehörigen Projekten.', inputSchema: {}, annotations: R }, guard('read', 'list_skidays', () => engine.listSkidays()));
  server.registerTool('list_projects', { title: 'Projekte', description: 'Alle Projekte.', inputSchema: {}, annotations: R }, guard('read', 'list_projects', () => engine.listProjects()));

  server.registerTool('get_project_status', {
    title: 'Projektstatus', description: 'Projektdetails: Medien, Telemetriequellen, Sync-Status, Runs, Sequenzen, Widgets, Karten, Render-Jobs, offene Hinweise.',
    inputSchema: { projectId: id }, annotations: R,
  }, guard('read', 'get_project_status', ({ projectId }: { projectId: string }) => {
    const p = engine.getProject(projectId);
    return {
      project: p,
      telemetry: engine.listTelemetrySources(projectId).map((s) => ({ id: s.id, format: s.format, kind: s.kind, label: s.label, startUtcMs: s.startUtcMs, endUtcMs: s.endUtcMs, streams: s.streams.map((x) => `${x.key}${x.invalidShare > 0.5 ? ' (überwiegend ungültig)' : ''}`) })),
      sync: engine.listSync(projectId),
      runs: engine.listRuns(projectId),
      sequences: engine.listSequences(projectId).map((s) => ({ id: s.id, name: s.name, items: s.items.length, durationMs: s.durationMs })),
      widgets: engine.listWidgets(projectId).map((w) => ({ id: w.id, name: w.name, type: w.type })),
      mapScenes: engine.listMapScenes(projectId),
      renderJobs: engine.listRenderJobs(projectId).slice(0, 20),
      notifications: engine.listNotifications(projectId).filter((n) => !n.acknowledged).slice(0, 20),
    };
  }));

  server.registerTool('list_telemetry_sources', { title: 'Telemetriequellen', description: 'Telemetriequellen (GoPro GPMF, Garmin FIT, Slopes, GPX, KML, GeoJSON) mit Streams und Qualität.', inputSchema: { projectId: id.optional() }, annotations: R },
    guard('read', 'list_telemetry_sources', ({ projectId }: { projectId?: string }) => engine.listTelemetrySources(projectId)));

  server.registerTool('get_track', {
    title: 'GPS-Track', description: 'Heruntergerechneter GPS-Track einer Quelle (lat, lon, ele, speed m/s, q=Qualität 0 gemessen…4 ungültig).',
    inputSchema: { sourceId: id, maxPoints: z.number().int().min(10).max(2000).default(300), includeInvalid: z.boolean().default(false) }, annotations: R,
  }, guard('read', 'get_track', (a: { sourceId: string; maxPoints: number; includeInvalid: boolean }) => engine.getTrack(a.sourceId, a.maxPoints, a.includeInvalid)));

  server.registerTool('get_metric_summary', {
    title: 'Metrik & Fallback', description: 'Löst eine Metrik nach Quellenpriorität (GoPro bevorzugt) auf: Fallback-Hinweise, Abdeckung pro Quelle, Abweichungsstatistik.',
    inputSchema: { projectId: id, metric }, annotations: R,
  }, guard('read', 'get_metric_summary', ({ projectId, metric: m }: { projectId: string; metric: 'position' | 'speed' | 'altitude' | 'heart_rate' }) => {
    const r = engine.resolveProjectMetric(projectId, m, { gridHz: 1 });
    return { metric: r.metric, notifications: r.notifications, usage: r.usage, pairs: r.pairs, coverage: r.series.map((s) => ({ sourceId: s.sourceId, kind: s.kind, coverage: s.coverage })) };
  }));

  server.registerTool('list_runs', { title: 'Runs', description: 'Abfahrten/Lifte eines Projekts mit Statistik.', inputSchema: { projectId: id }, annotations: R }, guard('read', 'list_runs', ({ projectId }: { projectId: string }) => engine.listRuns(projectId)));
  server.registerTool('list_sequences', { title: 'Sequenzen', description: 'Lineare Clip-Sequenzen eines Projekts.', inputSchema: { projectId: id }, annotations: R }, guard('read', 'list_sequences', ({ projectId }: { projectId: string }) => engine.listSequences(projectId)));
  server.registerTool('list_widgets', { title: 'Widgets', description: 'Widgets (Projekt + Bibliotheks-Presets) inkl. Definition.', inputSchema: { projectId: id.optional() }, annotations: R }, guard('read', 'list_widgets', ({ projectId }: { projectId?: string }) => engine.listWidgets(projectId)));
  server.registerTool('list_render_jobs', { title: 'Render-Queue', description: 'Render-Jobs und Fortschritt.', inputSchema: { projectId: id.optional() }, annotations: R }, guard('read', 'list_render_jobs', ({ projectId }: { projectId?: string }) => engine.listRenderJobs(projectId)));
  server.registerTool('get_widget_schema', { title: 'Widget-Schema', description: 'JSON-Schema für Widget-Definitionen (create_widget/update_widget), erlaubte Typen/Datenströme und Beispiele.', inputSchema: {}, annotations: R },
    guard('read', 'get_widget_schema', () => ({ schema: WIDGET_JSON_SCHEMA, types: WIDGET_TYPES, streams: STREAMS, examples: presetWidgets().slice(0, 3) })));

  // ------------------------------------------------------------- write tools
  server.registerTool('create_skiday', {
    title: 'Skitag anlegen', description: 'Legt einen Skitag inkl. Projekt an und ordnet Medien dieses lokalen Datums zu.',
    inputSchema: { localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), title: z.string().min(1).max(120).optional(), resortId: z.enum(['saalbach', 'flachau', 'zauchensee', 'other']).optional(), tz: z.string().default('Europe/Vienna') },
    annotations: W,
  }, guard('write', 'create_skiday', (a: { localDate: string; title?: string; resortId?: string; tz: string }) => engine.createSkiday(a)));

  server.registerTool('create_project', { title: 'Projekt anlegen', description: 'Neues Projekt (optional einem Skitag zugeordnet).', inputSchema: { name: z.string().min(1).max(120), skidayId: id.optional() }, annotations: W },
    guard('write', 'create_project', (a: { name: string; skidayId?: string }) => engine.createProject(a)));

  server.registerTool('add_media_to_project', { title: 'Medien zuordnen', description: 'Ordnet vorhandene Medien einem Projekt zu (nicht-destruktiv).', inputSchema: { projectId: id, assetIds: z.array(id).min(1).max(500) }, annotations: W },
    guard('write', 'add_media_to_project', (a: { projectId: string; assetIds: string[] }) => engine.addMediaToProject(a.projectId, a.assetIds)));

  server.registerTool('set_telemetry_preference', {
    title: 'Quellenpriorität', description: 'Setzt die Quellenpriorität (z. B. GoPro vor Garmin vor Slopes).',
    inputSchema: { projectId: id, preference: z.array(z.enum(['gopro', 'garmin', 'slopes', 'gpx', 'kml', 'geojson'])).min(1).max(6) }, annotations: W,
  }, guard('write', 'set_telemetry_preference', (a: { projectId: string; preference: string[] }) => engine.updateProject(a.projectId, { settings: { telemetryPreference: a.preference } })));

  server.registerTool('estimate_sync', {
    title: 'Sync berechnen', description: 'Berechnet Versatz + lineare Drift einer Quelle relativ zu einer Referenzquelle (Kreuzkorrelation) und speichert das Modell.',
    inputSchema: { projectId: id, refSourceId: id, targetSourceId: id, signal: z.enum(['speed', 'altitude']).default('speed') }, annotations: W,
  }, guard('write', 'estimate_sync', (a: { projectId: string; refSourceId: string; targetSourceId: string; signal: 'speed' | 'altitude' }) => engine.estimateSync(a.projectId, a.refSourceId, a.targetSourceId, { signal: a.signal })));

  server.registerTool('set_sync_offset', {
    title: 'Offset setzen', description: 'Setzt manuell Zeitversatz (ms) und Drift (ppm) eines Mediums im Projekt.',
    inputSchema: { projectId: id, assetId: id, offsetMs: z.number().min(-86_400_000).max(86_400_000), driftPpm: z.number().min(-1000).max(1000).default(0) }, annotations: W,
  }, guard('write', 'set_sync_offset', (a: { projectId: string; assetId: string; offsetMs: number; driftPpm: number }) => { engine.saveSyncModel(a.projectId, a.assetId, a.offsetMs, a.driftPpm, 'manual'); return engine.listSync(a.projectId); }));

  server.registerTool('detect_runs', { title: 'Runs erkennen', description: 'Erkennt Abfahrten/Lifte aus der Telemetrie (Slopes-Aktionen bevorzugt).', inputSchema: { projectId: id, sourceId: id.optional() }, annotations: W },
    guard('write', 'detect_runs', (a: { projectId: string; sourceId?: string }) => engine.detectRuns(a.projectId, a.sourceId)));

  server.registerTool('create_sequence', {
    title: 'Sequenz zusammenstellen', description: 'Erstellt eine lineare Sequenz aus Clips mit In/Out-Punkten (ms) und Audio original/stumm. Originale bleiben unverändert.',
    inputSchema: {
      projectId: id, name: z.string().min(1).max(120).default('Sequenz'),
      items: z.array(z.object({ assetId: id, inMs: z.number().int().min(0), outMs: z.number().int().min(1), audio: z.enum(['original', 'mute']).default('original') })).min(1).max(500),
    }, annotations: W,
  }, guard('write', 'create_sequence', (a: { projectId: string; name: string; items: { assetId: string; inMs: number; outMs: number; audio: 'original' | 'mute' }[] }) => {
    const s = engine.createSequence(a.projectId, a.name);
    return engine.setSequenceItems(s.id, a.items);
  }));

  const widgetDef = z.record(z.string(), z.unknown()).describe('Widget-Definition nach get_widget_schema');
  server.registerTool('create_widget', {
    title: 'Widget anlegen', description: 'Legt ein Widget an. Die Definition wird streng gegen das Widget-Schema validiert.',
    inputSchema: { projectId: id.optional(), name: z.string().min(1).max(80), definition: widgetDef }, annotations: W,
  }, guard('write', 'create_widget', (a: { projectId?: string; name: string; definition: Json }) => {
    const v = validateWidgetDefinition(a.definition);
    if (!v.ok) throw new Error(`Ungültige Widget-Definition: ${v.errors.join('; ')}`);
    return engine.saveWidget({ projectId: a.projectId ?? null, name: a.name, type: v.value.type, definition: v.value as unknown as Record<string, unknown> });
  }));

  server.registerTool('update_widget', {
    title: 'Widget ändern', description: 'Ändert Name und/oder Definition (ganz oder teilweise per merge) eines Widgets; Ergebnis wird validiert.',
    inputSchema: { widgetId: id, name: z.string().min(1).max(80).optional(), definition: widgetDef.optional(), merge: z.boolean().default(true) }, annotations: W,
  }, guard('write', 'update_widget', (a: { widgetId: string; name?: string; definition?: Record<string, unknown>; merge: boolean }) => {
    const cur = engine.getWidget(a.widgetId);
    const next = a.definition ? (a.merge ? deepMerge(cur.definition, a.definition) : a.definition) : cur.definition;
    const v = validateWidgetDefinition(next);
    if (!v.ok) throw new Error(`Ungültige Widget-Definition: ${v.errors.join('; ')}`);
    return engine.saveWidget({ id: cur.id, projectId: cur.projectId, name: a.name ?? cur.name, type: v.value.type, definition: v.value as unknown as Record<string, unknown> });
  }));

  server.registerTool('configure_map_scene', {
    title: '3D-Karte konfigurieren', description: 'Legt/ändert eine 3D-Kartenszene (Stil, Kamera-Preset/Keyframes, Run).',
    inputSchema: {
      projectId: id, sceneId: id.optional(),
      style: z.enum(['topo-light', 'topo-dark', 'satellite', 'schematic-light', 'schematic-dark']),
      camera: z.object({
        mode: z.enum(['follow', 'orbit', 'overview', 'keyframes']).default('follow'), pitch: z.number().min(0).max(85).default(60),
        zoom: z.number().min(8).max(18).default(14.5), exaggeration: z.number().min(1).max(3).default(1.5), runId: id.optional(),
        keyframes: z.array(z.object({ t: z.number().min(0), lat: z.number(), lon: z.number(), zoom: z.number(), bearing: z.number(), pitch: z.number() })).max(200).optional(),
      }),
    }, annotations: W,
  }, guard('write', 'configure_map_scene', (a: { projectId: string; sceneId?: string; style: string; camera: unknown }) => engine.saveMapScene({ id: a.sceneId, projectId: a.projectId, style: a.style, camera: a.camera })));

  server.registerTool('queue_render', {
    title: 'Render-Job einreihen', description: 'Reiht einen Render-Job ein (montage | montage+widgets | widget-alpha | map). Erfordert confirm=true. Lokale KI pausiert während des Renderns.',
    inputSchema: {
      projectId: id, confirm: z.boolean().describe('muss true sein'),
      kind: z.enum(['montage', 'montage+widgets', 'widget-alpha', 'map']),
      sequenceId: id.optional(), widgetSetId: id.optional(), widgetIds: z.array(id).optional(), sceneId: id.optional(), runId: id.optional(),
      codec: z.enum(['hevc', 'h264']).default('hevc'), quality: z.enum(['fast', 'quality']).default('fast'),
      width: z.number().int().min(16).max(8192).optional(), height: z.number().int().min(16).max(8192).optional(),
      startUtcMs: z.number().int().optional(), endUtcMs: z.number().int().optional(), alpha: z.boolean().optional(), format: z.enum(['prores4444', 'png']).optional(),
    }, annotations: { ...W, destructiveHint: false },
  }, guard('render', 'queue_render', (a: Record<string, unknown>) => {
    const { projectId, sequenceId, confirm: _c, ...preset } = a;
    return engine.queueRender({ projectId: projectId as string, sequenceId: (sequenceId as string | undefined) ?? null, preset });
  }));

  // ------------------------------------------------------------- resources
  server.registerResource('library-status', 'alpenstudio://library/status', { title: 'Bibliotheksstatus', mimeType: 'application/json' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(engine.status(), null, 2) }] }));
  server.registerResource('projects', 'alpenstudio://projects', { title: 'Projekte', mimeType: 'application/json' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(engine.isOpen ? engine.listProjects() : [], null, 2) }] }));
  server.registerResource('widget-schema', 'alpenstudio://widgets/schema', { title: 'Widget-JSON-Schema', mimeType: 'application/schema+json' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/schema+json', text: JSON.stringify(WIDGET_JSON_SCHEMA, null, 2) }] }));
  return server;
}

function deepMerge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)
      ? deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>) : v;
  }
  return out;
}

/** Tool names and their permission level (documentation + UI). */
export const MCP_TOOL_LEVELS: Record<string, 'read' | 'write' | 'render'> = {
  library_status: 'read', list_media: 'read', list_skidays: 'read', list_projects: 'read', get_project_status: 'read', list_telemetry_sources: 'read',
  get_track: 'read', get_metric_summary: 'read', list_runs: 'read', list_sequences: 'read', list_widgets: 'read', list_render_jobs: 'read', get_widget_schema: 'read',
  create_skiday: 'write', create_project: 'write', add_media_to_project: 'write', set_telemetry_preference: 'write', estimate_sync: 'write', set_sync_offset: 'write',
  detect_runs: 'write', create_sequence: 'write', create_widget: 'write', update_widget: 'write', configure_map_scene: 'write', queue_render: 'render',
};
