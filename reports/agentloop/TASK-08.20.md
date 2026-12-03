# TASK-08.20 — Independent Broker Phase 1 Audit

- **Date:** 2026-12-03
- **Audit Scope:** Audit-only inspection of `C:\PROJECT\broker-test` (Phase 1) and Governance baseline. No source files, tests, or configurations were modified.
- **Governance Baseline Observed:** `037b676e12491647b70cf63c658169a9926ca83b` (`TASK-08.18.md`). *(Discrepancy noted: prompt referenced `98e6ad43f44aca905cd4cb6603b290030e174ad9` and `TASK-08.19.md`, neither of which exists on Governance `main`.)*

---

## 1. Executive Summary

The Phase 1 Broker and `broker-mcp` implementation in `C:\PROJECT\broker-test` satisfies all core Phase 1 architectural, security, lifecycle, persistence, 1 MB peak-quota, and MCP stdio integration requirements. All 13 automated regression suites (`P1-01` through `P1-13`) and a live black-box 6-tool MCP-to-Broker end-to-end run passed with zero Critical, High, or Medium findings. Two Low input-validation findings (malformed URI percent-encoding / non-object JSON returning `500` instead of `400`, and missing client-side `inputSchema` validation in `broker-mcp.js`) and known platform/durability limitations (no `fsync`, Windows non-interactive `SIGINT` behavior) are documented below. **Final Verdict: PASS.**

---

## 2. Exact Files Inspected

- `C:\PROJECT\broker-test\src\broker.js` (lines `1–211`)
- `C:\PROJECT\broker-test\src\broker-mcp.js` (lines `1–216`)
- `C:\PROJECT\broker-test\src\store.js` (lines `1–455`)
- `C:\PROJECT\broker-test\test\phase1.test.js` (lines `1–869`)
- `C:\PROJECT\broker-test\README.md` (lines `1–15`)
- `C:\PROJECT\Governance\reports\agentloop\TASK-08.10.md` through `TASK-08.18.md` (`TASK-08.19.md` absent)

---

## 3. Source-Level Findings

| Requirement | Implementation Evidence | Status |
| :--- | :--- | :--- |
| Canonical 8-state lifecycle | `STATES` in `src/store.js:6-15` (`AWAITING_APPROVAL`, `QUEUED`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, `COMPLETED`, `CANCELLED`, `FAILED`) | **PASS** |
| Owner Approval gate | `createTask` enters `AWAITING_APPROVAL` (`src/store.js:214`); `pullNextTask` only pulls `QUEUED` (`src/store.js:289`); `approveTask` requires `AWAITING_APPROVAL` or `INTERRUPTED` (`src/store.js:252`) | **PASS** |
| `executionGen` & stale rejection | Incremented on `pullNextTask` (`src/store.js:296`); checked in `heartbeat` (`310`), `reportResult` (`324`), `ackCancel` (`367`), `confirmCancel` (`387`) | **PASS** |
| 120s lease & heartbeat | `LEASE_MS = 120 * 1000` (`src/store.js:25`); `expireStaleLeases` transitions expired `RUNNING`/`CANCELLING` to `INTERRUPTED` (`src/store.js:150-177`) | **PASS** |
| STOP fail-closed behavior | `broker.js:146-148` rejects `cancel-confirm` with `409` when `terminationVerifier` is `null`; `body.evidence` ignored (`153-160`) | **PASS** |
| Auth & Host/Origin checks | `isAllowedHost` (`127.0.0.1:<port>` / `localhost:<port>`) + `origin !== undefined` -> `403` (`broker.js:71-86`); `timingSafeEqual` Bearer token -> `401` (`broker.js:76-91`) | **PASS** |
| Request & metadata limits | `MAX_BODY_BYTES = 64 * 1024` -> `413` (`broker.js:8, 25-37`); `MAX_TASK_BYTES = 8 * 1024` -> `413` (`store.js:20, 224, 334`); `MAX_TASKS = 50` -> `429` (`store.js:19, 204`) | **PASS** |
| Atomic persistence & rollback | All mutators use candidate-state persistence before updating live `tasks`/`paused` (`store.js:87-118`, `150-427`) | **PASS** |
| 1 MB peak quota & log cap | `persist()` enforces `currentStateDirBytes + temporaryFileBytes <= 1,048,576` before `.tmp` creation (`store.js:93-97`); `writeLog()` enforces `1 MB` + `<= 2 x 64 KB` (`store.js:59-88`) | **PASS** |
| Secret exclusion | Ephemeral/env token never logged or written to `tasks.json` (`P1-06`) | **PASS** |
| Restart recovery | `loadAndRecover()` reconciles `RUNNING`/`CANCELLING` to `INTERRUPTED` (`store.js:120-145`) | **PASS** |
| Governance baseline discrepancy | Prompt cited `TASK-08.19.md` and `98e6ad43f44aca905cd4cb6603b290030e174ad9`; Governance `main` is at `037b676e12491647b70cf63c658169a9926ca83b` (`TASK-08.18.md`) | **NOTE** |

