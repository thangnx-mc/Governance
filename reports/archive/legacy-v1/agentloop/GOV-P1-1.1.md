# GOV-P1-1.1 — Broker Worker Failure Reporting & Cancellation Acknowledgment Hardening

## 1. Task Metadata

- **Task ID:** `GOV-P1-1.1`
- **Profile:** `C — HIGH-RISK / STATE-MACHINE`
- **Baseline Commit:** `6858aa882dd9d3d676620a646513995369884cf9` (`HEAD == origin/main`, clean working tree)
- **Branch:** `main`
- **Status:** `IMPLEMENTATION COMPLETE / AUTOMATED TESTS PASS` (pending independent Architect review and Owner acceptance)

---

## 2. Frozen Baseline & Blob SHAs

Verified prior to any edits (`git rev-parse HEAD`, `git rev-parse origin/main`, `git ls-files -s`):

| File | Baseline Blob SHA |
| --- | --- |
| `implementation/broker/src/broker.js` | `3dec76d5910283a6ac65b1230862c08af5e4cad1` |
| `implementation/broker/src/store.js` | `b54f64e758242aef97994c4a61fcd147a1ea457c` |
| `implementation/broker/src/broker-mcp.js` | `95fbf310289a111d8b2b38aa300b888e637cb9d2` |
| `implementation/broker/test/phase1.test.js` | `64955ef7a1fc0f2568bcd785cdc6a5910c0b3cd8` |
| `implementation/broker/test/ef51.test.js` | `e1fe14ace68ecb00d99bbcb58c9fdad0f7f4c94d` |
| `reports/agentloop/GOV-P1-1.0.md` | `4bf83dfbd4dde81903ae275990378e814b9f0ffb` |
| `docs/ROADMAP.md` | `7dccf216255e2def3d43789dbbdecc0c26f223da` |

---

## 3. Changed-File Inventory

| File | Change Summary |
| --- | --- |
| `implementation/broker/src/store.js` | Added `MAX_FAILURE_REASON_BYTES` (`256`), `MAX_FAILURE_ERROR_CODE_BYTES` (`64`), `failTask()`, and idempotent guard in `ackCancel()`. |
| `implementation/broker/src/broker.js` | Added `POST /tasks/:id/fail` route (`worker \| owner`) wired to `store.failTask()`. |
| `implementation/broker/src/broker-mcp.js` | Added mutating `broker_report_failure` MCP tool mapped to `POST /tasks/:id/fail`. |
| `implementation/broker/test/phase1.test.js` | Updated `P1-04` tool count (`7` tools) and added `P1-14` (worker failure reporting + MCP parity) and `P1-15` (idempotent cancellation acknowledgment). |
| `reports/agentloop/GOV-P1-1.0.md` | Clarified `cancel-ack`, `cancel-confirm`, `abortTask()`, and `P1-F02` semantics without rewriting historical findings. |
| `docs/ROADMAP.md` | Added `GOV-P1-1.1` progress note under `P1` while keeping `P1-F02` and unattended Runner open/unapproved. |
| `reports/agentloop/GOV-P1-1.1.md` | Created this implementation report. |

*(Unmodified baseline file: `implementation/broker/test/ef51.test.js`.)*

---

## 4. New Failure API Contract (`POST /tasks/:id/fail`)

- **Endpoint:** `POST /tasks/:id/fail`
- **Request Body:**
  - `executionGen` (**required**): positive integer (`>= 1`) matching `task.executionGen`.
  - `reason` (**required**): non-empty trimmed string, `<= 256` UTF-8 bytes (`MAX_FAILURE_REASON_BYTES`).
  - `errorCode` (*optional*): non-empty trimmed string matching `/^[A-Za-z0-9_.:-]+$/`, `<= 64` UTF-8 bytes (`MAX_FAILURE_ERROR_CODE_BYTES`).
  - `exitCode` (*optional*): integer (`Number.isInteger`).
