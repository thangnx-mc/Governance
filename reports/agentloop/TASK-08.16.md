# TASK-08.16 — Phase 1 Persistence, Quota & Race-Test Corrections

- **Date:** 2026-12-03
- **Status:** `COMPLETE` (Phase 1 only)
- **Local Workspace Modified:** `C:\PROJECT\broker-test` (local only; not pushed)
- **Governance Report:** `reports/agentloop/TASK-08.16.md`

---

## 1. Exact Files Changed

- `C:\PROJECT\broker-test\src\store.js`
  - Added candidate-state persistence (`persist(nextTasks, nextPaused)` and `commitTaskUpdate(idx, candidateTask)`) with `finally`-block cleanup of `.tasks.*.tmp` files and optional `options.persistHook` for deterministic failure injection in tests.
  - Updated `reportResult()` to construct and validate `candidateTask` (including the `8 KB` `MAX_TASK_BYTES` limit) and persist `candidateTasks` before updating live `tasks` in memory.
  - Updated `confirmCancel()` to construct `candidateTask` and persist `candidateTasks` before updating live `tasks` in memory.
  - Updated `createTask()` to calculate projected `tasks.json` size with the incoming serialized task plus existing `state/` files, logs, and projected `task_created` log entry, rejecting with `429` if total `state/` usage would exceed `1 MB` (`1048576` bytes), and persisting `candidateTasks` before updating live `tasks` in memory.
- `C:\PROJECT\broker-test\test\phase1.test.js`
  - Updated `P1-07a` to re-fetch `GET /tasks/:id` and assert final persisted `state === 'CANCELLED'` and `executionGen === 1`.
  - Updated `P1-07d` to re-fetch `GET /tasks/:id` and assert final persisted `state === 'CANCELLING'`.
  - Added `P1-07e`: deterministic barrier-controlled race test where the task transitions to `COMPLETED` (`gen=2`) while `gen=1` termination verification is pending; stale confirmation is rejected (`409`) and final persisted state remains `COMPLETED` (`gen=2`).
  - Updated `P1-08b` to explicitly include a `RUNNING` task and verify FIFO pruning removes `COMPLETED` while preserving `RUNNING`, `INTERRUPTED`, and `CANCELLING`.
  - Added `P1-09`: oversized result (`>8 KB` -> `413`), simulated persistence failure during `reportResult()` (`500`), and simulated persistence failure during `confirmCancel()` (`500`), verifying memory/disk consistency and `.tmp` cleanup.
  - Added `P1-10`: `1 MB` hard-cap boundary tests including rotated logs (`logs/broker.log` + `logs/broker.log.1`), verifying accepted task within remaining quota (`201` at `1045526` bytes <= `1048576`), rejected task exceeding remaining quota (`429` at `1045526` bytes), and preservation of non-terminal `RUNNING` task.

---

## 2. Tests Executed and Results

Command: `node C:\PROJECT\broker-test\test\phase1.test.js` (exit code `0`)

| Test | Result | Summary |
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

---

## 3. Evidence Summary

- **Memory/disk consistency after injected persistence failures (`P1-09`):**
  - Oversized result (`9000` bytes UTF-8) returned `413`; both `GET /tasks/:id` and `tasks.json` remained `RUNNING` with `resultSummary: null`.
  - Injected `persistHook` failure during `reportResult()` returned `500`; both `GET /tasks/:id` and `tasks.json` remained `RUNNING` with `resultSummary: null`, and zero `.tmp` files remained in `stateDir`.
  - Injected `persistHook` failure during `confirmCancel()` returned `500`; both `GET /tasks/:id` and `tasks.json` remained `CANCELLING`, and zero `.tmp` files remained in `stateDir`. Retrying without failure returned `200` and committed `CANCELLED`.
- **1 MB hard cap (`P1-10`):**
  - With rotated logs (`broker.log` + `broker.log.1`), a `RUNNING` seed task, and padding leaving ~`5000` bytes of headroom, a `~1500`-char task was accepted (`201`, total `state/` size `1045526` bytes <= `1048576` bytes), and a subsequent `~4000`-char task was rejected (`429`, total `state/` size remained `1045526` bytes) without deleting the `RUNNING` task.
- **Race-test final persisted states (`P1-07`):**
  - `P1-07a`: `CANCELLED` (`executionGen === 1`)
  - `P1-07b`: `CANCELLING` (`executionGen === 2`)
  - `P1-07c`: `INTERRUPTED`
  - `P1-07d`: `CANCELLING`
  - `P1-07e`: `COMPLETED` (`executionGen === 2`)

---

## 4. Durability Clarification & Remaining Limitations

- **Temporary-file plus rename behavior:** `persist()` writes the serialized JSON payload to a unique `.tasks.<pid>.<rand>.tmp` file in `stateDir` and replaces `tasks.json` via `fs.renameSync(tmp, tasksPath)`, cleaning up `.tmp` in a `finally` block on error.
- **Atomic replacement vs. power-loss durability:** `writeFileSync` + `renameSync` provides atomic path replacement at the filesystem API level (preventing partial/truncated JSON reads from concurrent readers or mid-write JS exceptions), **not** hardware power-loss durability.
- **Remaining limitation:** Because neither file `fsync` nor parent-directory `fsync` is implemented, an OS crash or sudden power loss could still lose or revert a recently renamed `tasks.json` before dirty pages are flushed to disk.
- **Other mutator paths:** `createTask()`, `reportResult()`, and `confirmCancel()` use candidate-state persistence before updating live in-memory `tasks`; other single-field mutators (`approveTask`, `abortTask`, `pullNextTask`, `heartbeat`, `requestCancel`, `ackCancel`, `setPaused`) still mutate before `persist()`.

---

## 5. Cleanup

- `test/phase1.test.js` cleans up its temporary `os.tmpdir()` test directory (`fs.rmSync(baseTmp, { recursive: true, force: true })`) in `finally`, and `persist()` removes failed `.tmp` files in `finally`.
- Port `5761` verified closed after test completion. Ports `5757` and `5758`, AgentLoop, Antigravity MCP registration, and Obsidian were not touched.
