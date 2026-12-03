@echo off
rem Telemyra MCP server (stdio). Relays to the running Telemyra app or opens the last library.
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\Telemyra.exe" "%~dp0mcp\telemyra-mcp.mjs" %*
