# GOV-MCP-FREE-CLOUD-MIGRATION-REMEDIATION-02 — Service Integration, Sync & Free-Tier Budget Report

**Task ID:** `GOV-MCP-FREE-CLOUD-MIGRATION-REMEDIATION-02`  
**Repository:** `thangnx-mc/Governance` (`main`)  
**Baseline Commit:** `833cbf9bf7c73cd9e2502529fcedbe08af8a6fb6`  
**Date:** `2026-12-23`

---

## 1. Execution Status Summary

| Dimension | Status | Notes |
|---|---|---|
| **Remediation Implementation** | `IMPLEMENTATION COMPLETE` | All 4 findings resolved in `mcp-cloud/`, `local-agent-client.js`, `mcp-service-runner.js`, and `mcp-health.js`. |
| **Automated Verification** | `PASSED` | All 11 sequential Node suites (`109/109`), `.NET 10` Release (`11/11`), `0` real secrets. |
| **Cloud Deployment** | `DEPLOYMENT BLOCKED` | Requires Owner `wrangler login`, D1 creation, `wrangler secret put`, and `wrangler deploy` (out of scope for this remediation). |
| **ChatGPT Runtime Verification** | `BLOCKED` | Pending live `*.workers.dev` deployment and Owner pairing in ChatGPT Web. |
| **Owner Acceptance** | `OWNER ACCEPTANCE PENDING` | Pending Owner deployment and live ChatGPT verification. |

---

## 2. Findings & Root Causes

1. **Finding 1 — Local Agent Not Integrated into Service Lifecycle:**
   - *Root Cause:* `mcp-service-runner.js` only started Core, `mcp-http-server`, `https-tunnel-supervisor`, and `mcp-watchdog`; `createLocalAgentClient()` was never instantiated or lifecycle-managed.
   - *Resolution:* Integrated `createLocalAgentClient()` into `createMcpServiceRunner()` (`implementation/v2/mcp/src/mcp-service-runner.js`) and `mcp-health.js`. Starts strictly after Core and local HTTP server initialization under the single-instance `mcp-service.lock`, stops cleanly during `stop()`, updates `LOCAL_AGENT_ONLINE` and `localAgent` state in `mcp-health.json`, and fails closed (`START_FAILED`) on missing/invalid DPAPI token, bad ACL, or `401 UNAUTHORIZED_AGENT`.
2. **Finding 2 — Metadata Synchronization Not Scheduled:**
   - *Root Cause:* `syncPermittedMetadata()` existed on `local-agent-client.js` but was never called automatically on startup or in `runOnce()`.
   - *Resolution:* `start()` performs an initial `syncPermittedMetadata({ force: true, fullSync: true })`, and `runOnce()` checks every `300,000 ms` (5 min), skipping unchanged snapshots via SHA-256 hash until `3,600,000 ms` (1 hr). `local-agent-api.js` supports `fullSync: true` to prune deleted projects/stale tasks while rejecting any private path/secret keys (`FORBIDDEN_PRIVATE_FIELD`).
3. **Finding 3 — Cloud Inbox Synchronization Not Scheduled:**
   - *Root Cause:* `pollCloudInbox()` existed but was never called from `runOnce()`, leaving cloud `task_inbox` items invisible to the local Owner Core inbox.
   - *Resolution:* Implemented `syncCloudInbox()` (called on `start()`, immediately when `claimNextLocalRequest` signals `hasPendingInbox: true`, and on 5-min fallback in `runOnce()`). Imports via `core.inbox.submitTask(...)` preserving `INBOX_PENDING_OWNER_APPROVAL` and server-owned metadata, then acknowledges via `POST /agent/inbox/ack` (`local_sync_status = 'SYNCED_TO_LOCAL_INBOX'`).
4. **Finding 4 — Inaccurate Free-Tier Request Estimate (`2,000–6,000 req/day`):**
   - *Root Cause:* Old defaults (`pollIntervalMs = 2000`, `heartbeatIntervalMs = 15000`) actually generated ~`48,960` req/day (`43,200` claims + `5,760` heartbeats) even when completely idle.
   - *Resolution:* Implemented adaptive polling (`3s -> 6s -> 12s -> 24s -> 30s` on idle), heartbeat piggybacking on `/agent/requests/claim`, `150s` Worker heartbeat TTL, `60s` fallback heartbeat interval, fingerprint-skipped 5-min metadata sync, signal-driven inbox sync, and `5s–300s` exponential backoff on errors/`429`.

---

## 3. Synchronization & Lifecycle Architecture

- **Startup Ordering (`mcp-service-runner.js`):**
  1. `acquireServiceLock(dataDir, port)` (blocks duplicate instances with `DUPLICATE_SERVICE_INSTANCE`).
  2. `createGovernanceCore({ dataDir })`.
  3. `createMcpHttpServer` -> `server.start()`.
  4. `supervisor` (if `tunnelMode !== 'none'`) + `watchdog.probeOnce()` + `watchdog.start()`.
  5. `createLocalAgentClient(core, ...)` -> `localAgent.start()` (heartbeat + initial `fullSync` metadata + initial cloud inbox pull).
- **Shutdown Ordering (`mcp-service-runner.js`):**
  1. `localAgent.stop()` (`LOCAL_AGENT_ONLINE = false`, `state = 'STOPPED'`).
  2. `watchdog.stop()`, `supervisor.stop()`, `server.stop()`.
  3. `syncHealth()` + `releaseServiceLock(dataDir)`.
