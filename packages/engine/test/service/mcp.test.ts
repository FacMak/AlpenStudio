import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Engine } from '../../src/service/engine.ts';
import { BridgeServer } from '../../src/bridge/http.ts';
import { makeDemoData } from '../../src/service/demo.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'alpenstudio-mcp-'));
process.env.ALPENSTUDIO_CACHE_BASE = path.join(base, '_cache');

type ToolResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };

async function client(port: number, token: string): Promise<Client> {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { 'x-alpenstudio-token': token } } }));
  return c;
}

test('MCP over local HTTP bridge: read, validated write, permissions, render confirmation', async () => {
  const engine = new Engine();
  engine.createLibrary(path.join(base, 'lib'), 'MCP');
  const demo = await makeDemoData(path.join(base, 'demo'), { videos: 1, videoSeconds: 2, width: 320, height: 180 });
  await engine.importPaths([demo.dir]);
  const day = engine.createSkiday({ localDate: demo.localDate });
  const projectId = day.projectIds[0]!;

  const token = 'test-token';
  const ro = new BridgeServer(engine, { port: 47891, token, mcpEnabled: true, allowWrite: false });
  await ro.start();
  try {
    // token required
    const r401 = await fetch('http://127.0.0.1:47891/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r401.status, 401);
    // foreign browser origin rejected
    const r403 = await fetch('http://127.0.0.1:47891/api/status', { headers: { origin: 'https://evil.example' } });
    assert.equal(r403.status, 403);

    const c = await client(47891, token);
    const tools = await c.listTools();
    assert.ok(tools.tools.some((t) => t.name === 'create_widget'));
    const st = (await c.callTool({ name: 'get_project_status', arguments: { projectId } })) as ToolResult;
    assert.ok(!st.isError, st.content[0]?.text);
    assert.equal((st.structuredContent!.project as { id: string }).id, projectId);
    const denied = (await c.callTool({ name: 'create_widget', arguments: { name: 'x', definition: {} } })) as ToolResult;
    assert.equal(denied.isError, true);
    assert.match(denied.content[0]!.text, /deaktiviert/);
    const res = await c.listResources();
    assert.ok(res.resources.some((r) => r.uri === 'alpenstudio://widgets/schema'));
    await c.close();
  } finally { await ro.stop(); }

  const rw = new BridgeServer(engine, { port: 47892, token, mcpEnabled: true, allowWrite: true });
  await rw.start();
  try {
    const c = await client(47892, token);
    const bad = (await c.callTool({ name: 'create_widget', arguments: { projectId, name: 'Kaputt', definition: { version: 1, type: 'digital', layout: { x: 3, y: 0, w: 0.1, h: 0.1, anchor: 'tl' } } } })) as ToolResult;
    assert.equal(bad.isError, true);
    assert.match(bad.content[0]!.text, /layout\.x/);
    const badSchema = (await c.callTool({ name: 'create_widget', arguments: { projectId: 'not-a-uuid', name: 'x', definition: {} } })) as ToolResult;
    assert.equal(badSchema.isError, true);

    const created = (await c.callTool({ name: 'create_widget', arguments: { projectId, name: 'Tacho', definition: { version: 1, type: 'speedometer', layout: { x: 0.05, y: 0.95, w: 0.2, h: 0.3, anchor: 'bl' }, binding: { stream: 'speed', unit: 'km/h' } } } })) as ToolResult;
    assert.ok(!created.isError, created.content[0]?.text);
    const wid = created.structuredContent!.id as string;
    const upd = (await c.callTool({ name: 'update_widget', arguments: { widgetId: wid, definition: { style: { accent: '#FF0000' } } } })) as ToolResult;
    assert.ok(!upd.isError, upd.content[0]?.text);
    assert.equal(((engine.getWidget(wid).definition.style as Record<string, string>).accent), '#FF0000');
    assert.equal((engine.getWidget(wid).definition.binding as Record<string, string>).stream, 'speed');

    const noConfirm = (await c.callTool({ name: 'queue_render', arguments: { projectId, kind: 'widget-alpha', confirm: false } })) as ToolResult;
    assert.equal(noConfirm.isError, true);
    assert.match(noConfirm.content[0]!.text, /confirm/);
    assert.ok(engine.libraryEvents().some((e) => e.kind === 'mcp.create_widget'));
    await c.close();
  } finally { await rw.stop(); }
  engine.closeLibrary();
});
