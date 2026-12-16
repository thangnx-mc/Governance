# GOV-P1-1.0 — Broker Task Lifecycle, Authorization & Failure Contract Audit

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Frozen Baseline Commit:** `4435f70ef9df564919a4ae9ffc459ba0f595e928`
- **Profile:** `C — HIGH-RISK / ARCHITECTURE` (**Read-only implementation and contract audit; no source/test/config changes**)

---

## 1. Frozen Baseline & Verified Blob SHAs

| Artifact | Verified Git Blob SHA | Modified? |
| --- | --- | --- |
| `docs/ROADMAP.md` | `294a123e933d035ac17d047816e3b31bd5819b5b` | Yes (`P0` status only) |
| `docs/PROJECT_CONTEXT.md` | `27407673223f6e056bafb81e0aad1df1ac60474c` | No |
| `docs/ARCHITECTURE.md` | `e0a5f7c4382d3ab1236221fceea3cd02dc072922` | No |
| `docs/GOVERNANCE_STANDARDS.md` | `e86ace96546f04faad357c5a8bc9bf6fb4225f6f` | No |
| `docs/TESTING_AND_EVIDENCE.md` | `7df23a9a7148c7b7b0ec41688805820f35f13b23` | No |
| `implementation/broker/src/broker.js` | `3dec76d5910283a6ac65b1230862c08af5e4cad1` | No |
| `implementation/broker/src/store.js` | `b54f64e758242aef97994c4a61fcd147a1ea457c` | No |
| `implementation/broker/src/webhook.js` | `14f1ef7ebdd8bde38d10d180d50a912282f407ed` | No |
| `implementation/broker/src/broker-mcp.js` | `95fbf310289a111d8b2b38aa300b888e637cb9d2` | No |
| `implementation/broker/test/phase1.test.js` | `64955ef7a1fc0f2568bcd785cdc6a5910c0b3cd8` | No |

---

## 2. Changed-File Inventory

- **Modified:** `docs/ROADMAP.md` (narrow `P0` status update to `COMPLETE` following Architect `PASS` on `GOV-ROADMAP-1.0`; overall product Owner acceptance remains `PENDING OWNER`).
- **Created:** `reports/agentloop/GOV-P1-1.0.md`.
- **Unchanged:** All Broker source files, test files, configuration, dependencies, and other canonical docs.

---

## 3. Complete Task State Transition Matrix (`store.js`, `broker.js`)

