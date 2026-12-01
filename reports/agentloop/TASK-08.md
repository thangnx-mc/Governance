# TASK-08 — Pre-implementation Safety Verification

## 1. Executive Summary

A read-only pre-implementation verification of TASK-07 against upstream `aiedwardyi/AgentLoop` confirms that **TASK-07 is safe to implement once three targeted corrections are applied**:

1. **`stop()` shutdown mutation:** Like `recoverRunningTasks()` at startup, `stop()` (`src/daemon.js:2667–2720`) iterates `state/tasks/running` and mutates task/result files on shutdown; it must also be gated by `!isReadOnly()`.
2. **Rollback strategy:** TASK-07's `git checkout -- .` rollback must be replaced with a **dedicated implementation commit** + `git revert` (or file-scoped `git restore -- <files>`), preserving test evidence and verifying `git status` before and after rollback.
3. **Explicit patch file list:** Include `config.json` alongside `src/store.js`, `src/daemon.js`, `src/tools.js`, and `test/security.test.js`.

`recoverBridgeHeartbeat()` (`src/daemon.js:223–229`) was verified to have no network, bridge-spawning, or task-execution side effects (it only unlinks a stale `state/bridge.json` heartbeat file).

No files in AgentLoop or Governance source code were modified, and no services were executed during this verification.

---

## 2. Startup & Shutdown Side-Effects Analysis

### Complete Startup Sequence (`start()` in `src/daemon.js:2806–2853`)
| Step | Function & Location | Files / State Modified | Network / Bridge / Execution Side Effects | `readOnly` Mode Requirement |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `store.ensureDirs()` (`src/store.js:76–80`) | Creates `state/tasks/{pending,running,done}`, `state/results`, `state/logs` directories. | None. | Safe as-is (needed for `daemon.json` heartbeat). |
| 2 | `store.acquireHeartbeat()` (`src/store.js:332–382`) | Writes `state/daemon.json`; unlinks stale `daemon.json`. | Calls `process.kill(pid, 0)` (existence check only). No network. | Safe as-is (prevents duplicate daemon instances). |
| 3 | `recoverBridgeHeartbeat()` (`src/daemon.js:223–229`) | Unlinks `state/bridge.json` **only** if stale/dead (`!store.isAlive()`). | Calls `process.kill(pid, 0)`. Does **not** start, stop, or connect to `bridge.js`. No network. | Optional to skip; harmless, or skip to avoid unlinking `bridge.json`. |
| 4 | `recoverRunningTasks()` (`src/daemon.js:2565–2640`) | **Mutates** `state/tasks/running`, `done`, and `state/results/*.json`. | Marks interrupted tasks/loops failed/passed. | **Must be disabled** (`if (!isReadOnly())`). |
| 5 | `server.listen(port, '127.0.0.1')` (`src/daemon.js:2835`) | None. | Binds `127.0.0.1:5757`. | Keep (`readOnly` gate in `handleRequest()`). |
| 6 | `tick()` (`src/daemon.js:2556–2563`) | `store.writeHeartbeat()` updates `state/daemon.json`. | Calls `fillSlots()` (`src/daemon.js:1687–1705`) -> `spawnEngine()`. | **Must skip `fillSlots()`** (`if (!isReadOnly())`). |

### Shutdown Sequence (`stop()` in `src/daemon.js:2645–2720`)
- Calls `stopBridge()` (only acts if `state/bridge.json` exists) and then iterates `store.listTasks('running')` to move/fail running tasks (`lines 2667–2720`).
- **Correction:** Gate the `runningTasks` mutation loop in `stop()` with `if (!isReadOnly())` so shutdown never mutates task state in read-only mode.

---

## 3. Rollback Safety Strategy

TASK-07's `git checkout -- .` is too broad and can discard unrelated changes or leave untracked test artifacts undocumented. Replace it with:

