# GOV-P1-1.3 — Broker MCP Contract & Queue Status Cleanup

## 1. Task Metadata

- **Task ID:** `GOV-P1-1.3`
- **Profile:** `B — Standard Implementation`
- **Baseline Commit:** `aca8e46c9fce25b5775669e932d5f259116de78f` (`HEAD == origin/main`, clean working tree)
- **Branch:** `main`
- **Completion Status:** Implementation and automated verification complete; independent Architect review and Owner acceptance remain separate.

---

## 2. Frozen Baseline & Blob SHAs

Verified prior to editing (`git rev-parse HEAD`, `git rev-parse origin/main`, `git ls-files -s`):

| File | Baseline Blob SHA |
| --- | --- |
| `implementation/broker/src/broker.js` | `7f7e673df02fe4046d662fe14e98915e8c5d425d` |
| `implementation/broker/src/broker-mcp.js` | `494a613d3db4fc686e1f70454c2b635afa5661c5` |
| `implementation/broker/test/phase1.test.js` | `d353bec80ea7c36c5a8536a641d857cdfac23937` |
| `implementation/broker/test/ef51.test.js` | `e1fe14ace68ecb00d99bbcb58c9fdad0f7f4c94d` |
| `reports/agentloop/GOV-P1-1.0.md` | `ea2364b1b91564c262660e5767d3c5ca83069036` |
| `docs/ROADMAP.md` | `c46ce36fbd98fcd80031dd42ec89ee992ce378a6` |

---

## 3. Changed-File Inventory

| File | Change Summary |
| --- | --- |
| `implementation/broker/src/broker.js` | Added canonical `POST /tasks/next`, kept `GET /tasks/next` as a deprecated alias (`Deprecation: true` header), and returned `{ task, paused }` using `store.getState().paused`. |
| `implementation/broker/src/broker-mcp.js` | Removed unused `evidence` from `broker_cancel_confirm` schema/callTool, updated description, and switched `broker_next_task` to `POST /tasks/next`. |
| `implementation/broker/test/phase1.test.js` | Added `headers: res.headers` to `httpReq` and added `P1-16` covering `P1-F03` and `P1-F04`. |
| `reports/agentloop/GOV-P1-1.0.md` | Narrowly noted `GOV-P1-1.3` follow-up status on `P1-F03` and `P1-F04` (pending Architect review). |
| `docs/ROADMAP.md` | Added `GOV-P1-1.3` progress note under `P1` (pending Architect review and Owner acceptance). |
| `reports/agentloop/GOV-P1-1.3.md` | Created this implementation report. |

*(Unmodified baseline file: `implementation/broker/test/ef51.test.js`.)*

---

## 4. Exact REST & MCP Contracts (Before vs. After)

### 4.1 `broker_cancel_confirm` (`implementation/broker/src/broker-mcp.js`)

- **Before:**
  - `inputSchema.properties` included `taskId`, `executionGen`, and `evidence` (object with `verified`, `source`, `taskId`, `executionGen`, `requestId`).
  - `inputSchema.required` was `['taskId', 'executionGen', 'evidence']`.
  - `callTool()` sent `{ executionGen: args.executionGen, evidence: args.evidence }` to `POST /tasks/:id/cancel-confirm` (where `broker.js` ignored `body.evidence`).
- **After:**
  - `inputSchema.properties` contains only `taskId` (`string`) and `executionGen` (`integer`, `minimum: 1`).
  - `inputSchema.required` is `['taskId', 'executionGen']` (`additionalProperties: false`).
  - `description` states: `Request Broker-owned independent termination verification to transition CANCELLING -> CANCELLED. Broker invokes its own trusted internal terminationVerifier and fails closed when none is configured.`
  - `callTool()` sends `{ executionGen: args.executionGen }` to `POST /tasks/:id/cancel-confirm`.
  - REST route `POST /tasks/:id/cancel-confirm`, `worker | owner` RBAC, `options.terminationVerifier` invocation, and `409` fail-closed behavior remain unchanged.

### 4.2 Task Claim (`POST /tasks/next`, `GET /tasks/next`, `broker_next_task`)

- **Before:**
  - Only `GET /tasks/next` existed, returning `{ task }`.
  - `broker_next_task` called `GET /tasks/next`.
- **After:**
  - **`POST /tasks/next`** is the canonical state-mutating task-claim endpoint (`worker | owner`), returning `200 { task, paused }`.
  - **`GET /tasks/next`** is retained temporarily as a backward-compatible deprecated alias (`Deprecation: true` response header, same `worker | owner` RBAC and `{ task, paused }` payload).
  - **`broker_next_task`** calls `POST /tasks/next`.

### 4.3 Task Claim Retry Semantics & Non-Idempotency (`POST /tasks/next`)

- `POST /tasks/next` is a **state-mutating claim operation**, not a request-idempotent endpoint.
- Repeating a `POST /tasks/next` request executes a new claim operation rather than an idempotent replay.
- If a client sends `POST /tasks/next`, the Broker commits the claim (`QUEUED -> RUNNING`), and the HTTP response is lost before reaching the client, retrying the same `POST` request may claim another queued task.
- The current implementation has **no** request ID, claim idempotency key, or response-replay cache for task claims.
- The existing single-claim test (`P1-16`) proves that a task is not claimed twice after transitioning to `RUNNING`; it does **not** prove that retrying the same HTTP request returns the original claim response.

