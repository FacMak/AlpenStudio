@echo off
rem AlpenStudio MCP server (stdio). Relays to the running AlpenStudio app or opens the last library.
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\AlpenStudio.exe" "%~dp0mcp\alpenstudio-mcp.mjs" %*