| Current State | Trigger / Action | Authorized Role (`broker.js`) | Preconditions (`store.js`) | Resulting State | Persisted Fields / Events | Failure Behavior | Source & Test Refs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| *(none)* | `POST /tasks` (`createTask`) | `owner` (`broker.js:271`) | `mode !== 'DISCUSS'`, non-empty unique `idempotencyKey`, `tasks.length < 50`, `<= 8 KB`, `<= 1 MB` peak | `AWAITING_APPROVAL` | `executionGen=0`, `leaseExpiresAt=null`, `task.created` + open `ownerAttention` | `400`, `409` dup, `413`, `429` | `store.js:931-993`; `P1-03`, `P1-08` (`[VERIFIED]`) |
| `AWAITING_APPROVAL` / `INTERRUPTED` | `POST /tasks/:id/approve` (`approveTask`) | `owner` (`broker.js:367`) | State in `{AWAITING_APPROVAL, INTERRUPTED}` (idempotent if `QUEUED`) | `QUEUED` | `cancelAckAt=null`, `interruptedReason=undefined`, `task.approved` + resolves attention | `404`, `409` | `store.js:1001-1036`; `P1-03`, `P1-05` (`[VERIFIED]`) |
| `QUEUED` | `GET /tasks/next` (`pullNextTask`) | `worker`, `owner` (`broker.js:226`) | `!paused`, first `QUEUED` task exists | `RUNNING` (or `null`) | `executionGen += 1`, `leaseExpiresAt = now + 120s`, `task.started` + open attention | Returns `{ task: null }` if paused/empty | `store.js:1090-1122`; `P1-03`, `P1-05` (`[VERIFIED]`) |
| `RUNNING` | `POST /tasks/:id/heartbeat` (`heartbeat`) | `worker`, `owner` (`broker.js:373`) | `state === RUNNING && executionGen === task.executionGen` | `RUNNING` | `leaseExpiresAt = now + 120s`, `updatedAt` | `409` stale gen / state | `store.js:1124-1139`; `P1-03`, `P1-11` (`[VERIFIED]`) |
| `RUNNING` | `POST /tasks/:id/result` (`reportResult`) | `worker`, `owner` (`broker.js:376`) | `state === RUNNING && executionGen === task.executionGen`, `<= 8 KB` | `COMPLETED` | `leaseExpiresAt=null`, `resultSummary` (sliced `4096`), `task.completed` + resolves attention | `409`, `413` | `store.js:1141-1177`; `P1-03`, `P1-09` (`[VERIFIED]`) |
| `RUNNING` | `POST /tasks/:id/cancel` (`requestCancel`) | `owner` (`broker.js:379`) | `state === RUNNING` (idempotent if `CANCELLING`) | `CANCELLING` | `task.cancel_requested` + relates/opens attention | `409` | `store.js:1179-1210`; `P1-03`, `P1-07` (`[VERIFIED]`) |
| `CANCELLING` | `POST /tasks/:id/cancel-ack` (`ackCancel`) | `worker`, `owner` (`broker.js:382`) | `state === CANCELLING && executionGen === task.executionGen` | `CANCELLING` | `cancelAckAt=nowIso` (worker acknowledgment only; not OS termination proof), `task.cancel_acked` (not idempotent at baseline) | `409` | `store.js:1212-1241`; `P1-03` (`[VERIFIED]`) |
| `CANCELLING` | `POST /tasks/:id/cancel-confirm` (`confirmCancel`) | `worker`, `owner` (`broker.js:390`) | `terminationVerifier` configured, `state === CANCELLING`, `gen` matches, `verifierResult.verified === true && active === false` | `CANCELLED` | `leaseExpiresAt=null`, `task.cancelled` + resolves attention | `409` if no verifier or mismatch | `broker.js:389-406`, `store.js:1243-1289`; `P1-03`, `P1-07` (`[VERIFIED]`) |
| `RUNNING` / `CANCELLING` | Lease expiry (`expireStaleLeases`) or restart (`loadAndRecover`) | `system` (`store.js:769-805, 870-915`) | `leaseExpiresAt <= now` or restart in `RUNNING`/`CANCELLING` | `INTERRUPTED` | `leaseExpiresAt=null`, `interruptedReason`, `task.interrupted` + open attention | Rollback on persist error | `store.js:769-805, 870-915`; `P1-05` (`[VERIFIED]`) |
| `AWAITING_APPROVAL` / `INTERRUPTED` | `POST /tasks/:id/abort` (`abortTask`) | `owner` (`broker.js:370`) | State in `{AWAITING_APPROVAL, INTERRUPTED}` | `FAILED` or `CANCELLED` | `leaseExpiresAt=null`, `task.failed` (open att) or `task.aborted` (resolve att) | `409` | `store.js:1038-1088`; `P1-03` (`[VERIFIED]`) |
| `FAILED` | `POST /tasks/:id/ack-failure` (`ackFailure`) | `owner` (`broker.js:385`) | `state === FAILED && executionGen === task.executionGen` | `FAILED` | `failureAudit`, `task.failure_acknowledged` + resolves attention (idempotent) | `409` | `store.js:1464-1510`; `EF-3` (`[VERIFIED]`) |
| `RUNNING` | **Worker execution failure (`RUNNING -> FAILED`)** | **MISSING** | **N/A** | **N/A** | **No worker failure endpoint exists** | **Must wait 120s for `INTERRUPTED`** | `store.js` / `broker.js` (`[VERIFIED]` absent) |

---

## 4. Authorization / RBAC Matrix (`broker.js:118-409`)

