// Bundles Electron main + preload (CJS) and the MCP stdio entry (ESM) with esbuild.
import { build } from 'esbuild';
import fs from 'node:fs';

const common = { bundle: true, platform: 'node', target: 'node24', sourcemap: 'linked', logLevel: 'warning', external: ['electron', '@napi-rs/canvas', 'quickjs-emscripten', 'quickjs-emscripten-core', '@jitl/*'] };
fs.rmSync('dist/main', { recursive: true, force: true });
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.cjs', format: 'cjs' });
await build({ ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload/preload.cjs', format: 'cjs' });
await build({ ...common, entryPoints: ['../../packages/engine/src/mcp/stdio.ts'], outfile: 'dist/mcp/alpenstudio-mcp.mjs', format: 'esm',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
console.log('main/preload/mcp built');