---

## 5. Backward-Compatibility Decision

- `GET /tasks/next` is preserved as a deprecated alias with `Deprecation: true` so existing clients or tests that have not yet migrated to `POST /tasks/next` continue to function without breakage during `P1`.
- Adding `paused` alongside `task` in `{ task, paused }` preserves compatibility for clients that only inspect `response.task`.

---

## 6. Paused Metadata Semantics

- `broker.js` derives `paused` directly from `Boolean(store.getState().paused)` inside `handleClaimNextTask()` without duplicating pause state.
- **Paused + queued task:** `store.pullNextTask()` returns `null` without claiming any task (`state` stays `QUEUED`, `executionGen` stays `0`), and Broker returns `{ task: null, paused: true }`.
- **Unpaused + empty queue:** returns `{ task: null, paused: false }`.
- **Unpaused + queued task:** claims the first `QUEUED` task (`QUEUED -> RUNNING`, `executionGen += 1`) and returns `{ task, paused: false }`. A subsequent claim cannot claim the same task twice.

---

## 7. Test Evidence

1. **Command:** `Set-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js`
   - **Exit Code:** `0`
   - **Result:** `31/31 PASS` (`P1-01`–`P1-16`, `EF-1`–`EF-4.4.1`), including `P1-16`:
     - Exact `broker_cancel_confirm` schema (`required: ['taskId', 'executionGen']`, no `evidence` property, `readOnlyHint: false`).
     - Spy HTTP server verifying `broker_next_task` sends `POST /tasks/next` and `broker_cancel_confirm` sends `POST /tasks/:id/cancel-confirm` with `{ executionGen }` and no `evidence`.
     - `POST /tasks/next` and deprecated `GET /tasks/next` (`Deprecation: true`) RBAC (`pet` `403`), `{ task: null, paused: false }` on empty unpaused queue, `{ task: null, paused: true }` with zero task claim when paused, single-claim `executionGen` increment on unpaused queued tasks, `409` fail-closed `cancel-confirm` without verifier, and `200 CANCELLED` with configured trusted verifier.
2. **Command:** `Set-Location C:\PROJECT\Governance\implementation\broker; node --test test\ef51.test.js`
   - **Exit Code:** `0`
   - **Result:** `7/7 PASS` (`1784.3244 ms`).
3. **Command:** `git diff --check`
   - **Exit Code:** `0`.

---

## 8. Acceptance Criteria (`AC-01`–`AC-12`)

| ID | Result | Evidence |
| --- | --- | --- |
| `AC-01` | `PASS` | Baseline `aca8e46c9fce25b5775669e932d5f259116de78f` and all 6 blob SHAs verified. |
| `AC-02` | `PASS` | Only authorized files modified (`broker.js`, `broker-mcp.js`, `phase1.test.js`, `GOV-P1-1.0.md`, `ROADMAP.md`, `GOV-P1-1.3.md`). |
| `AC-03` | `PASS` | `broker_cancel_confirm` schema requires `['taskId', 'executionGen']` without `evidence` (`P1-16`). |
| `AC-04` | `PASS` | `callTool()` no longer forwards `evidence` (`P1-16` HTTP spy verification). |
| `AC-05` | `PASS` | Missing `terminationVerifier` fails closed (`409`); configured verifier reaches `CANCELLED` (`P1-16`). |
| `AC-06` | `PASS` | `POST /tasks/next` implemented as canonical task-claim endpoint (`P1-16`). |
| `AC-07` | `PASS` | `GET /tasks/next` retained with `Deprecation: true` header and documented as deprecated. |
| `AC-08` | `PASS` | `broker_next_task` uses `POST /tasks/next` (`P1-16`). |
| `AC-09` | `PASS` | `/tasks/next` returns accurate boolean `paused` for paused, empty, and active queues (`P1-16`). |
| `AC-10` | `PASS` | No task claimed while paused; `executionGen` increments once per claim; no double-claim (`P1-16`). |
| `AC-11` | `PASS` | `phase1.test.js` `31/31 PASS` (exit `0`); `ef51.test.js` `7/7 PASS` (exit `0`). |
| `AC-12` | `PASS` | Consolidated commit, push to `origin/main`, `HEAD == origin/main`, and clean tree verified in handoff. |

---

## 9. Remaining Blockers & Limitations

- **`P1-F02` (HIGH — Blocker for `P4`):** `options.terminationVerifier` remains `null` by default; `POST /tasks/:id/cancel-confirm` fails closed with `409` until `GOV-P1-1.2` / `P4` termination verification is designed and verified.
- **Task Claim Retry Limitation (Future Runner Integration):** `POST /tasks/next` has no request-level idempotency key or response replay mechanism; lost claim responses followed by blind client retries can claim an additional queued task while the first claimed task remains `RUNNING` until lease expiry. Future Runner integration must account for this boundary.
- **Unattended Runner & `DEC-11`:** Unattended Runner execution remains **NOT IMPLEMENTED and NOT AUTHORIZED**.
- **Git Handoff:** Single consolidated commit on `main`, pushed to `origin/main` with `HEAD == origin/main` and clean working tree (Agent-reported evidence; independent Architect review remains separate).
