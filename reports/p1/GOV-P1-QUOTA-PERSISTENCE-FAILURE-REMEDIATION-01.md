# GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01 — Fail-Closed Quota Persistence Report

**Task ID:** `GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01`  
**Repository:** `thangnx-mc/Governance` (`main`)  
**Baseline SHA:** `aa3177970c22b0d2201a8a6e61f35ce1b17c995c`  
**Date:** `2026-12-24`  
**Final Status:** **`REMEDIATION COMPLETE — AUTOMATED VERIFICATION PASSED (116/116 NODE, 11/11 .NET 10) — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 1. Changed-File Inventory

| File | Change Type | Summary |
|---|---|---|
| [`implementation/v2/mcp/src/local-agent-client.js`](../../implementation/v2/mcp/src/local-agent-client.js) | Modified | Added `verifyQuotaStorageReady()`, `sanitizeStorageError()`, `enterPersistenceDegraded()`, `quotaPersistenceHealthy`/`quotaCooldownDurable` status fields, fail-closed `persistQuotaState()`/`clearPersistedQuotaState()`/`loadPersistedQuotaState()` (removing silent `catch {}`), and injectable `quotaStorageOps`. |
| [`implementation/v2/mcp/src/mcp-service-runner.js`](../../implementation/v2/mcp/src/mcp-service-runner.js) | Modified | Passed `cloudQuotaStorageOps` to `createLocalAgentClient()` and surfaced `quotaPersistenceHealthy` and `quotaCooldownDurable` in `mcp-health.json`. |
| [`implementation/v2/mcp/test/local-agent-client.test.js`](../../implementation/v2/mcp/test/local-agent-client.test.js) | Modified | Added Tests 4–6 covering all 10 mandatory fault-injection scenarios (`EIO`, `EACCES`, `EPERM`, startup unavailability, expiry unavailability, no further polling, restart while unavailable, recovery preserving cooldown, persisted restart survival, zero secrets). |
| [`docs/planning/phases/PHASE-1-SPEC.md`](../../docs/planning/phases/PHASE-1-SPEC.md) | Modified | Updated `116/116` Node + `11/11` `.NET 10` counts and fail-closed quota persistence guarantees; kept `Phase 1` `OPEN / NOT COMPLETE`. |
| [`docs/planning/PHASE-PLAN.md`](../../docs/planning/PHASE-PLAN.md) | Modified | Updated `Phase 1` & `GOV-P1-4` counts to `116/116` Node + `11/11` `.NET 10`. |
| [`docs/decisions/DECISION-LOG.md`](../../docs/decisions/DECISION-LOG.md) | Modified | Updated Section 2 `GOV-P1-0` & `Phase 1` (`GOV-P1-4`) pending row (`116/116` Node + `11/11` `.NET 10`). |
| [`docs/operations/MCP-ACCESS-POLICY.md`](../../docs/operations/MCP-ACCESS-POLICY.md) | Modified | Updated Section 1 `External Connectivity` status (`116/116` Node + `11/11` `.NET 10`). |
| [`docs/README.md`](../../docs/README.md) | Modified | Updated `PHASE-1-SPEC.md` summary (`116/116` Node) and linked this report. |
| [`reports/p1/PHASE-1-COMPLETION-REPORT.md`](PHASE-1-COMPLETION-REPORT.md) | Modified | Updated `116/116` Node count and linked this report. |
| [`reports/p1/GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01.md`](GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01.md) | Added | This remediation report. |

---

## 2. Investigation: `writeJsonAtomic()` & Silent Failures

Inspection of [`implementation/v2/core/src/core-store.js`](../../implementation/v2/core/src/core-store.js) (`writeJsonAtomic`) and [`local-agent-client.js`](../../implementation/v2/mcp/src/local-agent-client.js):

1. **`writeJsonAtomic(filePath, data)` Behavior & Limitations:**
   - **Permission denied (`EACCES` / `EPERM`):** `fs.mkdirSync`, `fs.openSync(tmp, 'wx', 0o600)`, or `fs.renameSync` throws; `EPERM`/`EBUSY` on `renameSync` retries 6 × 15ms (`90ms`), cleans up `tmp`, and rethrows.
   - **Disk full / write failure (`ENOSPC` / `EIO`):** `fs.writeFileSync` or `fs.fsyncSync` throws, closes `fd`, unlinks `tmp`, and rethrows. Target file remains untouched.
   - **Missing or inaccessible parent directory:** `fs.mkdirSync(dir, { recursive: true })` creates missing directories if permitted; throws `EACCES`/`ENOENT`/`ENOTDIR` if parent is inaccessible.
   - **Atomic rename failure (`EPERM` / `EXDEV` / `EBUSY`):** After bounded retry, unlinks `tmp` and rethrows; previous `filePath` remains intact.
   - **Interrupted write:** Writes to `${filePath}.tmp.<pid>.<random>` before `fsyncSync` + `renameSync`; crash mid-write leaves target file untouched (orphan `.tmp.` file remains).
   - **Concurrent access:** Unique `.tmp.<pid>.<random>` avoids temp-file collision; last-writer-wins on `renameSync`.
2. **Silent Failures Found in `local-agent-client.js`:**
   - `persistQuotaState()` previously wrapped `writeJsonAtomic()` in `try { ... } catch {}`, silently dropping persistence failures and allowing polling/restarts to lose active `429` cooldowns.
   - `clearPersistedQuotaState()` previously wrapped `unlinkSync()` in `try { ... } catch {}`, silently ignoring permission/I/O failures when clearing expired state.
   - `loadPersistedQuotaState()` previously caught both `readFileSync` I/O errors and `JSON.parse` errors in one `catch`, treating unreadable storage identically to corrupt JSON.

---

## 3. Fail-Closed Design, Recovery & Clock Limitations

- **Startup Storage Readiness (`verifyQuotaStorageReady()`):** Before any outbound HTTP request in `start()`, writes and unlinks a sibling probe file (`${quotaStateFilePath}.probe.<pid>.<random>`). Any failure transitions immediately to `QUOTA_PERSISTENCE_DEGRADED` (`running = false`, `online = false`, `quotaPersistenceHealthy = false`, `quotaCooldownDurable = false`) with zero outbound requests.
- **Fail-Closed `persistQuotaState()` & `clearPersistedQuotaState()`:** Both propagate sanitized errors (`QUOTA_STATE_PERSIST_FAILED`, `QUOTA_STATE_CLEAR_FAILED`) containing only error code and `path.basename(quotaStateFilePath)` (zero credentials/tokens). If `429` cooldown persistence or expiry cleanup fails, `enterPersistenceDegraded()` halts polling (`running = false`, timer cleared) and surfaces `QUOTA_PERSISTENCE_DEGRADED` in `getStatus()` and `mcp-health.json`.
- **Safe Recovery:** When storage becomes usable again, `start()` or `runOnce()` re-verifies storage readiness, preserves any still-valid in-memory or persisted cooldown (`quotaCooldownDurable = true`), suppresses outbound requests until expiry, and resumes `ONLINE` polling without duplicate requests.
- **Wall-Clock Limitations (Documented):**
  - Persisted `quotaBlockedUntilMs` uses wall-clock epoch ms because monotonic process clocks do not survive process restarts or OS reboots.
  - **Backward clock skew** (`quotaBlockedUntilMs - now > maxRetryAfterMs` or `updatedAtUtc > now`) preserves the cooldown clamped to `24h` (`DEFAULT_MAX_RETRY_AFTER_MS`) and never treats it as expired.
  - **Forward wall-clock jump** across restarts is an unavoidable limitation of wall-clock persistence; however, the Cloudflare Worker's D1-backed daily quota guard remains the authoritative enforcement layer and will return `429 Retry-After` if a client attempts an early request.

---

## 4. Fresh Automated Verification Results

- **Sequential Node.js Suites (`12/12` = `116/116` PASS, `0` FAIL):**
  - `cua-proxy.test.js`: `17/17` (`EXIT=0`)
  - `core-foundation.test.js`: `17/17` (`EXIT=0`)
  - `evidence-collector.test.js`: `13/13` (`EXIT=0`)
  - `mcp-gateway.test.js`: `11/11` (`EXIT=0`)
  - `desktop-bridge.test.js`: `4/4` (`EXIT=0`)
  - `installer-rollback.test.js`: `14/14` (`EXIT=0`)
  - `mcp-http-adapter.test.js`: `15/15` (`EXIT=0`)
  - `mcp-always-on.test.js`: `6/6` (`EXIT=0`)
  - `mcp-cloud.test.js`: `5/5` (`EXIT=0`)
  - `mcp-cloud-nine-tools-and-security.test.js`: `4/4` (`EXIT=0`)
  - `local-agent-client.test.js`: `6/6` (`EXIT=0`, includes all 10 fault-injection scenarios in Tests 4–6)
  - `local-agent-service-integration.test.js`: `4/4` (`EXIT=0`)
- **`.NET 10` Release (`Governance.V2.Desktop.sln`):** `11/11` PASS (`EXIT=0`).
- **Protected-State, Secret & Link Checks:** `CORE_SRC_DIFF=0`, `BROKER_V1_DIFF=0`, `BROKER_STATE_EXISTS=True`, `BROKER_TEST_EXISTS=True`, `LIVE_INBOX_EXISTS=True`, `REAL_SECRET_HITS=0`, `BROKEN_LINKS=0`.

---

## 5. Independent Review & Remaining Gates

- **Independent Persistence Reviewer Verdict:** **`PASS`** — Independent Reviewer (`research` subagent) verified `git diff` against `aa31779`, `0` protected-path diffs, fail-closed `persistQuotaState()`/`clearPersistedQuotaState()`/`loadPersistedQuotaState()`, `verifyQuotaStorageReady()`, `QUOTA_PERSISTENCE_DEGRADED` halting, cooldown-preserving recovery, all 10 fault-injection scenarios (`local-agent-client.test.js` `6/6`, `local-agent-service-integration.test.js` `4/4`), zero secret leakage, and canonical doc consistency. *(Note: Formal Phase-level Independent Architect Review for `GATE-P1-G` remains pending live runtime gates.)*
- **Phase 1 Status:** Remains **`OPEN / NOT COMPLETE`** pending Owner-controlled Cloudflare deployment (`GATE-P1-A`), live ChatGPT Web 9-tool runtime (`GATE-P1-B`–`E`), 24–72h soak (`GATE-P1-F`), Independent Architect Review, and Owner acceptance (`GATE-P1-G`).