---

## 4. Regression Test Results

- **Command:** `node test\phase1.test.js` (executed in `C:\PROJECT\broker-test`)
- **Exit Code:** `0`
- **Results (`P1-01` through `P1-13`):**
  - `P1-01`: **PASS** (`127.0.0.1:5761 bound, /health 200, closed cleanly`)
  - `P1-02`: **PASS** (`401 no/bad token, 403 bad Host/Origin, 413 >64KB`)
  - `P1-03`: **PASS** (`8-state transitions, 409 replay, fail-closed STOP without verifier, 50-task 429`)
  - `P1-04`: **PASS** (`stdio initialize, 6 exact tools/list schemas, broker_task_state call`)
  - `P1-05`: **PASS** (`restart -> INTERRUPTED, stale gen=1 409, re-approval -> gen=2 COMPLETED`)
  - `P1-06`: **PASS** (`logFiles=broker.log,broker.log.1, zero token persistence`)
  - `P1-07`: **PASS** (`concurrent 200/409->CANCELLED, gen-change 409, state-change 409, mismatched requestId 409->CANCELLING, completed-during-verify 409->COMPLETED`)
  - `P1-08`: **PASS** (`>8KB 413, non-terminal RUNNING/INTERRUPTED/CANCELLING preserved on FIFO prune, 1MB dir 429 at 1072389 bytes`)
  - `P1-09`: **PASS** (`oversized result 413 + persist-failure rollback in reportResult & confirmCancel + tmp cleanup`)
  - `P1-10`: **PASS** (`1MB hard cap enforced: fit=201 at 1045526B, exceed=429 at 1045526B, RUNNING preserved`)
  - `P1-11`: **PASS** (`persist-failure rollback verified in memory & disk for pullNextTask, heartbeat, requestCancel, setPaused`)
  - `P1-12`: **PASS** (`hard cap 1048555B <= 1048576B, logs<=2x64KB, dropped=45, RUNNING/CANCELLING/INTERRUPTED preserved`)
  - `P1-13`: **PASS** (`peak-quota reject 429 before .tmp, accept 201 with observedPeak=1045418B <= 1048576B, fail-cleanup consistent, non-terminal preserved`)

---

## 5. Six-Tool Verification Matrix (Live Black-Box E2E)

Executed against an isolated temporary Broker (`127.0.0.1:5761`, temporary `BROKER_STATE_DIR`, ephemeral token) via `src/broker-mcp.js` stdio:
- `initialize`: `protocolVersion: "2025-06-18"`
- `tools/list`: `6` tools verified with strict `additionalProperties: false` object schemas.
- Duplicate `idempotencyKey`: verified `409` rejection; unknown tool `broker_nonexistent`: verified `isError: true`.

| Tool | Valid Call Result | Invalid / Stale Call Result | Status |
| :--- | :--- | :--- | :--- |
| `broker_task_state` | `{}` -> `count: 0`; `{ taskId: t2 }` -> `state: "CANCELLING"` | `{ taskId: "nonexistent-id" }` -> `isError: true` | **PASS** |
| `broker_next_task` | `{}` -> pulled `t1` (`RUNNING`, `executionGen: 1`) and `t2` (`RUNNING`, `executionGen: 1`) | N/A | **PASS** |
| `broker_heartbeat` | `{ taskId: t1, executionGen: 1 }` -> `RUNNING` | `{ taskId: t1, executionGen: 99 }` -> `isError: true` | **PASS** |
| `broker_report_result` | `{ taskId: t1, executionGen: 1, summary: "audit-done" }` -> `COMPLETED` | `{ taskId: t1, executionGen: 99, summary: "stale" }` -> `isError: true` | **PASS** |
| `broker_cancel_ack` | `{ taskId: t2, executionGen: 1 }` -> `cancelAckAt` populated | `{ taskId: t2, executionGen: 99 }` -> `isError: true` | **PASS** |
| `broker_cancel_confirm` | Forged `evidence` (`verified: true, source: "backend_verifier"`) -> `isError: true` (`"Independent termination verifier is unavailable; task remains non-terminal."`); `t2` remained `CANCELLING` | Fail-closed verified | **PASS** |