- **Response (`200 OK`):** `{ "task": { ... } }` with `state: "FAILED"`, `leaseExpiresAt: null`, and persisted `failureDetails`.
- **Error Responses:**
  - `400`: invalid `executionGen` (`< 1` or non-integer), missing/empty/non-string `reason`, invalid `errorCode`, or non-integer `exitCode`.
  - `403`: unauthorized role (e.g., `pet`).
  - `404`: unknown task ID.
  - `409`: task is not in `RUNNING` state, or `executionGen !== task.executionGen`.
  - `413`: `reason > 256` bytes, `errorCode > 64` bytes, or serialized task metadata `> 8 KB` (`MAX_TASK_BYTES`).

---

## 5. Authorization Matrix (`POST /tasks/:id/fail`)

| Role | Token Source | Allowed | Notes |
| --- | --- | --- | --- |
| `worker` | `BROKER_API_TOKEN` | **Yes** | `reportedBy` recorded as `'worker'`. |
| `owner` | `BROKER_OWNER_TOKEN` | **Yes** | `reportedBy` recorded as `'owner'`. |
| `pet` | `BROKER_PET_TOKEN` | **No (`403`)** | Rejected via `requireRoles('worker', 'owner')`. |

---

## 6. State Transition & Persistence Behavior

- **Allowed Transition:** `RUNNING -> FAILED` only (when `task.executionGen === executionGen`).
- **Atomic Persistence (`store.failTask`):**
  1. Validates `executionGen`, `reason`, and optional `errorCode`/`exitCode` bounds.
  2. Runs `expireStaleLeases()`, locates task via `findTask(id)`, and enforces `state === STATES.RUNNING` and `executionGen === task.executionGen`.
  3. Sets `state = STATES.FAILED`, `leaseExpiresAt = null`, `updatedAt = nowIso`, and `failureDetails = { taskId, executionGen, reportedBy, reportedAt, reason, [errorCode], [exitCode], processTerminationVerified: false }`.
  4. Resolves the open `RUNNING` `ownerAttention` item for `(taskId, executionGen)` and appends one `task.failed` event (`attentionAction: 'open'`, `stateAtEmit: 'FAILED'`, `severity: 'error'`, `requiresOwnerAction: true`).
  5. Commits atomically via `commitEnvelope(nextState)` and logs `task_failed`.
- **Semantics:**
  - Does **not** automatically requeue failed tasks.
  - Does **not** claim OS process termination (`processTerminationVerified: false`).
  - Owner acknowledgment remains a separate operation via `POST /tasks/:id/ack-failure`.

---

## 7. Cancellation Idempotency Behavior (`ackCancel`)

- `store.ackCancel(id, executionGen)` first calls `expireStaleLeases()`, finds the task, and enforces `task.state === STATES.CANCELLING && task.executionGen === executionGen` (throwing `409` on wrong state or stale generation).
- If `task.cancelAckAt !== null && task.cancelAckAt !== undefined`, `ackCancel` returns the existing `task` immediately without modifying `cancelAckAt`, appending another `task.cancel_acked` event, or calling `commitEnvelope`.
- `pullNextTask()` and `approveTask()` continue resetting `cancelAckAt = null`, so an acknowledgment from an older generation cannot affect a newer generation.
- `cancelAckAt` remains an acknowledgment timestamp only (not independent OS process termination proof). `cancel-confirm` and `options.terminationVerifier` were not altered.

---

## 8. MCP Exposure Decision

- **Decision:** Exposed `broker_report_failure` in `implementation/broker/src/broker-mcp.js` (`annotations: { readOnlyHint: false }`).
- **Contract:** Requires `taskId`, `executionGen`, and `reason` (optional `errorCode`, `exitCode`); maps directly to `POST /tasks/:id/fail` using existing `BROKER_API_TOKEN` authentication and propagates Broker HTTP errors as MCP `isError: true` results.
- This keeps the worker MCP surface symmetric with `broker_report_result` without adding unrelated capabilities.

---

## 9. Test Evidence

