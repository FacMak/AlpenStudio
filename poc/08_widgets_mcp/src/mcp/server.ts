/**
 * Telemyra MCP server (PoC 8) – @modelcontextprotocol/sdk 1.x, transports: stdio + Streamable HTTP (127.0.0.1).
 *
 * Permission levels (settings): 'off' (server refuses to start) | 'read' (only read tools/resources registered)
 * | 'write' (adds create/update/queue tools). Writes: zod-validated at the protocol layer AND re-validated in the
 * store; audited in library_event ('mcp.*'); queue_render additionally needs explicit confirm=true.
 * No tool can delete or modify original media (non-destructive by construction: no such tool exists).
 */
import http from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { WidgetDef, widgetJsonSchema } from '../widget/schema.ts';
import type { TelemyraStore } from './store.ts';

export type McpMode = 'off' | 'read' | 'write';
export interface McpSettings { mode: McpMode; /** optional bearer token for HTTP */ token?: string }

const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (errors: string[]) => ({ isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, errors }, null, 2) }] });

export function createTelemyraMcpServer(store: TelemyraStore, settings: McpSettings): McpServer {
  if (settings.mode === 'off') throw new Error('MCP interface disabled in settings');
  const server = new McpServer({ name: 'telemyra', version: '0.1.0-poc8' }, { capabilities: { logging: {} }, instructions: 'Telemyra production engine. Read project/telemetry/widget state; write tools validate against the Telemyra widget schema (see resource telemyra://schema/widget). Original media are never modified.' });
  const actor = () => `mcp:${server.server.getClientVersion()?.name ?? 'unknown'}`;
  const writable = settings.mode === 'write';

  // ------------------------------------------------------------- resources
  server.registerResource('projects', 'telemyra://projects', { title: 'Projects', mimeType: 'application/json' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(store.listProjects(), null, 2) }] }));
  server.registerResource('project-status', new ResourceTemplate('telemyra://project/{projectId}/status', { list: async () => ({ resources: store.listProjects().map((p) => ({ uri: `telemyra://project/${p.id}/status`, name: `${p.name} – status` })) }) }),
    { title: 'Project status', mimeType: 'application/json' },
    async (uri, { projectId }) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(store.projectStatus(String(projectId)) ?? { error: 'not found' }, null, 2) }] }));
  server.registerResource('telemetry-summary', new ResourceTemplate('telemyra://project/{projectId}/telemetry', { list: undefined }),
    { title: 'Telemetry metrics summary', mimeType: 'application/json' },
    async (uri, { projectId }) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(store.telemetrySummary(String(projectId)), null, 2) }] }));
  server.registerResource('widgets', new ResourceTemplate('telemyra://project/{projectId}/widgets', { list: undefined }),
    { title: 'Widgets of a project', mimeType: 'application/json' },
    async (uri, { projectId }) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(store.listWidgets(String(projectId)), null, 2) }] }));
  server.registerResource('widget-schema', 'telemyra://schema/widget', { title: 'Widget JSON Schema v1', mimeType: 'application/schema+json' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/schema+json', text: JSON.stringify(widgetJsonSchema()) }] }));

  // ------------------------------------------------------------- read tools
  const ro = { readOnlyHint: true, openWorldHint: false };
  server.registerTool('list_projects', { title: 'List projects', description: 'List all Telemyra projects (ski days).', annotations: ro }, async () => json(store.listProjects()));
  server.registerTool('get_project_status', { title: 'Project status', description: 'Media/run/telemetry/sync/widget/render counts of a project.', inputSchema: { projectId: z.string().min(1).max(64) }, annotations: ro },
    async ({ projectId }) => { const s = store.projectStatus(projectId); return s ? json(s) : fail([`project ${projectId} not found`]); });
  server.registerTool('get_telemetry_summary', { title: 'Telemetry summary', description: 'Telemetry streams per channel with quality (measured/fallback/...) and stats.', inputSchema: { projectId: z.string().min(1).max(64) }, annotations: ro },
    async ({ projectId }) => json(store.telemetrySummary(projectId)));
  server.registerTool('list_widgets', { title: 'List widgets', description: 'Widgets of a project (or all).', inputSchema: { projectId: z.string().max(64).optional() }, annotations: ro },
    async ({ projectId }) => json(store.listWidgets(projectId).map((w) => ({ id: w.id, name: w.name, type: w.type, layout: w.definition.layout, binding: w.definition.binding }))));
  server.registerTool('get_render_queue', { title: 'Render queue', description: 'Queued/running/finished render jobs.', annotations: ro }, async () => json(store.renderQueue()));

  // ------------------------------------------------------------- write tools (only in 'write' mode)
  if (writable) {
    server.registerTool('create_widget', {
      title: 'Create widget',
      description: 'Create a widget in a project. `widget` must follow the Telemyra widget schema v1 (resource telemyra://schema/widget): layout uses normalized anchors (x,y 0..1 in safe area, size relative to the short frame edge), animations in seconds.',
      inputSchema: { projectId: z.string().min(1).max(64), widget: WidgetDef },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async ({ projectId, widget }) => {
      const r = store.createWidget(projectId, widget, actor());
      if (!r.ok) { store.audit('mcp.rejected', actor(), { tool: 'create_widget', errors: r.errors }); return fail(r.errors); }
      return json({ ok: true, widgetId: r.widget.id, widget: r.widget.definition });
    });
    server.registerTool('update_widget', {
      title: 'Update widget',
      description: 'Modify a widget with a JSON merge patch (e.g. {"style":{"accent":"#00ff00"},"layout":{"size":0.3}}). The merged widget is re-validated; invalid results are rejected and nothing is written.',
      inputSchema: { widgetId: z.string().min(1).max(64), patch: z.record(z.string(), z.unknown()) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ widgetId, patch }) => {
      const r = store.updateWidget(widgetId, patch, actor());
      if (!r.ok) { store.audit('mcp.rejected', actor(), { tool: 'update_widget', widgetId, errors: r.errors }); return fail(r.errors); }
      return json({ ok: true, widget: r.widget.definition });
    });
    server.registerTool('queue_render', {
      title: 'Queue render job',
      description: 'Queue a final render. Pauses local AI while running. Requires confirm=true, which the agent may only set after the USER explicitly confirmed.',
      inputSchema: {
        projectId: z.string().min(1).max(64),
        preset: z.strictObject({ width: z.int().min(64).max(8192), height: z.int().min(64).max(8192), fpsNum: z.int().min(1).max(240000), fpsDen: z.int().min(1).max(1001).default(1), output: z.enum(['h265', 'prores4444', 'dnxhr444', 'png_seq']), alpha: z.boolean().default(false) }),
        confirm: z.boolean().default(false),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async ({ projectId, preset, confirm }) => {
      if (confirm !== true) { store.audit('mcp.rejected', actor(), { tool: 'queue_render', reason: 'no confirmation' }); return fail(['queue_render requires confirm=true after explicit user confirmation']); }
      const r = store.queueRender(projectId, preset, actor());
      return r.ok ? json(r) : fail(r.errors);
    });
  }
  return server;
}

export async function serveStdio(store: TelemyraStore, settings: McpSettings): Promise<McpServer> {
  const server = createTelemyraMcpServer(store, settings);
  await server.connect(new StdioServerTransport());
  return server;
}

/** Streamable HTTP on 127.0.0.1 only; stateful sessions; DNS-rebinding protection; optional bearer token. */
export async function serveHttp(store: TelemyraStore, settings: McpSettings, port = 0): Promise<{ url: string; close: () => Promise<void> }> {
  if (settings.mode === 'off') throw new Error('MCP interface disabled in settings');
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const tokenOk = (h: string | undefined) => {
    if (!settings.token) return true;
    const a = Buffer.from(h ?? ''), b = Buffer.from(`Bearer ${settings.token}`);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  let actualPort = port;
  const srv = http.createServer(async (req, res) => {
    try {
      if (!req.url?.startsWith('/mcp')) { res.writeHead(404).end(); return; }
      if (!tokenOk(req.headers.authorization)) { res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' })); return; }
      const sid = req.headers['mcp-session-id'] as string | undefined;
      let body: unknown;
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) { size += (c as Buffer).length; if (size > 4 * 1024 * 1024) { res.writeHead(413).end(); return; } chunks.push(c as Buffer); }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
      }
      let transport = sid ? sessions.get(sid) : undefined;
      if (!transport) {
        if (req.method !== 'POST' || !isInitializeRequest(body)) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'no valid session' }, id: null })); return; }
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableDnsRebindingProtection: true,
          allowedHosts: [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`],
          onsessioninitialized: (id) => { sessions.set(id, transport!); },
        });
        transport.onclose = () => { if (transport!.sessionId) sessions.delete(transport!.sessionId); };
        await createTelemyraMcpServer(store, settings).connect(transport);
      }
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (e as Error).message }));
    }
  });
  await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));
  actualPort = (srv.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${actualPort}/mcp`,
    close: async () => { for (const t of sessions.values()) await t.close(); srv.closeAllConnections(); await new Promise((r) => srv.close(() => r(null))); },
  };
}