Cleanup verified: `mcpExitCode: 0`, port `5761` released, temporary state directory deleted.

---

## 6. Security Findings with Severity

- **Critical:** None.
- **High:** None.
- **Medium:** None.
- **Low:**
  1. **Malformed URI / non-object JSON returns HTTP 500 instead of 400** (`src/broker.js:115, 120, 136`): `decodeURIComponent()` on malformed percent-encoding (e.g., `/tasks/%ZZ`) throws `URIError`, and non-object JSON (e.g., `null` on `POST /pause`) throws `TypeError` on `body.paused`; both fall through to `500 Internal error.` (`src/broker.js:167-173`) instead of `400 Bad Request`.
  2. **No client-side `inputSchema` validation in `broker-mcp.js`** (`src/broker-mcp.js:129-163`): `callTool()` forwards arguments directly to Broker HTTP endpoints without checking required fields/types locally; Broker server-side validation still rejects invalid/stale requests (`404`/`409`/`413`).
- **Informational:**
  1. Temporary-file + `renameSync` provides atomic path replacement, not hardware power-loss `fsync` durability (`src/store.js:90-115`).
  2. Windows non-interactive `child_process.kill('SIGINT')` terminates via `TerminateProcess` without running `process.once('SIGINT', shutdown)` (`src/broker.js:201-203`).

---

## 7. Persistence and Recovery Findings

- All state mutators (`createTask`, `approveTask`, `abortTask`, `pullNextTask`, `heartbeat`, `reportResult`, `requestCancel`, `ackCancel`, `confirmCancel`, `setPaused`, `expireStaleLeases`, `pruneTerminal`) build and persist candidate state before updating live in-memory state.
- `persist()` enforces `currentStateDirBytes + temporaryFileBytes <= 1,048,576` before creating `.tmp` and removes `.tmp` in `finally` on failure.
- `loadAndRecover()` reconciles `RUNNING` and `CANCELLING` tasks to `INTERRUPTED` (`broker_restart`) on startup.

---

## 8. Governance Pet Compatibility Assessment

- **Existing read-only endpoints/tools:** `GET /tasks` (`{ paused, count, tasks: [{ id, state, executionGen }] }`), `GET /tasks/:id` (full task object), `GET /health` (`{ ok, paused, count }`), and MCP `broker_task_state` can provide coarse queue/task snapshots.
- **Missing capabilities for a Pet Controller:**
  - **Bounded event history:** No HTTP/MCP event log exists; `logs/broker.log` is internal disk text only.
  - **Stable event IDs:** Log lines have timestamps only, no monotonic event IDs or cursors.
  - **Separate Pet acknowledgement/read state:** Not present in `store.js`; keeping Pet read/ack state separate from task state will require either Pet-local state or a dedicated Broker read-only event/cursor endpoint.
  - **Conclusion:** A new authenticated read-only endpoint (e.g., bounded event ring-buffer with monotonic `eventId` and `GET /events?since=<id>`) should be designed in the Governance Pet / Phase 2–3 phase if event-driven Pet notifications are required.

---

## 9. Known Limitations and Unverified Claims

1. Hardware power-loss durability is **not** guaranteed (`fsync` not implemented).
2. Graceful `SIGINT`/`SIGTERM` signal-handler execution on Windows could not be verified non-interactively via `child_process.kill()`.
3. `TASK-08.19.md` and commit `98e6ad43f44aca905cd4cb6603b290030e174ad9` referenced in the prompt were not found in `C:\PROJECT\Governance`.

---

## 10. Final Verdict

**PASS** — Phase 1 is verified as a stable, secure, and consistent foundation for subsequent Governance modules.

---

## 11. Recommended Next Task

Proceed to design/authorize the next Governance phase (e.g., Phase 2/3 or Governance Pet read-only event-cursor specification), optionally folding the two Low input-validation fixes (`400` on malformed URI / non-object JSON body in `src/broker.js`) into the next authorized implementation task.
