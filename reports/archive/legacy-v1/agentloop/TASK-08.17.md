# TASK-08.17 — Phase 1 Final State Consistency & Storage Invariant Review

- **Date:** 2026-12-03
- **Status:** `COMPLETE` (Phase 1 only; ready for independent review)
- **Local Workspace Modified:** `C:\PROJECT\broker-test` (local only; not pushed)
- **Governance Report:** `reports/agentloop/TASK-08.17.md`

---

## 1. Exact Files Changed

- `C:\PROJECT\broker-test\src\store.js`
  - Converted all remaining state mutators and internal reconciliation helpers to candidate-state persistence before updating live in-memory state (`tasks` / `paused`).
  - Enforced the `1,048,576`-byte (`1 MB`) hard cap across all `state/` write paths (`tasks.json` via `persist()` and `createTask()`, and `logs/broker.log` / `logs/broker.log.1` via `writeLog()`), with observable `droppedLogCount` (`getDroppedLogCount()`) when log writes would exceed quota.
- `C:\PROJECT\broker-test\test\phase1.test.js`
  - Added `P1-11`: deterministic persistence-failure rollback tests for `pullNextTask`, `heartbeat`, `requestCancel`, and `setPaused`.
  - Added `P1-12`: `1 MB` hard-cap boundary tests covering task creation near quota, log append near quota, log rotation (`<= 2 x 64 KB`), failed persistence near quota, and preservation of `RUNNING`, `CANCELLING`, and `INTERRUPTED` tasks.

---

## 2. Functions Converted to Candidate-State Persistence

All mutators in `src/store.js` now build and persist candidate state before updating live in-memory variables (`tasks` or `paused`):

| Function | Mechanism |
| :--- | :--- |
| `approveTask` | Builds `candidateTask`, commits via `commitTaskUpdate()` (`persist(candidateTasks, paused)` before `tasks = candidateTasks`) |
| `abortTask` | Builds `candidateTask`, commits via `commitTaskUpdate()` |
| `pullNextTask` | Builds `candidateTask`, commits via `commitTaskUpdate()` |
| `heartbeat` | Builds `candidateTask`, commits via `commitTaskUpdate()` |
| `requestCancel` | Builds `candidateTask`, commits via `commitTaskUpdate()` |
| `ackCancel` | Builds `candidateTask`, commits via `commitTaskUpdate()` |
| `setPaused` | Calls `persist(tasks, nextPaused)` before `paused = nextPaused` |
| `expireStaleLeases` | Maps `candidateTasks`, calls `persist(candidateTasks, paused)` before `tasks = candidateTasks` and writing `lease_expired` logs |
| `pruneTerminal` | Filters/prunes `candidateTasks`, calls `persist(candidateTasks, paused)` before `tasks = candidateTasks` |

Previously converted in `TASK-08.16`: `createTask`, `reportResult`, `confirmCancel`.

---

## 3. Complete Storage Write-Path Analysis (`state/`)

1. **`tasks.json` + `.tasks.<pid>.<rand>.tmp` (`persist()`):**
   - Serializes `{ paused: nextPaused, tasks: nextTasks }` and calculates `nextTasksBytes`.
   - When `nextTasksBytes > currentTasksBytes`, checks `dirSizeBytes(stateDir) - currentTasksBytes + nextTasksBytes > MAX_STATE_BYTES` (`1,048,576` bytes) and throws `StoreError(429, ...)` before creating `.tmp` or modifying `tasks.json` or in-memory state.
   - `createTask()` additionally accounts for the projected `task_created` log line (`projectedStateBytes > MAX_STATE_BYTES`) before calling `persist()`.
   - Writes `.tmp`, runs optional `persistHook`, atomically replaces `tasks.json` via `fs.renameSync(tmp, tasksPath)`, and cleans up any remaining `.tmp` in `finally`.
2. **`logs/broker.log` and `logs/broker.log.1` (`writeLog()`):**
   - Computes `lineBytes` and checks `lineBytes > maxLogBytes` (`64 KB`).
   - Computes whether rotation is needed (`currentLogSize + lineBytes > maxLogBytes`) and `rotatedSize` (size of `broker.log.1` that would be unlinked on rotation).
   - Computes `projectedDirBytes = dirSizeBytes(stateDir) - rotatedSize + lineBytes`.
   - If `projectedDirBytes > MAX_STATE_BYTES` (`1,048,576` bytes), safely drops the log entry without rotating or appending, increments `droppedLogCount` (exposed via `getDroppedLogCount()`), and returns `false`.
   - Preserves the `<= 2` log files x `64 KB` per-file rotation limit.

---

## 4. Deterministic Failure-Injection Evidence (`P1-11`)

