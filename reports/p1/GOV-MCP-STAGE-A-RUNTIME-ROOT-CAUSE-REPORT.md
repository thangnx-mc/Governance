# GOV-MCP-INDEPENDENT-EXECUTION-AND-VERIFICATION-01 — Stage A Runtime Root-Cause & Remediation Report

**Status:** `STAGE A IMPLEMENTED & TESTED — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Task:** `GOV-MCP-INDEPENDENT-EXECUTION-AND-VERIFICATION-01` (Stage A Only)  
**Baseline Commit:** `46aceed6ed10e93cc88e8805f815f07ec35c979d` (`main`)  
**Scope Boundary:** Stage A runtime restoration, metadata provenance, end-to-end correlation/stage timestamps, auditable `register-governance-project.js` CLI (tested on isolated fixtures only), deterministic worst-case latency + measured D1 read/write budget tests. Remote D1 migration `0002`, `wrangler deploy`, live `%LOCALAPPDATA%\Governance\v2\projects.json` registration, Stage B, and Stage C are intentionally NOT executed pending Independent Architect Review.

---

## 1. Proven Root Causes

### Root Cause #1 — Empty `projects_metadata` & `UNKNOWN_OR_INACTIVE_PROJECT`
- **Live Observation:** `%LOCALAPPDATA%\Governance\v2\projects.json` contained `{"schemaVersion": 1, "projects": []}` and `tasks.json` contained `{"schemaVersion": 1, "tasks": []}`. The running Local Agent faithfully synced empty collections (`lastMetadataSyncUtc: "2026-12-24T07:00:07.319Z"`), causing `list_projects` to return `projects: []` and `submit_task_inbox` for `gov-core` to fail with `UNKNOWN_OR_INACTIVE_PROJECT`.
- **Structural Gap:** `worker.js` and `local-agent-api.js` lacked `syncProvenance` state to distinguish `NEVER_SYNCED`, `SYNC_FAILED`, `SYNCED_EMPTY`, and `SYNCED`, and `syncPermittedMetadata()` accepted empty payloads without verifying that the local Core store read actually succeeded.

### Root Cause #2 — `LOCAL_AGENT_TIMEOUT` on `LOCAL_AGENT_REQUIRED` & `HYBRID` Tools
- **Live Observation:** `local-agent-client.js` used `DEFAULT_MAX_IDLE_POLL_MS = 30_000` (observed live poll gap between `mcp-health.json` `07:54:01.015Z` and `/health` `07:54:32.923Z` was **31.908 seconds**), while `worker.js` / `wrangler.toml` used `LOCAL_WAIT_TIMEOUT_MS = 10_000` (10 seconds). Consequently, ~67% of `LOCAL_AGENT_REQUIRED` (`get_local_evidence`, `read_project_file`, `list_project_docs`, `list_reports`) and `HYBRID` (`get_project_context`) calls timed out in the Worker waiter before the next 30-second poll arrived.
- **Structural Gap:** `local_requests` lacked `correlation_id` and stage timestamps (`enqueued_at_utc`, `claimed_at_utc`, `completed_at_utc`), preventing deterministic end-to-end latency attribution.

---

## 2. Stage A Timing Revision & Positive Margin Proof

To satisfy the Architect's zero-margin requirement (`10s` idle poll + `15s` execution = `25s` had 0 ms margin under `25s`), Stage A establishes a **`+5,000 ms` explicit positive safety margin**:

| Parameter | Previous | Stage A | Role & Invariant |
|---|---|---|---|
| `DEFAULT_ACTIVE_POLL_MS` | `3,000 ms` | `3,000 ms` | Immediate poll cadence after work |
| `DEFAULT_MAX_IDLE_POLL_MS` | `30,000 ms` | **`8,000 ms`** | Adaptive ramp (`3s -> 6s -> 8s` max idle) |
| `toolTimeoutMs` | `15,000 ms` | `15,000 ms` | Bounded Local Gateway execution timeout |
| `LOCAL_WAIT_TIMEOUT_MS` | `10,000 ms` | **`28,000 ms`** | `8,000 + 15,000 = 23,000 ms` -> **`+5,000 ms` margin**, safely `< 30,000 ms` HTTP/connector ceiling |
| `claimLeaseMs` | `20,000 ms` | `20,000 ms` | Stale-claim requeue threshold |
| `LOCAL_REQUEST_TTL_MS` | `30,000 ms` | **`45,000 ms`** | Exceeds `28s` waiter & leaves `25s` after `20s` stale-claim requeue for attempt #2 |
| `LOCAL_POLL_INTERVAL_MS` | `200 ms` | **`500 ms`** | In-flight waiter D1 check interval ONLY (**0 calls when idle**); 2.5× fewer in-flight D1 reads |
| `LOCAL_AGENT_HEARTBEAT_TTL_MS` | `45,000 ms` / `150,000 ms` | **`150,000 ms`** | Unified across `/health`, `/status`, and `executeLocalDependentTool` (`18.75×` over `8s` idle poll) |

---

## 3. Implemented Changes (Stage A Only)

1. [`.gitignore`](file:///C:/PROJECT/Governance/.gitignore): Added `**/.wrangler/` to ignore local Wrangler state while preserving uncommitted `implementation/v2/mcp-cloud/wrangler.toml`.
2. [`implementation/v2/mcp-cloud/migrations/0002_lifecycle_and_sync_state.sql`](file:///C:/PROJECT/Governance/implementation/v2/mcp-cloud/migrations/0002_lifecycle_and_sync_state.sql): Added `metadata_sync_state` singleton table and `correlation_id`, `enqueued_at_utc`, `claimed_at_utc`, `completed_at_utc` columns on `local_requests`.
3. [`implementation/v2/mcp-cloud/src/local-agent-api.js`](file:///C:/PROJECT/Governance/implementation/v2/mcp-cloud/src/local-agent-api.js):
   - Added `correlationId` & stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`) across enqueue/claim/result/status and stale-claim requeue.
   - Added `getMetadataSyncProvenance(db)` and fail-closed `syncPermittedMetadata()` distinguishing `NEVER_SYNCED`, `SYNC_FAILED`, `SYNCED_EMPTY` (requires `sourceReadVerified: true`), and `SYNCED`, without wiping `projects_metadata`/`tasks_metadata` on read failure.
