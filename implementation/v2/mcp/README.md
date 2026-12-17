# Governance v2 Minimal MCP Gateway (`GOV-P1-3`)

Zero-dependency stdio JSON-RPC 2.0 MCP server for Governance v2, reusing `implementation/v2/core`:

- `src/mcp-gateway.js`: Implements the 9 allowlisted MCP tools (8 read-only + 1 write-only `submit_task_inbox`), strict input validation, path-jailed `<= 128 KB` file reading, `<= 200` item list bounds, `25s` default / `30s` maximum tool timeout (`TOOL_TIMEOUT`), and metadata-only `mcp_tool_invoked` audit logging.
- `src/mcp-stdio-server.js`: Stdio entrypoint compatible with `tunnel-client-runtime.exe run --mcp.command "node <canonical-path>\implementation\v2\mcp\src\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit`. Reserves `stdout` strictly for JSON-RPC 2.0 responses; writes diagnostics to `stderr`.

## Run Tests
```powershell
node --test implementation/v2/mcp/test/mcp-gateway.test.js
```
