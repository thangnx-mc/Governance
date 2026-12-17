# Governance v2 Minimal MCP Gateway (`GOV-P1-3` / `GOV-P1-3-R1`)

Zero-dependency stdio JSON-RPC 2.0 MCP server for Governance v2, reusing `implementation/v2/core`:

- `src/mcp-gateway.js`: Implements the 9 allowlisted MCP tools (8 read-only + 1 write-only `submit_task_inbox`), strict input validation, path-jailed `<= 128 KB` file reading, bounded directory traversal (`DEFAULT_MAX_TRAVERSAL_DIRS = 100`, `DEFAULT_MAX_TRAVERSAL_ENTRIES = 2000`, `<= 200` items with explicit `truncated` / `truncationReason` metadata), aggregate `list_tasks` limit (`tasks.length + inbox.length <= limit`), `25s` default / `30s` maximum response deadline via `Promise.race()` with cooperative `AbortSignal` (`TOOL_TIMEOUT`; synchronous `fs` syscalls cannot be preempted mid-syscall), and metadata-only `mcp_tool_invoked` audit logging.
- `src/mcp-stdio-server.js`: Stdio entrypoint compatible with `tunnel-client-runtime.exe run --mcp.command "node <canonical-path>\implementation\v2\mcp\src\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit`. Reserves `stdout` strictly for JSON-RPC 2.0 responses; writes diagnostics to `stderr`.

## Run Tests
```powershell
node --test implementation/v2/mcp/test/mcp-gateway.test.js
```