4. [`implementation/v2/mcp-cloud/src/worker.js`](file:///C:/PROJECT/Governance/implementation/v2/mcp-cloud/src/worker.js):
   - Updated defaults (`LOCAL_WAIT_TIMEOUT_MS=28000`, `LOCAL_REQUEST_TTL_MS=45000`, `LOCAL_POLL_INTERVAL_MS=500`, `LOCAL_AGENT_HEARTBEAT_TTL_MS=150000`).
   - Attached `correlationId` and `lifecycle` (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`) to local-dependent tool responses and timeouts.
   - Attached `syncProvenance` to `list_projects` and `list_tasks`.
   - Preserved the exact 9-tool allowlist and existing OAuth scopes (`mcp:read`, `mcp:inbox:write`).
5. [`implementation/v2/mcp/src/local-agent-client.js`](file:///C:/PROJECT/Governance/implementation/v2/mcp/src/local-agent-client.js):
   - Changed `DEFAULT_MAX_IDLE_POLL_MS` to `8_000`.
   - Updated `syncPermittedMetadata()` to send `sourceReadVerified: true` on verified reads and report `SYNC_FAILED` (`sourceReadVerified: false`, `syncError`) on local store read errors without wiping cloud metadata.
   - Propagated `correlationId` on claimed request result submission.
6. [`implementation/v2/mcp/packaging/register-governance-project.js`](file:///C:/PROJECT/Governance/implementation/v2/mcp/packaging/register-governance-project.js):
   - Added auditable CLI for registering/verifying `gov-core` via `core.registry.registerProject()` (`--data-dir`, `--project-id`, `--root-path`, `--verify-only`, idempotent check). **Tested ONLY against isolated temporary fixtures; NOT executed against live `%LOCALAPPDATA%\Governance\v2\projects.json`.**
7. [`implementation/v2/mcp-cloud/test/d1-sqlite-adapter.js`](file:///C:/PROJECT/Governance/implementation/v2/mcp-cloud/test/d1-sqlite-adapter.js):
   - Added `loadAllMigrationsSql()` and instrumented `readStatements`, `writeStatements`, `rowsRead`, `rowsWritten` (`getMetrics()`, `resetMetrics()`).

---

## 4. Measured 24-Hour Cloudflare Free-Tier Budget (From `d1-sqlite-adapter.js`)

Measured deterministically in `local-agent-service-integration.test.js` Test 10–14 using `db.getMetrics()` with `DEFAULT_MAX_IDLE_POLL_MS = 8_000`:

| Scenario | Worker Requests / Day | Free Limit (100k/day) | Measured D1 `rowsRead` | Free Limit (5M/day) | Measured D1 `rowsWritten` | Free Limit (100k/day) |
|---|---|---|---|---|---|---|
| **24h Idle (8s max idle poll)** | **11,111** | 11.1% | **21,932** (`33,040` read stmts) | 0.44% | **21,956** (`54,665` write stmts) | 21.96% |
| **24h Busy (200 tools + 50 inbox)** | **11,484** | 11.5% | **21,830** (`32,911` read stmts) | 0.44% | **21,854** (`54,386` write stmts) | 21.85% |

- `LOCAL_POLL_INTERVAL_MS` (500 ms) executes **0** D1 reads when idle and **47** D1 read statements during a simulated 23,000 ms worst-case waiter execution (`mcp-cloud.test.js` Test 7).

---

## 5. Verification Summary

- `node --check implementation/v2/mcp/packaging/register-governance-project.js`: **PASS**
- **12/12 Sequential Node.js Suites (127/127 tests PASS):**
  - `core-foundation.test.js`: 17/17 PASS
  - `evidence-collector.test.js`: 13/13 PASS
  - `cua-proxy.test.js`: 17/17 PASS
  - `desktop-bridge.test.js`: 4/4 PASS
  - `installer-rollback.test.js`: 14/14 PASS
  - `mcp-gateway.test.js`: 11/11 PASS
  - `mcp-http-adapter.test.js`: 15/15 PASS
  - `mcp-always-on.test.js`: 6/6 PASS
  - `local-agent-client.test.js`: 14/14 PASS
  - `local-agent-service-integration.test.js`: 5/5 PASS (includes measured 24h D1 read/write budgets & isolated `registerGovernanceProject` E2E test)
  - `mcp-cloud.test.js`: 7/7 PASS (includes `syncProvenance` transitions & 23,000 ms worst-case latency / `+5,000 ms` margin / stale-claim requeue / timeout lifecycle)
  - `mcp-cloud-nine-tools-and-security.test.js`: 4/4 PASS
- **.NET 10 Release Desktop Tests (`Governance.V2.Desktop.Tests.csproj`):** **11/11 PASS** (`Failed: 0, Passed: 11, Skipped: 0`).
- **Protected Paths & Working Tree:**
  - `implementation/v2/core/src/`, `implementation/broker/`, `implementation/desktop/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`: **Untouched**.
  - `implementation/v2/mcp-cloud/wrangler.toml` and `.wrangler/`: **Preserved untouched** in local working tree (not staged or committed).
  - Live `%LOCALAPPDATA%\Governance\v2\projects.json` and `inbox.json`: **Untouched**.

---

## 6. Independent Stage A Review & Pre-Deployment Note

- **Independent Stage A Reviewer (`research` subagent):** **`PASS`** (independently verified git boundaries, timing math, metadata provenance fail-closed behavior, 9-tool allowlist, OAuth scopes, genuine SQLite D1 metrics, and `30/30` cloud/local-agent tests).
- **Pre-Deployment Note (for post-review rollout):** `implementation/v2/mcp-cloud/wrangler.toml` (intentionally preserved untouched in Stage A) currently specifies `LOCAL_REQUEST_TTL_MS = "30000"` and `LOCAL_WAIT_TIMEOUT_MS = "10000"` under `[vars]`. Before running `wrangler deploy` after Architect approval, update `[vars]` to `LOCAL_REQUEST_TTL_MS = "45000"` and `LOCAL_WAIT_TIMEOUT_MS = "28000"` (and apply D1 migration `0002_lifecycle_and_sync_state.sql` remotely).