- **Roles:** `owner` (`BROKER_OWNER_TOKEN`), `worker` (`BROKER_API_TOKEN`), `pet` (`BROKER_PET_TOKEN`), authenticated via `timingSafeEqual` (`broker.js:118-127`) with loopback `Host` and no-`Origin` `403` enforcement (`broker.js:112-115, 195-205`).
- **`owner`-only:** `POST /tasks`, `POST /tasks/:id/approve`, `POST /tasks/:id/abort`, `POST /tasks/:id/cancel`, `POST /tasks/:id/ack-failure`, `POST /pause`, `GET/POST /subscriptions*`.
- **`worker` + `owner`:** `GET /tasks/next`, `POST /tasks/:id/heartbeat`, `POST /tasks/:id/result`, `POST /tasks/:id/cancel-ack`, `POST /tasks/:id/cancel-confirm`, `POST /events/subscribe`, `POST /events/unsubscribe`.
- **`owner` + `worker` + `pet`:** `GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`, `POST /consumers/:id/(ack|resync)` (strictly role-bound via `ROLE_TO_CONSUMER_ID`).
- **Key RBAC Observations:** `pet` is cleanly isolated from all task mutations (`EF-1`). `worker` cannot create, approve, abort, or ack-failure tasks, **nor** can `worker` report a `RUNNING -> FAILED` failure directly.

---

## 5. Lease & Execution Generation Analysis

- `LEASE_MS = 120 * 1000` (`store.js:40`). `pullNextTask()` (`store.js:1102`) increments `executionGen` atomically before `commitEnvelope()`.
- All worker mutations (`heartbeat`, `reportResult`, `ackCancel`, `confirmCancel`) validate `task.executionGen === executionGen` and return `HTTP 409` on mismatch (`[VERIFIED]` in `P1-05`, `P1-07`).
- **Critical Boundary:** `expireStaleLeases()` (`store.js:870-915`) and `loadAndRecover()` (`store.js:769-805`) recover **Broker task state** (`INTERRUPTED`), which fences stale writes but **does not terminate OS processes**.

---

## 6. Failure Reporting Analysis

- **Actual Contract:** There is **no** `POST /tasks/:id/fail` endpoint. `abortTask()` (`broker.js:370`, `store.js:1038`) is `owner`-only and rejects `RUNNING` tasks (`409`). `ackFailure()` (`broker.js:385`, `store.js:1464`) is `owner`-only and only audits tasks already in `FAILED`.
- **Gap:** A future Runner experiencing a CLI crash, non-zero exit, or `--print-timeout` (`exit 3`) cannot report an auditable `FAILED` transition with failure reason/evidence; it can only drop heartbeats and wait up to `120s` for `expireStaleLeases()` (`INTERRUPTED`), conflating explicit execution failure with silent Runner crash.

---

## 7. Cancellation & Termination Analysis

1. **Owner requests cancellation:** `POST /tasks/:id/cancel` (`RUNNING -> CANCELLING`, `broker.js:380`).
2. **Runner acknowledges cancellation:** `POST /tasks/:id/cancel-ack` records `cancelAckAt` (`CANCELLING`, `store.js:1212-1241`). `cancel-ack` only records a worker acknowledgment; it does **not** independently verify OS process termination.
3. **Independent termination verification:** `POST /tasks/:id/cancel-confirm` (`broker.js:389-406`) is callable by `worker` or `owner`, ignores `body.evidence` (`line 398`), and requires the Broker-configured trusted `options.terminationVerifier` to reach terminal `CANCELLED`. When `terminationVerifier` is not configured (`null` by default), `cancel-confirm` always returns **`409`**.
4. **Terminal `CANCELLED` commit:** `confirmCancel()` (`store.js:1243-1289`) verifies `{ verified: true, active: false, taskId, executionGen, requestId }` and commits `CANCELLED`.
5. **Race:** While in `CANCELLING`, `expireStaleLeases()` (`store.js:879`) still expires the task to `INTERRUPTED` after `120s` if `confirmCancel` has not completed.
6. **`abortTask()` scope:** `abortTask()` (`store.js:1038-1088`) only transitions `AWAITING_APPROVAL` or `INTERRUPTED`; it cannot directly terminate or cancel a `RUNNING` task.

---

## 8. Broker MCP Contract Analysis (`broker-mcp.js`)

