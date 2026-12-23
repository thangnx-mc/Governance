# Governance v2 Minimal MCP Gateway (`GOV-P1-3` / `GOV-P1-3-R1` / `GOV-P1-3-R2` / `GOV-P1-3-R3`)

Zero-dependency stdio JSON-RPC 2.0 MCP server for Governance v2, reusing `implementation/v2/core`:

- `src/mcp-gateway.js`: Implements the 9 allowlisted MCP tools (8 read-only + 1 write-only `submit_task_inbox`), strict input validation, path-jailed `<= 128 KB` file reading, bounded directory traversal (`DEFAULT_MAX_TRAVERSAL_DIRS = 100`, `DEFAULT_MAX_TRAVERSAL_ENTRIES = 2000` with strict `entriesScanned <= maxEntries` accounting and no uncounted lookahead, `<= 200` items, conservative `truncated: true` on exact budget exhaustion, `inspectPathExistence()` top-level root checks distinguishing missing optional roots from `SCAN_INCOMPLETE` + `scanErrors` bounded to `MAX_SCAN_ERRORS = 20` relative paths only, and intentional exclusion of `DANGLING_SYMLINK_BLOCKED` without leaking targets), aggregate `list_tasks` limit (`tasks.length + inbox.length <= limit`), `25s` default / `30s` maximum response deadline via `Promise.race()` with cooperative `AbortSignal` (`TOOL_TIMEOUT`; synchronous `fs` syscalls cannot be preempted mid-syscall), and metadata-only `mcp_tool_invoked` audit logging.
- `src/mcp-stdio-server.js`: Stdio entrypoint compatible with `tunnel-client-runtime.exe run --mcp.command "node <canonical-path>\implementation\v2\mcp\src\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit`. Reserves `stdout` strictly for JSON-RPC 2.0 responses; writes diagnostics to `stderr`.
- `src/mcp-http-server.js` (`GOV-P1-4`): Loopback Streamable HTTP (`127.0.0.1:<port>/mcp`) supporting `2025-03-26`, `2025-06-18`, & `2025-11-25` (rejects legacy `2024-11-05` HTTP+SSE), OAuth 2.1 + PKCE (`S256`) with mandatory `gov_oauth_sid` consent cookie equality + DPAPI + `CurrentUser + SYSTEM` ACLs (`src/oauth-store.js`), server-side `Origin`/`Host` DNS-rebinding & Fetch Metadata guard (`src/origin-guard.js`, distinguishing definite browser headers `Sec-Fetch-Site`/`Sec-Fetch-Dest`/`Sec-Fetch-User` from authenticated server-to-server `Sec-Fetch-Mode: cors`), scope separation (`mcp:read` vs `mcp:inbox:write`), multi-dimensional atomic `mcp-health.json` writer/reader with stale detection (`src/mcp-health.js`), persistent exponential-backoff HTTPS tunnel supervisor (`src/https-tunnel-supervisor.js`), live probe watchdog with zombie-tunnel restart (`src/mcp-watchdog.js`), detached single-instance service runner with DPAPI tunnel-token store (`src/mcp-service-runner.js`), and Windows Scheduled Task installer (`packaging/install-mcp-service.ps1`).

- `src/local-agent-client.js` (`GOV-MCP-FREE-CLOUD-MIGRATION-01` / `REMEDIATION-02`): Outbound-only HTTPS Windows Local Agent integrated into `src/mcp-service-runner.js`, with DPAPI + `Owner + SYSTEM` ACL token protection, adaptive polling (`3s–30s`), scheduled metadata/cloud-inbox sync, and `5` allowlisted read-only tools. See [`../mcp-cloud/README.md`](../mcp-cloud/README.md) for the Cloudflare Workers Free + D1 Free (`$0/month`) cloud server.

## Run Tests
```powershell
node --test implementation/v2/mcp/test/mcp-gateway.test.js
node --test implementation/v2/mcp/test/mcp-http-adapter.test.js
node --test implementation/v2/mcp/test/mcp-always-on.test.js
node --test implementation/v2/mcp/test/local-agent-client.test.js
node --test implementation/v2/mcp/test/local-agent-service-integration.test.js
```
