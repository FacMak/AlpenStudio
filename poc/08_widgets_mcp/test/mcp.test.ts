/** MCP end-to-end: SDK Client over stdio (spawned server) and Streamable HTTP (in-process), temp library. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createLibrary, openLibrary } from '../../../packages/engine/src/library/library.ts';
import { TelemyraStore, seedDemo } from '../src/mcp/store.ts';
import { serveHttp } from '../src/mcp/server.ts';

const MAIN = path.resolve(import.meta.dirname, '../src/mcp/main.ts');
type R = { content: { type: string; text: string }[]; isError?: boolean };
const body = (r: unknown) => JSON.parse((r as R).content[0]!.text);

function tempLibrary(): { root: string; projectId: string } {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tlmy-mcp-')), 'Test.library');
  createLibrary(root, 'MCP test');
  const lib = openLibrary(root, { noCache: true });
  const { projectId } = seedDemo(lib);
  lib.close();
  return { root, projectId };
}

const GAUGE = { schemaVersion: 1, name: 'MCP Speed', type: 'speed_gauge', binding: { stream: 'speed', unit: 'km/h' }, layout: { anchor: 'bottom-left', x: 0, y: 1, size: 0.3 } };

async function exercise(client: Client, projectId: string, write: boolean) {
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  const projects = body(await client.callTool({ name: 'list_projects', arguments: {} }));
  assert.equal(projects[0].id, projectId);
  const status = body(await client.callTool({ name: 'get_project_status', arguments: { projectId } }));
  assert.equal(status.runs, 1);
  assert.equal(status.telemetrySources, 2);
  const res = await client.readResource({ uri: `telemyra://project/${projectId}/telemetry` });
  const tel = JSON.parse((res.contents[0] as { text: string }).text);
  assert.ok(tel.some((s: { channel: string; quality: string }) => s.channel === 'hr' && s.quality === 'fallback'));
  if (!write) {
    assert.ok(!tools.includes('create_widget'), 'write tools hidden in read mode');
    const r = await client.callTool({ name: 'create_widget', arguments: { projectId, widget: GAUGE } }).catch((e: Error) => ({ isError: true, content: [{ type: 'text', text: e.message }] }));
    assert.equal((r as R).isError, true);
    return { tools };
  }
  // create (valid)
  const created = body(await client.callTool({ name: 'create_widget', arguments: { projectId, widget: GAUGE } }));
  assert.equal(created.ok, true);
  const id = created.widgetId as string;
  assert.equal(created.widget.props.max, 100, 'defaults applied');
  // create (invalid) -> rejected by protocol-layer zod schema
  const bad = (await client.callTool({ name: 'create_widget', arguments: { projectId, widget: { ...GAUGE, layout: { anchor: 'middle', x: 3, y: 1, size: 0.3 } } } })) as R;
  assert.equal(bad.isError, true);
  // update (valid merge patch)
  const upd = body(await client.callTool({ name: 'update_widget', arguments: { widgetId: id, patch: { style: { accent: '#00ff00' }, layout: { size: 0.25, portrait: { y: 0.8 } } } } }));
  assert.equal(upd.widget.style.accent, '#00ff00');
  assert.equal(upd.widget.layout.size, 0.25);
  // update (invalid) -> rejected, nothing written
  const badUpd = (await client.callTool({ name: 'update_widget', arguments: { widgetId: id, patch: { style: { accent: 'green' }, type: 'nope' } } })) as R;
  assert.equal(badUpd.isError, true);
  const after = body(await client.callTool({ name: 'list_widgets', arguments: { projectId } }));
  assert.equal(after.length, 1);
  // queue_render needs confirmation
  const preset = { width: 3840, height: 2160, fpsNum: 120, output: 'prores4444', alpha: true };
  const noConfirm = (await client.callTool({ name: 'queue_render', arguments: { projectId, preset } })) as R;
  assert.equal(noConfirm.isError, true);
  const queued = body(await client.callTool({ name: 'queue_render', arguments: { projectId, preset, confirm: true } }));
  assert.equal(queued.status, 'queued');
  return { tools, widgetId: id, badCreate: bad.content[0]!.text.slice(0, 200), badUpdate: badUpd.content[0]!.text.slice(0, 200) };
}

test('MCP over stdio (write mode): read status, create+update widget validated, reject invalid, audit', async () => {
  const { root, projectId } = tempLibrary();
  const transport = new StdioClientTransport({ command: process.execPath, args: [MAIN, '--library', root, '--transport', 'stdio', '--mode', 'write'], stderr: 'pipe' });
  const client = new Client({ name: 'poc8-test-stdio', version: '1.0.0' });
  const t0 = performance.now();
  await client.connect(transport);
  const connectMs = performance.now() - t0;
  const r = await exercise(client, projectId, true);
  await client.close();
  await new Promise((res) => setTimeout(res, 300));
  // audit log written to the library
  const lib = openLibrary(root, { noCache: true });
  const audit = new TelemyraStore(lib).auditLog();
  lib.close();
  const kinds = audit.map((a) => a.kind);
  assert.ok(kinds.includes('mcp.create_widget') && kinds.includes('mcp.update_widget') && kinds.includes('mcp.queue_render') && kinds.includes('mcp.rejected'));
  assert.ok(audit.every((a) => String(a.details.actor).startsWith('mcp:poc8-test-stdio')));
  console.log(JSON.stringify({ stdio: { connectMs: Math.round(connectMs), tools: r.tools, audit: kinds, badCreate: r.badCreate, badUpdate: r.badUpdate } }));
});

test('MCP over Streamable HTTP 127.0.0.1 (write + read-only + token + disabled)', async () => {
  const { root, projectId } = tempLibrary();
  const lib = openLibrary(root, { noCache: true });
  const store = new TelemyraStore(lib);
  const h = await serveHttp(store, { mode: 'write', token: 'secret-token' });
  try {
    assert.match(h.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    // no token -> 401
    const unauth = await fetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
    assert.equal(unauth.status, 401);
    const client = new Client({ name: 'poc8-test-http', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(h.url), { requestInit: { headers: { authorization: 'Bearer secret-token' } } }));
    await exercise(client, projectId, true);
    await client.close();
    // DNS-rebinding protection: foreign Host header rejected
    const port = new URL(h.url).port;
    const rebinding = await new Promise<number>((resolve) => {
      const req = (require_http()).request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { host: `evil.example:${port}`, authorization: 'Bearer secret-token', 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, (res: { statusCode: number; resume: () => void }) => { res.resume(); resolve(res.statusCode); });
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }));
    });
    assert.equal(rebinding, 403);
  } finally { await h.close(); }
  // read-only mode
  const ro = await serveHttp(store, { mode: 'read' });
  try {
    const client = new Client({ name: 'poc8-test-ro', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(ro.url)));
    await exercise(client, projectId, false);
    await client.close();
  } finally { await ro.close(); lib.close(); }
  await assert.rejects(serveHttp(store, { mode: 'off' }), /disabled/);
});

import { createRequire } from 'node:module';
function require_http() { return createRequire(import.meta.url)('node:http'); }