| MCP Tool / Method | Mapped Broker REST | Classification | Schema / Behavior Notes |
| --- | --- | --- | --- |
| `broker_task_state` | `GET /tasks` or `GET /tasks/:id` | Read-only (`readOnlyHint: true`) | Consistent (`P1-04` `[VERIFIED]`). |
| `broker_next_task` | `GET /tasks/next` | Mutating (`readOnlyHint: false`) | **Mismatch:** Uses HTTP `GET` for a state-mutating claim (`QUEUED -> RUNNING`). |
| `broker_heartbeat` | `POST /tasks/:id/heartbeat` | Mutating (`readOnlyHint: false`) | Consistent. |
| `broker_report_result` | `POST /tasks/:id/result` | Mutating (`readOnlyHint: false`) | Consistent (`summary` `maxLength: 4096`). |
| `broker_cancel_ack` | `POST /tasks/:id/cancel-ack` | Mutating (`readOnlyHint: false`) | Consistent (note `store.ackCancel` is non-idempotent on `cancelAckAt`). |
| `broker_cancel_confirm` | `POST /tasks/:id/cancel-confirm` | Mutating (`readOnlyHint: false`) | **Mismatch:** Tool schema requires `evidence` (`verified`, `source`, `taskId`, `executionGen`), but `broker.js:398` ignores `body.evidence` completely and requires internal `terminationVerifier`. |
| `events/subscribe`, `events/unsubscribe` | `POST /events/subscribe`, `/unsubscribe` | Mutating JSON-RPC methods | Exposed via `handleMessage`, not `tools/list`; `ef51.test.js` `[VERIFIED]`. |

*(Note: Antigravity Desktop / CLI live integration with `broker-mcp.js` remains **`[NOT VERIFIED]`**.)*

---

## 9. Findings Summary

| Finding ID | Severity | Area | Current Behavior & Evidence | Gap / Risk | Required Correction | Blocks |
| --- | --- | --- | --- | --- | --- | --- |
| **`P1-F01`** | **HIGH** *(RESOLVED)* | Failure Reporting | No worker `FAILED` endpoint (`store.js:1038-1177`, `broker.js:361-388`, `[VERIFIED]`) | Runner cannot report CLI failure/timeout without waiting `120s` for `INTERRUPTED` | **RESOLVED** by `GOV-P1-1.1` + `GOV-P1-1.1-C1` (Architect `PASS`, Owner acceptance `PENDING OWNER`) | Resolved (`P3`/`P4` unblocked on failure API) |
| **`P1-F02`** | **HIGH** *(OPEN)* | Cancellation | `terminationVerifier` defaults to `null`; `cancel-confirm` (callable by `worker \| owner`) returns `409`; `cancel-ack` is acknowledgment-only; `abortTask()` rejects `RUNNING` (`broker.js:149, 391-393`, `store.js:1038-1043`, `[VERIFIED]`) | `CANCELLING` cannot reach `CANCELLED` without a Broker-configured trusted `terminationVerifier` (remains `OPEN` and deferred to `P4`) | **OPEN — HIGH:** Design/wire a Broker-trusted `terminationVerifier` for Runner Job Objects in `P4` | **`P4`** |
| **`P1-F03`** | **MEDIUM** *(RESOLVED — residual retry limitation recorded)* | MCP / REST Contract | `broker_cancel_confirm` requires `evidence` that `broker.js:398` ignores; `GET /tasks/next` mutates state (`broker.js:225`, `broker-mcp.js:68-92, 138`, `[VERIFIED]` at baseline `4435f70`) | Misleading MCP schema; HTTP `GET` retry hazard on task claim | **RESOLVED** by `GOV-P1-1.3` + `GOV-P1-1.3-C1` (Architect `PASS`, Owner acceptance `PENDING OWNER`): canonical method is `POST /tasks/next`, deprecated `GET` alias retained for compatibility. **Residual limitation:** request-level idempotency/deduplication and response replay are **NOT implemented**; a retry after a lost claim response may claim another queued task (for future Runner retry design). | Resolved (residual limitation for `P3`/`P4` Runner retry design) |
| **`P1-F04`** | **MEDIUM** *(RESOLVED)* | Queue / Health | `GET /tasks/next` returns `{ task: null }` for both `paused` and empty queue (`store.js:1092-1094`); no `/runner/health` (`broker.js`, `[VERIFIED]`) | Runner cannot distinguish paused Broker from idle queue without extra `GET /health` | **RESOLVED** by `GOV-P1-1.3` (`paused` boolean on `/tasks/next`; Architect `PASS`, Owner acceptance `PENDING OWNER`; `/runner/health` deferred to `P4` Runner work) | Resolved |
| **`P1-F05`** | **LOW** *(RESOLVED)* | Idempotency / Truncation | `ackCancel` appends duplicate `task.cancel_acked` events (`store.js:1212-1241`); `reportResult` silently slices `resultSummary` at `4096` (`store.js:1152`) | Duplicate `cancel-ack` event churn; silent truncation | **RESOLVED** by `GOV-P1-1.1` (`ackCancel` made idempotent; Architect `PASS`, Owner acceptance `PENDING OWNER`) | Resolved |
| **`P1-F06`** | **INFO** *(OPEN / DEFERRED)* | Lease vs. OS Process | `expireStaleLeases()` (`store.js:870-915`) recovers task state (`INTERRUPTED`) only (`[VERIFIED]`) | Must not be treated as proof of OS process termination | **OPEN / DEFERRED:** OS process termination and Runner supervision remain future work (`P3`–`P4`) | **`P3` & `P4`** |