- **Local Request Queue vs Task Inbox Distinction:**
  - `local_requests` (D1) is an ephemeral 30s-TTL read-only RPC queue (`read_project_file`, `list_project_docs`, `list_reports`, `get_local_evidence`, `get_project_context`).
  - `task_inbox` (D1) is the durable Owner-approval queue (`INBOX_PENDING_OWNER_APPROVAL`). Cloud can never approve or dispatch; Local Agent pulls into local `core.inbox` and acks `local_sync_status = 'SYNCED_TO_LOCAL_INBOX'`.

---

## 4. 24-Hour Request-Budget & Free-Tier Capacity Analysis

**Cloudflare Free Limits:** `100,000` Worker req/day, `10 ms` CPU/req, `5,000,000` D1 rows read/day, `100,000` D1 rows written/day.  
**Application Safety Guard (`wrangler.toml`):** `MAX_DAILY_REQUESTS_GUARD = 80,000`, `MAX_DAILY_WRITES_GUARD = 80,000` (unchanged).  
**Target Ceiling:** `<= 60,000` Worker requests/day.

| Workload Scenario | Agent Claim Polls | Heartbeats (Standalone) | Metadata + Inbox Sync | Tool Results + Cloud MCP/OAuth | Total Worker Req/Day | % of 60k Target | % of 80k Guard | % of 100k Free Quota |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Idle (24h, simulated & analytical)** | ~2,880 (30s idle) | 0 (piggybacked) | ~24 (1h refresh) | 0 | **~2,904** | 4.8% | 3.6% | 2.9% |
| **Normal (50 MCP calls, 20 local reads, 10 inbox)** | ~2,950 | 0 (piggybacked) | ~44 | ~90 | **~3,084** | 5.1% | 3.9% | 3.1% |
| **Busy (200 local reads + 50 inbox + 300 MCP)** | ~3,500 | 0 (piggybacked) | ~124 | ~550 | **~4,174** | 7.0% | 5.2% | 4.2% |
| **24h Network Outage (5s–300s exp backoff)** | ~294 retries | 0 | 0 | 0 | **~294** | 0.5% | 0.4% | 0.3% |

- **D1 Write Budget (Normal/Busy):** `~3,000–4,500` writes/day (piggybacked heartbeat upsert + quota counter + occasional tool/inbox writes) = **< 5%** of D1 Free's `100,000` rows written/day limit.
- **D1 Read Budget (Normal/Busy):** `< 30,000` rows read/day = **< 0.6%** of D1 Free's `5,000,000` rows read/day limit.

---

## 5. Security Review & Failure-Injection Results

- **DPAPI & ACL Fail-Closed:** Missing token (`AGENT_TOKEN_MISSING`), untrusted ACL (`AGENT_TOKEN_ACL_ERROR`), corrupt envelope (`AGENT_TOKEN_CORRUPT`), and invalid bearer token (`401 UNAUTHORIZED_AGENT`) all transition Local Agent to `START_FAILED` with `LOCAL_AGENT_ONLINE = false` in `mcp-health.json`.
- **Quota Exhaustion (`429 QUOTA_EXHAUSTED`):** Enforced across both `/mcp` and `/agent/*`; Local Agent transitions to `QUOTA_DEGRADED` and respects `Retry-After`.
- **Owner Approval Boundary:** `syncCloudInbox()` strips server/approval fields and submits strictly as `INBOX_PENDING_OWNER_APPROVAL`; repeated syncs are idempotent (`0` duplicates).
- **No Secret/Path Leakage:** `syncPermittedMetadata()` strips `rootPath`, `allowedReadRoots`, `docsRoot`, `reportsRoot`; `local-agent-api.js` rejects forbidden keys (`400 FORBIDDEN_PRIVATE_FIELD`).

---

## 6. Verification & Regression Results

- **All 11 Sequential Node.js Suites (`109/109` PASS):**
  - `cua-proxy.test.js`: `17/17` PASS
  - `core-foundation.test.js`: `17/17` PASS
  - `evidence-collector.test.js`: `13/13` PASS
  - `mcp-gateway.test.js`: `11/11` PASS
  - `desktop-bridge.test.js`: `4/4` PASS
  - `installer-rollback.test.js`: `14/14` PASS
  - `mcp-http-adapter.test.js`: `15/15` PASS
  - `mcp-always-on.test.js`: `6/6` PASS
  - `mcp-cloud.test.js`: `5/5` PASS
  - `local-agent-client.test.js`: `3/3` PASS
  - `local-agent-service-integration.test.js`: `4/4` PASS (covering all 17 required integration, sync, failure-injection, and 24h budget scenarios)
- **`.NET 10` Release (`Governance.V2.Desktop.sln`):** `11/11` PASS
- **Secret Scan & Protected State:** `REAL_SECRET_HITS=0`; `implementation/broker/state`, `C:\PROJECT\broker-test`, and live `%LOCALAPPDATA%\Governance\v2\inbox.json` untouched.

---

## 7. Remaining Deployment Blockers

1. Owner `npx wrangler login` on Cloudflare Free account.
2. `npx wrangler d1 create governance-mcp-db` + `wrangler d1 migrations apply governance-mcp-db --remote`.
3. `npx wrangler secret put` (`OAUTH_SIGNING_SECRET`, `LOCAL_AGENT_TOKEN_HASH`, optional `OWNER_CONSENT_PASSCODE_HASH`).
4. `npx wrangler deploy` and live ChatGPT Web 9-tool + offline-PC verification.
