/**
 * `alpenstudio-mcp` – stdio entry point for MCP clients (Claude Code, local agents).
 *
 *   node stdio.ts [--library <path>] [--allow-write] [--port 47831]
 *
 * 1. If the AlpenStudio app is running, its bridge (127.0.0.1:<port>/mcp) is the single writer: this
 *    process relays JSON-RPC between stdio and the app (stateless Streamable HTTP, JSON responses).
 * 2. Otherwise it opens the library itself (--library or last library from app settings) and serves
 *    MCP directly over stdio. Library locking prevents two writers.
 * Nothing is printed to stdout except protocol messages (logs go to stderr).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Engine } from '../service/engine.ts';
import { createAlpenStudioMcpServer } from './server.ts';

const argv = process.argv.slice(2);
const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
let port = Number(arg('--port') ?? process.env.ALPENSTUDIO_BRIDGE_PORT ?? 0);
const log = (m: string) => process.stderr.write(`[alpenstudio-mcp] ${m}\n`);

async function appBridgeAvailable(): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(800) });
    if (!r.ok) return false;
    const j = (await r.json()) as { app?: string; mcp?: boolean };
    return (j.app === 'alpenstudio' || j.app === 'telemyra') && j.mcp === true;
  } catch { return false; }
}

async function relay(): Promise<void> {
  log(`Relay zur laufenden AlpenStudio-App (127.0.0.1:${port}/mcp)`);
  const token = readToken();
  const rl = readline.createInterface({ input: process.stdin });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { 'x-alpenstudio-token': token } : {}) },
          body: line,
        });
        if (r.status === 202) return;
        const text = await r.text();
        if (text.trim()) process.stdout.write(text.trim() + '\n');
      } catch (e) {
        const msg = JSON.parse(line) as { id?: unknown };
        if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `AlpenStudio-App nicht erreichbar: ${(e as Error).message}` } }) + '\n');
      }
    });
  });
  rl.on('close', () => { void chain.then(() => process.exit(0)); });
}

function appSettings(): Record<string, unknown> {
  const base = process.platform === 'win32' ? process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.config');
  for (const name of ['AlpenStudio', '@alpenstudio/desktop', 'Telemyra', '@telemyra/desktop']) { // alte Namen: vor der Umbenennung (03.12.2026)
    try { return JSON.parse(fs.readFileSync(path.join(base, name, 'settings.json'), 'utf8')); } catch { /* next */ }
  }
  return {};
}

function readToken(): string | null {
  const s = appSettings();
  return (s.bridgeToken as string | undefined) ?? null;
}

async function direct(): Promise<void> {
  const s = appSettings();
  const lib = arg('--library') ?? (s.lastLibrary as string | undefined);
  const engine = new Engine();
  if (lib) {
    try {
      engine.openLibrary(lib, { readOnly: argv.includes('--allow-write') ? 'auto' : true });
      log(`Bibliothek geöffnet: ${lib}${engine.library.readOnly ? ' (nur lesen)' : ''}`);
    } catch (e) { log(`Bibliothek konnte nicht geöffnet werden: ${(e as Error).message}`); }
  } else log('Keine Bibliothek angegeben (--library <Pfad>)');
  const mcp = (s.mcp as { allowWrite?: boolean } | undefined) ?? {};
  const server = createAlpenStudioMcpServer(engine, { allowWrite: argv.includes('--allow-write') || mcp.allowWrite === true });
  await server.connect(new StdioServerTransport());
  const shutdown = () => { try { engine.closeLibrary(); } catch { /* */ } process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('close', shutdown);
}

if (!port) port = Number(appSettings().bridgeActivePort ?? 47831);
if (!argv.includes('--direct') && (await appBridgeAvailable())) await relay();
else await direct();