1. **Pre-implementation baseline check:** Verify `git status` is clean in `C:\PROJECT\agentloop-test\AgentLoop` before editing.
2. **Dedicated implementation commit:** Commit the Task 7.1 + 7.2 changes in a single dedicated commit on the isolated clone (e.g., `security: add fail-closed read-only mode`), touching **only** `config.json`, `src/store.js`, `src/daemon.js`, `src/tools.js`, and `test/security.test.js`.
3. **Preserve evidence before rollback:** Save unit test outputs and network verification logs outside the reverted files (or in Governance) before rolling back.
4. **Safe rollback:**
   - Before commit: `git restore -- config.json src/store.js src/daemon.js src/tools.js` (and remove `test/security.test.js` only if created for this task).
   - After commit: `git revert --no-edit <commit-sha>` (preserves git history and never touches unrelated files).
5. **Post-rollback verification:** Run `git status` and `git diff` to confirm the working tree is clean and only the intended files were restored.

---

## 4. Patch Scope Validation

| File | Needed? | Verified Role |
| :--- | :--- | :--- |
| **`config.json`** | **Yes** | Explicitly sets `"readOnly": true` (missing from TASK-07 Section 5.1 file list, though mentioned in TASK-05). |
| **`src/store.js`** | **Yes** | `defaults` (`38–44`) and `loadConfig()` (`46–72`) must whitelist `readOnly: loaded.readOnly !== false`. |
| **`src/daemon.js`** | **Yes** | `handleRequest()` (`Host`/`Origin`, Bearer auth, `readOnly` route allowlist), `start()` (skip `recoverRunningTasks()`), `tick()` (skip `fillSlots()`), `stop()` (skip `runningTasks` mutation). |
| **`src/tools.js`** | **Yes** | Filter `tools` and `callTool()` to `agentloop_status` when `readOnly`; send Bearer header in `daemonRequest()`; surface `401`/`403` via `toolFailure()`. |
| **`src/mcp-server.js`** | **No change required** | Imports `{ tools, callTool }` directly from `./tools` (`line 7`), so `src/tools.js` enforcement covers it automatically. |
| **`bridge.js`** | **No change required** | Kept stopped (`POST /api/bridge/start` returns `403`); also imports `{ tools, callTool }` from `./src/tools` (`line 6`). |
| **`test/security.test.js`** | **Yes** | Dedicated automated tests for all security gates. |

No additional source files in `src/` (`engines.js`, `prompts.js`, `state.js`) expose HTTP routes, MCP tools, or startup execution paths.

---

## 5. Final Recommendation & Corrected Task 7.1 Acceptance Criteria

**Verdict:** **TASK-07 is safe to implement in an isolated clone (`C:\PROJECT\agentloop-test\AgentLoop`) once the three corrections above are applied**, and **after explicit Owner approval**.

### Corrected Acceptance Criteria for Task 7.1
1. Isolated clone working tree is verified clean before editing.
2. Only `config.json`, `src/store.js`, `src/daemon.js`, `src/tools.js`, and `test/security.test.js` are created/modified, and committed in a single dedicated commit.
3. `readOnly` defaults to `true` (`store.config.readOnly !== false`) even when `config.json` is absent.
4. `handleRequest()` enforces `Host` (`127.0.0.1:<port>` / `localhost:<port>`), rejects any `Origin` header, enforces `Authorization: Bearer` (`crypto.timingSafeEqual`) on `/api/*`, and returns `403` for every route except `GET /api/state`.
5. `start()` skips `recoverRunningTasks()`, `tick()` skips `fillSlots()`, and `stop()` skips mutating `runningTasks` when `readOnly` is `true`.
6. `src/tools.js` exposes and executes only `agentloop_status` when `readOnly` is `true`, and returns `toolFailure()` on `401`/`403`.
7. Rollback is verified via `git revert --no-edit <commit-sha>` (or file-scoped `git restore`) with `git status` clean before and after.