---

## 10. Near-Unattended Readiness & Prioritized Follow-Up Tasks

- **Historical Baseline Assessment (`4435f70ef9df564919a4ae9ffc459ba0f595e928`):** At the original audit baseline, the Broker core was strong on `executionGen` fencing, atomic persistence, RBAC, and Event Foundation quotas, but lacked worker failure reporting (`P1-F01`), `terminationVerifier` (`P1-F02`), and MCP/claim cleanup (`P1-F03`–`P1-F05`).
- **Current Reconciled Status (Post-`GOV-P1-1.1` / `GOV-P1-1.3`):** `P1-F01`, `P1-F03` (with the residual non-idempotent retry limitation noted above), `P1-F04`, and `P1-F05` are **RESOLVED** (`GOV-P1-1.1`/`1.1-C1` and `GOV-P1-1.3`/`1.3-C1` completed and Architect-reviewed `PASS`; Owner acceptance remains `PENDING OWNER`). **`P1-F02` (`OPEN — HIGH`) remains open and assigned to `P4`**, and **`P1-F06` (`OPEN / DEFERRED`) remains deferred to `P3`–`P4`**. `P3`/`P4` Runner execution remains **NOT AUTHORIZED**.

| Priority | Task ID | Profile | Objective & Current Status | Dependencies | Target / Blocks |
| --- | --- | --- | --- | --- | --- |
| **1 (Completed)** | `GOV-P1-1.1` (+ `C1`) | `C` | Implemented `executionGen`-fenced `POST /tasks/:id/fail` (`worker \| owner`) + `ackCancel` idempotency + tests (**Completed; Architect `PASS`; Owner `PENDING OWNER`**) | `GOV-P1-1.0` | Resolves `P1-F01`, `P1-F05` |
| **2 (Open Blocker)** | `GOV-P1-1.2` | `C` | Define & implement Broker `terminationVerifier` interface for Runner Job Object cancellation (`cancel-confirm`) (**`OPEN — HIGH`**) | `GOV-P1-1.0` | **`P4`** (`P1-F02`) |
| **3 (Completed)** | `GOV-P1-1.3` (+ `C1`) | `B` | Aligned `broker_cancel_confirm` schema/description, introduced canonical `POST /tasks/next`, exposed `paused` metadata, and documented non-idempotent retry semantics (**Completed; Architect `PASS`; Owner `PENDING OWNER`**) | `GOV-P1-1.0` | Resolves `P1-F03`, `P1-F04` (residual retry limitation for `P3`/`P4` Runner design) |

---

## 11. Non-Destructive Test Execution Evidence (Independently Executed)

- **Command 1:** `Set-Location C:\PROJECT\Governance\implementation\broker; node --test test\ef51.test.js`
  - **Exit Code:** `0` (`7/7 PASS`, `1883.9698 ms`)
- **Command 2:** `Set-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js`
  - **Exit Code:** `0` (`28/28 PASS`: `P1-01`–`P1-13`, `EF-1`–`EF-4.4.1`)

---

## 12. `AC-01`–`AC-12` Results, Git Handoff & Boundary Statement

- **`AC-01`–`AC-12`:** All 12 acceptance criteria satisfied (`git diff --check` exit `0`, only `docs/ROADMAP.md` and `reports/agentloop/GOV-P1-1.0.md` changed, pushed to `origin/main` with `HEAD == origin/main` and clean working tree).
- **Explicit Boundary Statement:** This audit does **not** implement or authorize unattended Runner execution (`DEC-11` remains unapproved). Independent Architect review and Owner acceptance remain separate.