Using `options.persistHook` in `startBroker`:
- **`pullNextTask` (`GET /tasks/next`):** Returned `500`; `GET /tasks/:id` and `tasks.json` remained `QUEUED` with `executionGen: 0`, zero `.tmp` files remained; subsequent pull succeeded (`200`, `RUNNING`, `executionGen: 1`).
- **`heartbeat` (`POST /tasks/:id/heartbeat`):** Returned `500`; `GET /tasks/:id` and `tasks.json` retained the prior `leaseExpiresAt`; zero `.tmp` files remained.
- **`requestCancel` (`POST /tasks/:id/cancel`):** Returned `500`; `GET /tasks/:id` and `tasks.json` remained `RUNNING`; zero `.tmp` files remained; subsequent cancel succeeded (`200`, `CANCELLING`).
- **`setPaused` (`POST /pause`):** Returned `500`; `GET /health` and `tasks.json` remained `paused: false`; zero `.tmp` files remained; subsequent pause succeeded (`200`, `paused: true`).

---

## 5. Total Directory Quota Boundary Evidence (`P1-12`)

- Pre-populated `stateDir` with `INTERRUPTED`, `CANCELLING`, and `RUNNING` tasks plus rotated logs (`broker.log` and `broker.log.1`), padded to `2500` bytes below `1,048,576` bytes:
  - Small task fitting within headroom accepted (`201`), total `state/` `<= 1,048,576` bytes.
  - Oversized task (`2500`-char summary) rejected (`429`), total `state/` `<= 1,048,576` bytes.
  - Injected `persist()` failure during `heartbeat` near quota returned `500`, cleaned up `.tmp`, and kept `state/` `<= 1,048,576` bytes.
  - `60` log writes near quota wrote until full and safely dropped `45` entries (`getDroppedLogCount()` incremented by `45`), ending at **`1,048,555` bytes** (`<= 1,048,576` bytes) with `<= 2` log files each `<= 64 KB`.
  - `RUNNING`, `CANCELLING`, and `INTERRUPTED` tasks were all preserved.

---

## 6. Full P1 Regression Results

Command: `node C:\PROJECT\broker-test\test\phase1.test.js` (exit code `0`)

| Test | Result | Details |
| :--- | :--- | :--- |
| `P1-01` | **PASS** | `127.0.0.1:5761` bound, `/health` `200`, closed cleanly |
| `P1-02` | **PASS** | `401` no/bad token, `403` bad `Host`/`Origin`, `413` `>64KB` |
| `P1-03` | **PASS** | 8-state transitions, `409` replay, fail-closed STOP without verifier, 50-task `429` |
| `P1-04` | **PASS** | stdio `initialize`, 6 exact `tools/list` schemas, `broker_task_state` call |
| `P1-05` | **PASS** | restart -> `INTERRUPTED`, stale `gen=1` `409`, re-approval -> `gen=2` `COMPLETED` |
| `P1-06` | **PASS** | `logFiles=broker.log,broker.log.1`, zero token persistence |
| `P1-07` | **PASS** | concurrent `200/409->CANCELLED`, gen-change `409`, state-change `409`, mismatched `requestId` `409->CANCELLING`, `completed-during-verify` `409->COMPLETED` |
| `P1-08` | **PASS** | `>8KB` `413`, non-terminal `RUNNING`/`INTERRUPTED`/`CANCELLING` preserved on FIFO prune, `1MB` dir `429` at `1072389` bytes |
| `P1-09` | **PASS** | oversized result `413` + persist-failure rollback in `reportResult` & `confirmCancel` + `.tmp` cleanup |
| `P1-10` | **PASS** | `1MB` hard cap enforced: `fit=201` at `1045526B`, `exceed=429` at `1045526B`, `RUNNING` preserved |
| `P1-11` | **PASS** | persist-failure rollback verified in memory & disk for `pullNextTask`, `heartbeat`, `requestCancel`, `setPaused` |
| `P1-12` | **PASS** | hard cap `1048555B <= 1048576B`, `logs<=2x64KB`, `dropped=45`, `RUNNING`/`CANCELLING`/`INTERRUPTED` preserved |

---

## 7. Cleanup & Remaining Limitations

- **Cleanup:** Temporary test directories under `os.tmpdir()` were removed in `finally`, failed `.tmp` files were unlinked in `persist()`, and port `5761` was verified closed after test completion. Ports `5757` and `5758`, AgentLoop, Antigravity MCP registration, and Obsidian were not touched.
- **Durability limitation:** Temporary-file + `fs.renameSync` provides atomic path replacement at the filesystem API level, not hardware power-loss durability, because neither file `fsync` nor directory `fsync` is implemented.
- **Transient `.tmp` peak:** While `persist()` holds `.tasks.<pid>.<rand>.tmp` briefly before `fs.renameSync(tmp, tasksPath)`, transient disk usage includes both `tasks.json` and `.tmp`; after replacement (or cleanup on failure), total `state/` usage is enforced at `<= 1,048,576` bytes.
