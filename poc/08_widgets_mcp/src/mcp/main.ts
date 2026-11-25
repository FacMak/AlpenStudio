/**
 * CLI entry: node src/mcp/main.ts --library <dir> [--transport stdio|http] [--port 47830] [--mode read|write|off]
 *   env TELEMYRA_MCP_MODE, TELEMYRA_MCP_TOKEN (HTTP bearer). stdout is reserved for JSON-RPC in stdio mode.
 */
import { openLibrary } from '../../../../packages/engine/src/library/library.ts';
import { TelemyraStore } from './store.ts';
import { serveHttp, serveStdio, type McpMode } from './server.ts';

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const root = arg('--library');
const mode = (arg('--mode') ?? process.env.TELEMYRA_MCP_MODE ?? 'read') as McpMode;
const transport = arg('--transport', 'stdio');
if (mode === 'off') { console.error('telemyra-mcp: MCP interface is disabled in settings (mode=off)'); process.exit(3); }
if (!root) { console.error('telemyra-mcp: --library <dir> required'); process.exit(2); }

const lib = openLibrary(root, { readOnly: mode === 'read' ? 'auto' : false, noCache: true });
const store = new TelemyraStore(lib);
const shutdown = () => { try { lib.close(); } finally { process.exit(0); } };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', () => { if (transport === 'stdio') shutdown(); });

if (transport === 'http') {
  const h = await serveHttp(store, { mode, token: process.env.TELEMYRA_MCP_TOKEN }, Number(arg('--port', '47830')));
  console.error(`telemyra-mcp listening on ${h.url} (mode=${mode})`);
} else {
  await serveStdio(store, { mode });
  console.error(`telemyra-mcp on stdio (mode=${mode}, library=${lib.id})`);
}
