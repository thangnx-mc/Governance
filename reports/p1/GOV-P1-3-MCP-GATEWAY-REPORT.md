# GOV-P1-3 — Minimal MCP Gateway Implementation Report (`GOV-P1-3-R3` Updated)

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**GOV-P1-3 Baseline:** `36c571754999f1dce959f545698e7b266902f9ba` (`origin/main`)  
**GOV-P1-3-R1 Baseline:** `a29a850f442425927f428fa02bbae7b5edda2ac4` (`origin/main`)  
**GOV-P1-3-R2 Baseline:** `02ac45420a50e22be9b4cd74972eae0b06f356a0` (`origin/main`)  
**GOV-P1-3-R3 Baseline:** `449b46495a5b043f9c584c5d19268c2851121374` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Files Created / Modified
- **Created (`implementation/v2/mcp/` — zero external npm dependencies):**
  - `implementation/v2/mcp/src/mcp-gateway.js` — JSON-RPC 2.0 MCP Gateway (`createMcpGateway`) implementing `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, bounded tool timeouts, strict entry-budget directory traversal (`R1.1`/`R2.1`), incomplete-scan & top-level root inspection (`R2.2`/`R3.1`), `DANGLING_SYMLINK_BLOCKED` exclusion (`R3.2`), aggregate `list_tasks` limit (`R1.2`), and the 9 allowlisted tools.
  - `implementation/v2/mcp/src/mcp-stdio-server.js` — Stdio MCP server entrypoint (`startStdioServer`) compatible with `tunnel-client-runtime.exe run --mcp.command ... --mcp.stdio-failure-policy=exit`.
  - `implementation/v2/mcp/test/mcp-gateway.test.js` — 11 automated test cases across 4 `describe` suites covering all 12 required areas plus `R1`, `R2`, and `R3` regressions.
  - `implementation/v2/mcp/README.md` — Module overview and test command.
- **Updated:**
  - `docs/operations/MCP-ACCESS-POLICY.md` — Updated Section 1 status to reflect implemented local Gateway/stdio server vs. pending `GOV-P1-4` tunnel & ChatGPT Web verification (`R1.4`).
  - `docs/architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md` — Clarified Section 5.6 `TOOL_TIMEOUT` semantics (`Promise.race()` deadline, cooperative `AbortSignal`, non-preemptable synchronous syscalls) (`R1.3`).
  - `docs/planning/PHASE-PLAN.md` — Marked `GOV-P1-2` as `APPROVED` and `GOV-P1-3` as `COMPLETE — PENDING REVIEW` with exact `GOV-P1-3-R1` test counts.
- **Report:**
  - `reports/p1/GOV-P1-3-MCP-GATEWAY-REPORT.md`

---

## 2. Implemented MCP Tools & Exact Schemas (9 Total)
| Tool | Access | Schema / Bounds | Underlying Core Reuse |
|---|---|---|---|
| `list_projects` | Read-only | `{ status?: 'ACTIVE'|'ARCHIVED', limit?: 1..200 }`; omits raw host `canonicalRootPath` | `core.registry.listProjects` |
| `get_project_context` | Read-only | `{ projectId }` (required); reads `docs/README.md` & `docs/planning/PHASE-PLAN.md` (`<= 128 KB`, sanitized) + task/inbox counts | `core.registry.getProject`, `validateReadablePath`, `core.store`, `core.inbox` |
| `list_project_docs` | Read-only | `{ projectId, limit?: 1..200 }`; walks `docsRoot` & `reportsRoot` via `opendirSync` + `validateReadablePath` with strict `maxDirs=100`, `maxEntries=2000` (no uncounted lookahead), `truncated`/`truncationReason` (`MAX_*` or `SCAN_INCOMPLETE`), bounded `scanErrors` (`<= 20`, relative paths), & `traversalStats` | `core.registry.validateReadablePath` |
| `read_project_file` | Read-only | `{ projectId, relativePath }` (required); `<= 128 KB`, sanitized | `core.registry.validateReadablePath` |
| `list_tasks` | Read-only | `{ projectId?, status?, includeInbox?, limit?: 1..200 }`; aggregate limit `tasks.length + inbox.length <= limit` with `truncated` & `counts` | `core.store.readCollection('tasks')`, `core.inbox.listSubmissions` |
| `get_task_detail` | Read-only | `{ projectId, taskId }` (required) | `core.store.readCollection('tasks')`, `core.inbox.listSubmissions` |
| `list_reports` | Read-only | `{ projectId, limit?: 1..200 }`; walks `reportsRoot` via `opendirSync` + `validateReadablePath` with strict `maxDirs=100`, `maxEntries=2000` (no uncounted lookahead), `truncated`/`truncationReason` (`MAX_*` or `SCAN_INCOMPLETE`), bounded `scanErrors` (`<= 20`, relative paths), & `traversalStats` | `core.registry.validateReadablePath` |
| `get_local_evidence` | Read-only | `{ evidenceType?, scope?, target?, includeRuntimeState?, limit?: 1..200 }`; preserves `PRESENT`/`ABSENT`/`UNKNOWN`/`ERROR`/`STALE`, freshness & SHA-256 integrity; strips absolute host dir prefix from `source` | `core.evidence.listEvidence`, `collectRuntimeState` |
| `submit_task_inbox` | Write-only | Strict 9-field Task Inbox schema (`taskId`, `projectId`, `phase`, `title`, `scope`, `nonGoals`, `dependencies`, `deliverables`, `acceptanceCriteria`); `additionalProperties: false` | `core.inbox.submitTask` |

---

## 3. Read/Write Boundaries, Validation & Security Controls
- **No Approval or Execution Through MCP:** `approveInboxTask()` is not exposed as an MCP tool (`TOOL_NOT_FOUND`), and `submit_task_inbox` always initializes `status = "INBOX_PENDING_OWNER_APPROVAL"` without dispatching any Executor.
- **Anti-Spoofing & Actor Identity:** Delegates directly to `GOV-P1-1` `core.inbox.submitTask()`, rejecting unknown fields (`UNKNOWN_FIELD`) and caller-supplied server-owned fields (`FORBIDDEN_SERVER_OWNED_FIELD`), enforcing `32 KB` payload limit, `10/min` persisted rate limit (`429 RATE_LIMITED`), `50` pending-item cap (`409 INBOX_FULL`), `(projectId, taskId)` idempotency (`200`), and conflict rejection (`409 DUPLICATE_TASK_ID_CONFLICT`). Sets `submissionSource = "chatgpt-web-tunnel:<GOVERNANCE_TUNNEL_ID>"` (or `"mcp-stdio-local"`) and `submittedBy = "UNKNOWN_ACTOR"`.
- **Path Jail & Redaction:** All project file reads go through `core.registry.validateReadablePath()`, blocking `..` traversal, absolute paths, symlink/junction escapes, dangling symlinks, and protected paths (`.git`, `.env*`, `*.dpapi.json`, `credentials`, `state`, `node_modules`, `bin`, `obj`). File contents and error messages are sanitized via `sanitizeEvidenceValue()`.
- **No HTTP/OAuth Subsystem:** Stdio transport only; no listening HTTP port or OAuth subsystem is implemented in `GOV-P1-3`.

---

## 4. Transport, Process Lifecycle & Timeout Limits
- **Stdio Transport (`mcp-stdio-server.js`):** Newline-delimited JSON-RPC 2.0 (`2025-06-18`, `2025-03-26`, `2024-11-05`) over `stdin`/`stdout`. `stdout` is strictly reserved for JSON-RPC responses; diagnostics go to `stderr`. Graceful shutdown on `stdin` EOF, `SIGINT`, and `SIGTERM`.
- **Bounds & Timeout Semantics (`R1.1`–`R1.3`, `R2.1`–`R2.2`, `R3.1`–`R3.2`):** `DEFAULT_TOOL_TIMEOUT_MS = 25000`, `MAX_TOOL_TIMEOUT_MS = 30000` (leaving `90 s` margin below the `120 s` hosted tunnel deadline; never assumes progress notifications extend it). The timeout enforces a response deadline via `Promise.race()` returning `{ ok: false, code: "TOOL_TIMEOUT" }` and passes an `AbortSignal` to cooperative async operations; synchronous filesystem syscalls cannot be preempted mid-syscall by `AbortController`. `MAX_READ_FILE_BYTES = 131072` (`128 KB`), `MAX_LIST_ITEMS = 200` (aggregate `tasks.length + inbox.length <= limit` on `list_tasks`), `DEFAULT_MAX_TRAVERSAL_DIRS = 100`, `DEFAULT_MAX_TRAVERSAL_ENTRIES = 2000` (strict `entriesScanned <= maxEntries` with no uncounted lookahead; exact exhaustion without EOF conservatively sets `truncated: true`), `MAX_SCAN_ERRORS = 20` (sanitized relative paths + error codes on `SCAN_INCOMPLETE`; top-level `subRoots` are inspected via `validateReadablePath` + `inspectPathExistence` so inaccessible roots report `SCAN_INCOMPLETE` while genuinely missing optional roots are skipped; intentionally excluded symlinks/prohibited paths including `DANGLING_SYMLINK_BLOCKED` are skipped without appearing in `scanErrors` or triggering `SCAN_INCOMPLETE`), `MAX_RPC_LINE_BYTES = 262144` (`256 KB`).
- **Observability:** Logs metadata-only `mcp_tool_invoked` audit events (`toolName`, `ok`, `code`, `submissionSource`) via `core.store.appendAudit()`.

---

## 5. Automated Test Results
Command:
```powershell
node --test implementation/v2/core/test/core-foundation.test.js implementation/v2/core/test/evidence-collector.test.js implementation/v2/mcp/test/mcp-gateway.test.js implementation/browser-extension/test/extension.test.js
```
- **Total:** `54` passed, `0` failed, `0` skipped, `0` cancelled (`22` suites).
  - `mcp-gateway.test.js`: `11/11` passed across 4 `describe` suites (including `GOV-P1-3-R3` inaccessible top-level root `SCAN_INCOMPLETE` + genuinely missing root skip and `DANGLING_SYMLINK_BLOCKED` exclusion, `R2` entry-budget spy & `SCAN_INCOMPLETE`, `R1` bounded traversal & aggregate `list_tasks` limits, and spawned `mcp-stdio-server.js` child-process `stdout`/`stderr` & EOF shutdown).
  - `core-foundation.test.js`: `17/17` passed.
  - `evidence-collector.test.js`: `13/13` passed.
  - `extension.test.js`: `13/13` passed (legacy sanity).

---

## 6. Known Limitations & Protected State
- **Known Limitations:**
  - `GOV-P1-4` tunnel connectivity (`tunnel-client-runtime.exe`) and live ChatGPT Web E2E are not part of `GOV-P1-3` and remain unverified until `GOV-P1-0` + `GOV-P1-4`.
  - Synchronous `fs.readSync` inside `read_project_file` / `listFilesUnderProjectSubroots` runs in the single-threaded Node event loop; `TOOL_TIMEOUT` bounds async tool promises and `AbortController` signals, while a pathological OS-level synchronous filesystem stall cannot be preempted mid-syscall.
- **Protected State Confirmation:** `%LOCALAPPDATA%\Governance\v2` was **not** created (`v2_exists=False`); frozen legacy v1 source, `implementation/broker/state/`, DPAPI credentials, browser pairings, live Broker, `AgentLoop`, and `C:\PROJECT\broker-test` were **not** modified.
