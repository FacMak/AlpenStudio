#!/bin/sh
# AlpenStudio MCP server (stdio), macOS. Relays to the running AlpenStudio app or opens the last library.
# Liegt in AlpenStudio.app/Contents/Resources/; das Programm selbst in Contents/MacOS/.
DIR="$(cd "$(dirname "$0")" && pwd)"
ELECTRON_RUN_AS_NODE=1 exec "$DIR/../MacOS/AlpenStudio" "$DIR/mcp/alpenstudio-mcp.mjs" "$@"
