# GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01 — Deferred Recovery Scheduling Report

**Task ID:** `GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01`  
**Repository:** `thangnx-mc/Governance` (`main`)  
**Baseline SHA:** `1054d7889d206bdb83524fd938185f088b6edd0b`  
**Date:** `2026-12-24`  
**Final Status:** **`REMEDIATION COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 1. Changed-File Inventory

| File | Change Type | Summary |
|---|---|---|
| [`implementation/v2/mcp/src/local-agent-client.js`](../../implementation/v2/mcp/src/local-agent-client.js) | Modified | Added `pendingRecoveryRetry` deferred-retry flag, `.finally()` post-settlement scheduling in `attemptPersistenceRecovery()`, and `stopped` guards in `enterPersistenceDegraded()` / `applyQuotaCooldown()`. |
| [`implementation/v2/mcp/test/local-agent-client.test.js`](../../implementation/v2/mcp/test/local-agent-client.test.js) | Modified | Added Tests 12–13 covering Scenario F (bootstrap `429` + persistence failure + `stop()` during deferred-retry window) and Scenario G (post-recovery normal polling `429` + persistence failure). |
| [`docs/planning/phases/PHASE-1-SPEC.md`](../../docs/planning/phases/PHASE-1-SPEC.md) | Modified | Reconciled `123/123` Node + `11/11` `.NET 10` counts; kept `Phase 1` `OPEN / NOT COMPLETE`. |
| [`docs/planning/PHASE-PLAN.md`](../../docs/planning/PHASE-PLAN.md) | Modified | Reconciled `Phase 1` & `GOV-P1-4` counts to `123/123` Node + `11/11` `.NET 10`. |
| [`docs/decisions/DECISION-LOG.md`](../../docs/decisions/DECISION-LOG.md) | Modified | Reconciled Section 2 `GOV-P1-0` & `Phase 1` (`GOV-P1-4`) pending row (`123/123` Node + `11/11` `.NET 10`). |
| [`docs/operations/MCP-ACCESS-POLICY.md`](../../docs/operations/MCP-ACCESS-POLICY.md) | Modified | Reconciled Section 1 `External Connectivity` status (`123/123` Node + `11/11` `.NET 10`). |
| [`docs/README.md`](../../docs/README.md) | Modified | Updated `PHASE-1-SPEC.md` summary (`123/123` Node) and linked this report. |
| [`reports/p1/PHASE-1-COMPLETION-REPORT.md`](PHASE-1-COMPLETION-REPORT.md) | Modified | Reconciled `123/123` Node count and linked this report. |
| [`reports/p1/GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01.md`](GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01.md) | Added | This remediation report. |

---

## 2. Root Cause & Corrected Recovery Scheduling Design

- **Root Cause:** In `1054d78`, `attemptPersistenceRecovery()` retained `inFlightRecoveryPromise` while executing `runBootstrapSequence()` or `executeRunOnce()`. If either hit HTTP `429` and `persistQuotaState()` failed, `applyQuotaCooldown()` called `enterPersistenceDegraded()` -> `schedulePersistenceRecovery()`, which returned early because `inFlightRecoveryPromise` was still non-null. `.finally()` then cleared `inFlightRecoveryPromise = null` without scheduling a retry, leaving the agent stalled in `QUOTA_PERSISTENCE_DEGRADED` with no recovery timer.
- **Fix (`pendingRecoveryRetry` + `.finally()`):**
  - `schedulePersistenceRecovery()` checks `if (stopped || recoveryTimer) return;`. If `inFlightRecoveryPromise` is non-null, it sets `pendingRecoveryRetry = true;` and returns.
  - `attemptPersistenceRecovery()` owns `inFlightRecoveryPromise` strictly in `.finally()`:
    - Clears `inFlightRecoveryPromise = null;`
    - Computes `shouldRetry = pendingRecoveryRetry || (!stopped && (!quotaPersistenceHealthy || state === 'QUOTA_PERSISTENCE_DEGRADED'))`
    - Clears `pendingRecoveryRetry = false;`
    - If `shouldRetry && !stopped && !recoveryTimer`, calls `schedulePersistenceRecovery()`.
  - `enterPersistenceDegraded()` and `applyQuotaCooldown()` check `stopped` before transitioning away from `STOPPED`, ensuring `stop()` during an in-flight recovery or deferred-retry window never overwrites `STOPPED` or schedules a deferred timer.

---

## 3. Mandatory Regression Tests (Scenarios F & G)

- **Scenario F (Test 12, `local-agent-client.test.js`):** Startup storage failure -> storage restored -> bootstrap `sendHeartbeat()` returns `429 Retry-After: 3600` while `persistQuotaState()` fails (`EACCES`) -> enters `QUOTA_PERSISTENCE_DEGRADED` (`running: false`, `online: false`, `quotaPersistenceRecovery.active: true`, `scheduler.activeCount() === 1`, `maxConcurrentTimers === 1`) -> storage restored without manual `start()`/`runOnce()` -> reconciles `3600s` cooldown (`QUOTA_DEGRADED`, `0` cloud calls before expiry) -> clock advances past expiry -> poll timer resumes `ONLINE` (`heartbeat: 1`, `claim: 1`, `syncMetadata: 1`, `inbox: 1`). Sub-check verified `stop()` during the in-flight deferred-retry window keeps `state === 'STOPPED'` and `scheduler.activeCount() === 0`.
- **Scenario G (Test 13, `local-agent-client.test.js`):** Active `5s` cooldown + storage failure -> storage restored -> recovery reconciles initial cooldown (`QUOTA_DEGRADED`, `0` cloud calls) -> initial cooldown expires -> `claim` returns `429 Retry-After: 3600` while `persistQuotaState()` fails (`ENOSPC`) -> enters `QUOTA_PERSISTENCE_DEGRADED` with recovery timer scheduled (`scheduler.activeCount() === 1`) -> storage restored without manual calls -> reconciles second `3600s` cooldown (`0` cloud calls before expiry) -> clock advances past second expiry -> resumes `ONLINE` cleanly (`claim: 2`, `syncMetadata: 2`, `inbox: 1`).

---

## 4. Full Verification Results

- **Sequential Node.js Suites (`12/12` = `123/123` PASS, `0` FAIL):**
  - `cua-proxy.test.js`: `17/17` | `core-foundation.test.js`: `17/17` | `evidence-collector.test.js`: `13/13` | `mcp-gateway.test.js`: `11/11` | `desktop-bridge.test.js`: `4/4` | `installer-rollback.test.js`: `14/14` | `mcp-http-adapter.test.js`: `15/15` | `mcp-always-on.test.js`: `6/6` | `mcp-cloud.test.js`: `5/5` | `mcp-cloud-nine-tools-and-security.test.js`: `4/4` | `local-agent-client.test.js`: `13/13` | `local-agent-service-integration.test.js`: `4/4`.
- **`.NET 10` Release (`Governance.V2.Desktop.sln`):** `11/11` PASS (`EXIT=0`).
- **Protected-Path, Secret & Link Checks:** `CORE_SRC_DIFF=0`, `BROKER_V1_DIFF=0`, `BROKER_STATE_EXISTS=True`, `BROKER_TEST_EXISTS=True`, `LIVE_INBOX_EXISTS=True`, `REAL_SECRET_HITS=0`, `BROKEN_LINKS=0`. *(Note: Git diff checks prove tracked repository paths are unchanged; path existence checks do not constitute byte-for-byte proof of external/ignored directories.)*

---

## 5. Independent Review & Remaining Owner-Controlled Gates

- **Independent Reentrancy Reviewer Verdict:** **`PASS`** — Independent Reviewer (`research` subagent) verified `git diff` against `1054d78`, `0` protected-path diffs, `pendingRecoveryRetry` + `.finally()` post-settlement recovery scheduling, `stop()` cancellation during the deferred-retry window, timer exclusivity, fail-closed cloud suppression, `24h` ceiling, Scenarios F & G (`local-agent-client.test.js` `13/13`), and canonical doc consistency (`123/123` Node, `11/11` `.NET 10`). *(Note: Formal Phase-level Independent Architect Review for `GATE-P1-G` remains pending live runtime gates.)*
- **Remaining Owner-Controlled Gates (Unchanged):**
  - `GATE-P1-A`: Owner `wrangler login`, D1 creation/migration, `wrangler secret put`, and `wrangler deploy`.
  - `GATE-P1-B`–`E`: Live ChatGPT Web OAuth consent, 9-tool individual execution, Local Agent offline/recovery, and CUA background UIA check.
  - `GATE-P1-F`: 24–72h live Free-tier production soak.
  - `GATE-P1-G`: Final Independent Architect Review and explicit Owner acceptance in `DECISION-LOG.md`.