1. **Command:** `Set-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js`
   - **Exit Code:** `0`
   - **Result:** `30/30 PASS` (`P1-01`–`P1-15`, `EF-1`–`EF-4.4.1`), including:
     - `P1-04`: `stdio initialize, 7 exact tools/list schemas, broker_task_state call`
     - `P1-14`: `POST /tasks/:id/fail` worker/owner auth, `pet` `403`, wrong-gen/non-`RUNNING` `409`, unknown `404`, invalid inputs `400`, excessive bounds `413`, restart persistence, `task.failed` event + `ownerAttention`, `ack-failure`, stale-gen fencing, and `broker_report_failure` MCP parity.
     - `P1-15`: `cancel-ack` first ack, idempotent repeat (single event, immutable `cancelAckAt`), stale gen/wrong state `409`, non-terminal `CANCELLING` preservation, and cross-generation isolation.
2. **Command:** `Set-Location C:\PROJECT\Governance\implementation\broker; node --test test\ef51.test.js`
   - **Exit Code:** `0`
   - **Result:** `7/7 PASS` (`1743.2099 ms`).

---

## 10. Acceptance Criteria (`AC-01`–`AC-12`)

| Criterion | Status | Evidence |
| --- | --- | --- |
| `AC-01` Frozen Baseline | `PASS` | `HEAD == origin/main == 6858aa882dd9d3d676620a646513995369884cf9`; clean tree; blob SHAs recorded. |
| `AC-02` Scope Integrity | `PASS` | Only authorized files in Section 4 modified. |
| `AC-03` Worker Failure API | `PASS` | `POST /tasks/:id/fail` implemented with `worker \| owner` RBAC (`pet` `403`). |
| `AC-04` Generation Fencing | `PASS` | Stale `executionGen` rejected `409` (`P1-14`). |
| `AC-05` Atomic Failure Transition | `PASS` | `RUNNING -> FAILED` persists `failureDetails`, clears lease, emits `task.failed`, updates `ownerAttention` (`P1-14`). |
| `AC-06` Failure Semantics | `PASS` | `processTerminationVerified: false`; no auto-requeue; separate `ack-failure` (`P1-14`). |
| `AC-07` Cancellation Idempotency | `PASS` | Duplicate `cancel-ack` returns existing task, preserves `cancelAckAt`, emits 1 event (`P1-15`). |
| `AC-08` MCP Consistency | `PASS` | `broker_report_failure` schema, `readOnlyHint: false`, and REST mapping verified (`P1-04`, `P1-14`). |
| `AC-09` Regression | `PASS` | `phase1.test.js` `30/30 PASS`; `ef51.test.js` `7/7 PASS`. |
| `AC-10` Audit Accuracy | `PASS` | `GOV-P1-1.0.md` cancellation semantics clarified without rewriting historical facts. |
| `AC-11` Documentation Quality | `PASS` | `git diff --check` verified prior to commit. |
| `AC-12` Git Handoff | `PASS` | Implementation commit `3fdfb409c0a3a04f4adde49215476fe5ebc0c78c` pushed to `origin/main`; `HEAD == origin/main` and clean working tree (Agent-reported evidence; not independently verified by Architect). |

---

## 11. Commit & Push Verification

- **Implementation Commit:** `3fdfb409c0a3a04f4adde49215476fe5ebc0c78c` on `main` (`GOV-P1-1.1: implement worker failure reporting and idempotent cancel-ack`).
- **Push & Tree Verification (Agent-reported evidence):** Pushed to `origin/main`; `git rev-parse HEAD` and `git rev-parse origin/main` both returned `3fdfb409c0a3a04f4adde49215476fe5ebc0c78c`, and `git status --short` returned a clean working tree. Local working-tree state is Agent-reported evidence and is not claimed as independently verified by the Architect.

---

## 12. Remaining Blockers & Governance Status

- **`P1-F02` (HIGH — Blocker for `P4`):** `options.terminationVerifier` remains unconfigured (`null` by default), so `POST /tasks/:id/cancel-confirm` continues to fail closed with `409` until a separately verified termination-verification implementation is completed in a future task (`GOV-P1-1.2`).
- **`P1-F03` / `P1-F04`:** `broker_cancel_confirm` schema/REST mismatch and `GET /tasks/next` / `/runner/health` remain open for subsequent `P1` cleanup.
- **Unattended Runner & `DEC-11`:** **Unattended Runner execution remains NOT IMPLEMENTED and NOT APPROVED.** `DEC-11` is not claimed. Independent Architect review remains mandatory.
