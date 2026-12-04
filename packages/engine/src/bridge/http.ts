/**
 * Local bridge server (127.0.0.1 only): MCP over Streamable HTTP + REST API for host integrations
 * (After Effects CEP panel, DaVinci Resolve Workflow Integration / scripts).
 *
 * Security: bound to loopback; requests with a non-local Host or a browser Origin are rejected
 * (DNS-rebinding / CSRF); mutating endpoints and MCP require the per-machine token
 * (header x-alpenstudio-token) stored in the app settings, which host plugins read locally.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Engine } from '../service/engine.ts';
import { createAlpenStudioMcpServer } from '../mcp/server.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { providerFor } from '../render/widgetRender.ts';
import { speedSeries, makeFusionSpeedTitle } from '../hosts/fusionTitle.ts';

/** Per-user Resolve Fusion title folder (Edit page → Effects → Titles → AlpenStudio). */
export function resolveTitleDir(): string {
  const base = process.platform === 'win32' ? (process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'))
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.local', 'share');
  // macOS ohne „Support“-Zwischenordner (~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/…)
  return process.platform === 'linux' ? path.join(base, 'DaVinciResolve', 'Fusion', 'Templates', 'Edit', 'Titles', 'AlpenStudio')
    : process.platform === 'darwin' ? path.join(base, 'Blackmagic Design', 'DaVinci Resolve', 'Fusion', 'Templates', 'Edit', 'Titles', 'AlpenStudio')
    : path.join(base, 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'Fusion', 'Templates', 'Edit', 'Titles', 'AlpenStudio');
}

export function installResolveSpeedTitle(engine: Engine, o: { projectId: string; startUtcMs: number; endUtcMs: number; name?: string; unit?: 'km/h' | 'mph' | 'm/s'; label?: string }): { file: string; name: string; samples: number; missing: number } {
  const name = (o.name ?? 'AlpenStudio Speed').replace(/[<>:"/\\|?*]/g, '_').slice(0, 60);
  const opts = { name, startUtcMs: o.startUtcMs, endUtcMs: o.endUtcMs, unit: o.unit, label: o.label };
  const series = speedSeries(providerFor(engine, o.projectId), opts);
  const dir = resolveTitleDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.setting`);
  fs.writeFileSync(file, makeFusionSpeedTitle(series, opts));
  return { file, name, samples: series.length, missing: series.filter((v) => v < 0).length };
}

export interface BridgeOptions {
  port: number;
  token: string;
  mcpEnabled: boolean;
  allowWrite: boolean;
  version?: string;
  onLog?: (m: string) => void;
}

export interface Handoff {
  token: string;
  host: 'aftereffects' | 'resolve' | 'premiere' | 'other';
  projectId: string | null;
  widgetSetId: string | null;
  widgetIds: string[];
  sceneId: string | null;
  context: Record<string, unknown>;
  status: 'open' | 'rendering' | 'done' | 'cancelled';
  version: number;
  outputPath: string | null;
  jobId: string | null;
  createdUtcMs: number;
  updatedUtcMs: number;
}

const LOCAL_HOSTS = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

export class BridgeServer extends EventEmitter {
  private srv: http.Server | null = null;
  readonly handoffs = new Map<string, Handoff>();
  /** host plugins that talked to the bridge (x-alpenstudio-client header) */
  readonly clients = new Map<string, { lastSeenUtcMs: number; authed: boolean }>();
  private engine: Engine;
  private o: BridgeOptions;
  constructor(engine: Engine, o: BridgeOptions) { super(); this.engine = engine; this.o = o; }

  status() {
    return { running: this.srv !== null, port: this.o.port, clients: Object.fromEntries(this.clients), mcp: this.o.mcpEnabled, allowWrite: this.o.allowWrite, handoffs: [...this.handoffs.values()].filter((h) => h.status !== 'done' && h.status !== 'cancelled').length };
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => { void this.handle(req, res); });
      srv.once('error', reject);
      srv.listen(this.o.port, '127.0.0.1', () => { this.srv = srv; this.o.onLog?.(`Bridge läuft auf http://127.0.0.1:${this.o.port}`); resolve(); });
    });
  }

  stop(): Promise<void> {
    return new Promise((r) => { if (!this.srv) return r(); this.srv.close(() => r()); this.srv.closeAllConnections?.(); this.srv = null; });
  }

  private send(res: http.ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  private async body(req: http.IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > 4 << 20) throw new Error('body too large'); chunks.push(c as Buffer); }
    const s = Buffer.concat(chunks).toString('utf8');
    return s ? JSON.parse(s) : {};
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      if (!LOCAL_HOSTS.test(req.headers.host ?? '')) return this.send(res, 403, { error: 'host not allowed' });
      const origin = req.headers.origin;
      // CEP panels send file:// or null origins; browsers on websites send http(s) origins → reject those
      if (origin && origin !== 'null' && !/^file:/.test(origin) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return this.send(res, 403, { error: 'origin not allowed' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.o.port}`);
      // x-telemyra-*: Plugins aus der Zeit vor der Umbenennung (03.12.2026), bis sie neu installiert sind
      const authed = (req.headers['x-alpenstudio-token'] ?? req.headers['x-telemyra-token']) === this.o.token;
      const client = String(req.headers['x-alpenstudio-client'] ?? req.headers['x-telemyra-client'] ?? '').slice(0, 40);
      if (client && /^[a-z0-9-]+$/.test(client)) this.clients.set(client, { lastSeenUtcMs: Date.now(), authed });

      if (url.pathname === '/api/status' && req.method === 'GET') {
        return this.send(res, 200, { app: 'alpenstudio', version: this.o.version ?? '0.1.0', mcp: this.o.mcpEnabled, library: this.engine.status(), clients: Object.fromEntries(this.clients) });
      }

      if (url.pathname === '/mcp') {
        if (!this.o.mcpEnabled) return this.send(res, 403, { error: 'MCP deaktiviert' });
        if (!authed) return this.send(res, 401, { error: 'token required (x-alpenstudio-token)' });
        if (req.method !== 'POST') return this.send(res, 405, { error: 'stateless MCP endpoint: POST only' });
        const body = await this.body(req);
        const server = createAlpenStudioMcpServer(this.engine, { allowWrite: this.o.allowWrite, version: this.o.version, onAudit: (t) => this.o.onLog?.(`MCP: ${t}`) });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => { void transport.close(); void server.close(); });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }

      if (!authed) return this.send(res, 401, { error: 'token required (x-alpenstudio-token)' });
      if (!this.engine.isOpen) return this.send(res, 409, { error: 'Keine Bibliothek geöffnet' });
      const parts = url.pathname.split('/').filter(Boolean); // api, …

      if (req.method === 'GET' && url.pathname === '/api/projects') {
        return this.send(res, 200, this.engine.listProjects().map((p) => ({ id: p.id, name: p.name, skidayId: p.skidayId, media: p.mediaIds.length })));
      }
      if (req.method === 'GET' && parts[1] === 'projects' && parts[3] === 'widgets') {
        return this.send(res, 200, { widgets: this.engine.listWidgets(parts[2]!), sets: this.engine.listWidgetSets(parts[2]!) });
      }
      if (req.method === 'GET' && parts[1] === 'projects' && parts[3] === 'runs') {
        return this.send(res, 200, this.engine.listRuns(parts[2]!));
      }
      if (req.method === 'GET' && parts[1] === 'render-jobs' && parts[2]) {
        const j = this.engine.getRenderJob(parts[2]);
        return this.send(res, 200, { ...j, outputPath: j.status === 'done' ? j.outputName : null });
      }
      if (req.method === 'POST' && url.pathname === '/api/render') {
        const b = (await this.body(req)) as Record<string, unknown>;
        if (typeof b.projectId !== 'string') return this.send(res, 400, { error: 'projectId fehlt' });
        const { projectId, sequenceId, ...preset } = b;
        const job = this.engine.queueRender({ projectId: projectId as string, sequenceId: (sequenceId as string | undefined) ?? null, preset: { ...preset, source: 'host' } });
        return this.send(res, 202, job);
      }
      if (req.method === 'POST' && url.pathname === '/api/handoff') {
        const b = (await this.body(req)) as Record<string, unknown>;
        const h: Handoff = {
          token: randomUUID(), host: (b.host as Handoff['host']) ?? 'other', projectId: (b.projectId as string) ?? null,
          widgetSetId: (b.widgetSetId as string) ?? null, widgetIds: (b.widgetIds as string[]) ?? [], sceneId: (b.sceneId as string) ?? null,
          context: (b.context as Record<string, unknown>) ?? {}, status: 'open', version: 0, outputPath: (b.outputPath as string) ?? null, jobId: null,
          createdUtcMs: Date.now(), updatedUtcMs: Date.now(),
        };
        this.handoffs.set(h.token, h);
        this.engine.audit('handoff.open', { host: h.host, projectId: h.projectId });
        this.emit('handoff', h);
        return this.send(res, 201, h);
      }
      if (req.method === 'GET' && parts[1] === 'handoff' && parts[2]) {
        const h = this.handoffs.get(parts[2]);
        if (!h) return this.send(res, 404, { error: 'unbekannter Handoff' });
        if (h.jobId) {
          const j = this.engine.getRenderJob(h.jobId);
          if (j.status === 'done' && h.status === 'rendering') { h.status = 'done'; h.outputPath = j.outputName; h.version++; h.updatedUtcMs = Date.now(); }
          if (j.status === 'failed') { h.status = 'open'; h.context.error = j.error; }
        }
        return this.send(res, 200, h);
      }
      if (req.method === 'POST' && parts[1] === 'handoff' && parts[3] === 'cancel') {
        const h = this.handoffs.get(parts[2]!);
        if (h) { h.status = 'cancelled'; h.updatedUtcMs = Date.now(); }
        return this.send(res, 200, h ?? {});
      }
      if (req.method === 'POST' && url.pathname === '/api/resolve-title') {
        const b = (await this.body(req)) as { projectId?: string; startUtcMs?: number; endUtcMs?: number; name?: string; unit?: 'km/h'; label?: string };
        if (!b.projectId || !Number.isFinite(b.startUtcMs) || !Number.isFinite(b.endUtcMs) || b.endUtcMs! <= b.startUtcMs! || b.endUtcMs! - b.startUtcMs! > 4 * 3600_000) return this.send(res, 400, { error: 'projectId, startUtcMs < endUtcMs (max. 4 h) erforderlich' });
        const r = installResolveSpeedTitle(this.engine, b as Required<typeof b>);
        this.engine.audit('resolve.title', { name: r.name, samples: r.samples });
        return this.send(res, 201, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/handoffs') {
        return this.send(res, 200, [...this.handoffs.values()].sort((a, b) => b.createdUtcMs - a.createdUtcMs));
      }
      if (req.method === 'POST' && parts[1] === 'handoff' && parts[3] === 'complete') {
        const b = (await this.body(req)) as Record<string, unknown>;
        return this.send(res, 202, this.completeHandoff(parts[2]!, Object.keys(b).length ? b : undefined));
      }
      return this.send(res, 404, { error: 'not found' });
    } catch (e) {
      if (!res.headersSent) this.send(res, 500, { error: (e as Error).message });
    }
  }

  /** Called by the app when the user finishes editing a handoff: render + return to host. */
  completeHandoff(token: string, preset?: Record<string, unknown>): Handoff {
    const h = this.handoffs.get(token);
    if (!h || !h.projectId) throw new Error('Handoff unbekannt oder ohne Projekt');
    if (h.status === 'rendering') return h;
    const c = h.context as { startUtcMs?: number; endUtcMs?: number; durationMs?: number; width?: number; height?: number; fpsNum?: number; fpsDen?: number };
    const start = Number(c.startUtcMs);
    if (!preset && !Number.isFinite(start)) throw new Error('Handoff ohne Zeitbereich – Preset angeben');
    // Default: re-render the same overlay with the host's frame geometry and time range (current widget state).
    const p = preset ?? {
      kind: 'widget-alpha', widgetIds: h.widgetIds.length ? h.widgetIds : undefined, widgetSetId: h.widgetSetId ?? undefined,
      startUtcMs: start, endUtcMs: Number.isFinite(Number(c.endUtcMs)) ? Number(c.endUtcMs) : start + (c.durationMs ?? 10_000),
      width: c.width ?? 1920, height: c.height ?? 1080, fpsNum: c.fpsNum ?? 30, fpsDen: c.fpsDen ?? 1, format: 'prores4444',
    };
    const job = this.engine.queueRender({ projectId: h.projectId, sequenceId: null, preset: { ...p, source: 'host-handoff' } });
    h.jobId = job.id;
    h.status = 'rendering';
    h.updatedUtcMs = Date.now();
    return h;
  }
}
