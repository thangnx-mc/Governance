# TASK-08.18 — Enforce 1 MB Quota During Atomic Persistence Peak

- **Date:** 2026-12-03
- **Status:** `COMPLETE` (Phase 1 only; waiting for independent review)
- **Local Workspace Modified:** `C:\PROJECT\broker-test` (local only; not pushed)
- **Governance Report:** `reports/agentloop/TASK-08.18.md`

---

## 1. Exact Files Changed

- `C:\PROJECT\broker-test\src\store.js`
  - Updated `persist(nextTasks = tasks, nextPaused = paused)` to enforce the `1,048,576`-byte (`1 MB`) quota during the atomic temporary-file peak (`currentStateDirBytes + temporaryFileBytes > MAX_STATE_BYTES`) before creating `.tasks.<pid>.<rand>.tmp` or mutating in-memory state.
- `C:\PROJECT\broker-test\test\phase1.test.js`
  - Added `P1-13`: deterministic tests covering peak-quota rejection before `.tmp` creation, peak-quota acceptance with live peak measurement inside `persistHook`, injected failure cleanup after `.tmp` creation, and preservation of `RUNNING`, `CANCELLING`, and `INTERRUPTED` tasks.

---

## 2. Peak-Quota Calculation and Rationale

- During atomic replacement (`writeFileSync(tmp, payload)` followed by `renameSync(tmp, tasksPath)`), both the existing `tasks.json` and the new `.tasks.<pid>.<rand>.tmp` file coexist in `state/`.
- Before creating `.tmp`, `persist()` now computes:
  - `temporaryFileBytes = Buffer.byteLength(payload, 'utf8')`
  - `currentStateDirBytes = dirSizeBytes(stateDir)`
- If `currentStateDirBytes + temporaryFileBytes > MAX_STATE_BYTES` (`1,048,576` bytes), `persist()` throws `StoreError(429, 'State directory quota exceeded (1 MB) during atomic persistence peak.')` **before** creating `.tmp` or committing candidate state to memory.
- All existing quota checks (`createTask()` projected state + log bytes, `writeLog()` `1 MB` + `2 x 64 KB` checks, `MAX_TASK_BYTES`, `MAX_TASKS`) and `finally` `.tmp` cleanup remain intact.

---

## 3. `P1-13` Test Methodology and Observed Peak Directory Usage

1. **Peak quota rejection (`13a`):** Seeded `INTERRUPTED`, `CANCELLING`, and `RUNNING` tasks (with `tasks.json > 4000` bytes) and padded `stateDir` to leave `2500` bytes headroom. A small task (`+~300` bytes post-rename) would have fit post-rename, but `currentStateDirBytes + temporaryFileBytes` exceeded `1,048,576` bytes. `POST /tasks` returned `429`, `persistHook` was not invoked, and zero `.tmp` files were created.
2. **Peak quota acceptance (`13b`):** Reduced padding to provide headroom for existing state plus the full `.tmp` file. `POST /tasks` returned `201`, and `measureStateDir(stateDir)` inside `persistHook` (while `.tmp` existed on disk) observed a peak of **`1,045,418` bytes** (`<= 1,048,576` bytes).
3. **Failure cleanup (`13c`):** Injected a failure inside `persistHook` after `.tmp` creation during `POST /tasks/:id/heartbeat`. Verified HTTP `500`, `.tmp` removed, RAM and `tasks.json` `leaseExpiresAt` consistent, and `state/` `<= 1,048,576` bytes.
4. **Preservation (`13d`):** Verified `INTERRUPTED`, `CANCELLING`, and `RUNNING` tasks remained intact.

---

## 4. Full `P1-01` – `P1-13` Regression Results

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
| `P1-13` | **PASS** | peak-quota reject `429` before `.tmp`, accept `201` with `observedPeak=1045418B <= 1048576B`, fail-cleanup consistent, non-terminal preserved |

---

## 5. Cleanup & Remaining Limitations

- **Cleanup:** Temporary test directories under `os.tmpdir()` were removed in `finally`, failed `.tmp` files were unlinked in `persist()`, and port `5761` was verified closed after test completion. Ports `5757`/`5758`, AgentLoop, Antigravity MCP registration, and Obsidian were not touched.
- **Durability limitation:** Temporary-file + `fs.renameSync` provides atomic path replacement at the filesystem API level, not hardware power-loss durability, because neither file `fsync` nor directory `fsync` is implemented.
