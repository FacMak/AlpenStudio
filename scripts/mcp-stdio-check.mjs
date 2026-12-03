// Verifies the packaged MCP stdio launcher with the official MCP SDK client.
// usage: node scripts/mcp-stdio-check.mjs <path-to-alpenstudio-mcp.cmd> <library-path>
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [cmd, lib] = process.argv.slice(2);
const c = new Client({ name: 'alpenstudio-check', version: '1' });
await c.connect(new StdioClientTransport({ command: 'cmd.exe', args: ['/c', cmd, '--direct', '--library', lib], stderr: 'inherit' }));
const tools = await c.listTools();
const st = await c.callTool({ name: 'library_status', arguments: {} });
const proj = await c.callTool({ name: 'list_projects', arguments: {} });
const denied = await c.callTool({ name: 'create_project', arguments: { name: 'x' } });
console.log(JSON.stringify({ tools: tools.tools.length, status: JSON.parse(st.content[0].text).counts, projects: JSON.parse(proj.content[0].text).length, writeDenied: denied.isError === true }));
await c.close();
