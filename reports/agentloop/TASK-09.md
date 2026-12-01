# TASK-09 — Final Read-only Side-effect Verification

## 1. Executive Summary

This report closes the remaining `stopBridge()`, bridge lifecycle, and operational metadata-write questions before authorizing Task 7.1 implementation.

- **`stopBridge()` (`src/daemon.js:363–386`) has active process-termination and file-deletion side effects:** When `state/bridge.json` points to a live PID—even one started **outside** the current daemon instance—`stopBridge()` invokes `terminateWorker()`, which executes `C:\Windows\System32\taskkill.exe /pid <pid> /T /F` on Windows (`lines 148–151`) and deletes `state/bridge.json` (`line 381`). It is called both by `POST /api/bridge/stop` (`line 2533`) and on every daemon shutdown via `stop()` (`line 2658`).
- **Pre-existing bridge risk:** Starting `daemon.js` in `readOnly` mode does **not** stop an already-running `bridge.js` on port `5758`. Adding a fail-closed startup check in `daemon.js` (refuse to start if `bridgeRunning()` is true) and a `readOnly` guard in `bridge.js` guarantees port `5758` cannot be opened by AgentLoop.
- **Filesystem honesty:** Even with all task/loop/message mutations disabled, `daemon.js` and `mcp-server.js` still write operational metadata (`state/daemon.json` heartbeat, `state/` directories, `state/logs/mcp.log`). Therefore, `readOnly` mode is **API- and execution-read-only**, not completely filesystem-immutable.

No source code, configuration, or existing reports were modified, and no services were executed.

---

## 2. `stopBridge()` Behavior & Callers

### Implementation (`src/daemon.js:363–386`, `141–169`)
1. Reads `state/bridge.json` via `readBridgeHeartbeat()` (`line 364`).
2. If `!store.isAlive(heartbeat)`, calls `recoverBridgeHeartbeat()` (`line 367`), which unlinks `state/bridge.json` if stale (`line 227`), and returns `false`.
3. If `store.isAlive(heartbeat)` is `true`:
   - If `bridgeChild` does not match `heartbeat.pid` (e.g., `bridge.js` was started externally), it constructs a synthetic `{ pid: heartbeat.pid, kill(...) }` object (`lines 371–378`).
   - Calls `terminateWorker(child)` (`line 380`), which on Windows runs external binary `taskkill.exe /pid <pid> /T /F` (`lines 148–151`) with `SIGKILL` fallback (`line 154`).
   - Calls `clearBridgeHeartbeat(heartbeat.pid)` (`line 381`), unlinking `state/bridge.json` (`line 214`).

### Callers in `src/daemon.js`
- `POST /api/bridge/stop` (`line 2533`): User-triggered HTTP stop.
- `stop()` (`line 2658`): Automatic daemon shutdown handler (`SIGINT`, `SIGTERM`, HTTP server error).

### `readOnly` Mode Requirement
- `stopBridge()` **must be skipped** in `stop()` when `isReadOnly()` is `true` (alongside skipping `runningTasks` mutations), so a read-only daemon never invokes `taskkill.exe`, terminates external processes, or deletes `state/bridge.json`.

---

## 3. Bridge Lifecycle in `readOnly` Mode

| Function / Route | Location | Behavior in Upstream | Required Fail-Closed Behavior in `readOnly` Mode |
| :--- | :--- | :--- | :--- |
| `startBridge()` | `src/daemon.js:324–361` | Spawns `node bridge.js` (opens `127.0.0.1:5758`). | Return `false` immediately if `isReadOnly()`. |
| `POST /api/bridge/start` | `src/daemon.js:2527–2530` | Calls `startBridge()`. | Blocked (`403 Forbidden`) at `handleRequest()` gate. |
| `POST /api/bridge/stop` | `src/daemon.js:2532–2536` | Calls `stopBridge()`. | Blocked (`403 Forbidden`) at `handleRequest()` gate. |
| `GET /api/bridge` | `src/daemon.js:2507–2510` | Calls `bridgeDetails()` (exposes `token`, probes `20241–20245`). | Blocked (`403 Forbidden`) at `handleRequest()` gate. |
| `recoverBridgeHeartbeat()` | `src/daemon.js:223–229, 2820` | Unlinks stale `state/bridge.json` on `start()`. | Skip in `start()` when `isReadOnly()`. |
| `stopBridge()` in `stop()` | `src/daemon.js:2658` | Kills any live PID in `state/bridge.json`. | Skip in `stop()` when `isReadOnly()`. |
| **Pre-existing `bridge.js`** | `bridge.js:291–314` | Can remain active on `5758` if started before `daemon.js`. | Add fail-closed startup guard: (1) `daemon.js` `start()` refuses to start if `bridgeRunning()` is `true` in `readOnly` mode; (2) `bridge.js` `start()` exits non-zero if `store.config.readOnly !== false`. |

---

## 4. Operational Metadata Writes Permitted in `readOnly` Mode

Even with all task, loop, message, and bridge mutations disabled, the following filesystem writes still occur:

| Write Operation | Source Location | Target Path(s) | Classification |
| :--- | :--- | :--- | :--- |
| `store.ensureDirs()` | `src/store.js:76–80`, `src/daemon.js:2807` | `state/tasks/{pending,running,done}`, `state/results`, `state/logs` | **Necessary** for `state/` directory structure expected by `daemon.js` (or can be minimized to `state/` only). |
| `store.acquireHeartbeat()` | `src/store.js:332–382`, `src/daemon.js:2815` | `state/daemon.json` | **Necessary** to prevent duplicate daemon instances and track PID/port. |
| `store.writeHeartbeat()` | `src/store.js:384–390`, `src/daemon.js:2558` | `state/daemon.json` (updated every `pollMs` in `tick()`) | **Necessary** to keep `daemon.json` timestamp fresh while running. |
| Heartbeat cleanup | `src/daemon.js` (`stop()`) | Unlinks `state/daemon.json` | **Necessary** for clean shutdown. |
| `src/mcp-server.js` `log()` | `src/mcp-server.js:12–18` | `state/logs/mcp.log` | **Unnecessary** for read-only operation (diagnostic log only; harmless if kept, or can be suppressed). |

*Note:* `readOnly` mode prevents **API mutations, task/loop state transitions, bridge spawning, and agent execution**, not 100% of operational metadata writes.

---

## 5. Final Implementation Corrections to TASK-07 / TASK-08

Apply these exact minimal additions to Task 7.1 (incorporating `bridge.js` as a 3-line fail-closed guard):

1. **`src/daemon.js`:**
   - In `start()`: When `isReadOnly()` is `true`, skip `recoverBridgeHeartbeat()` and `recoverRunningTasks()`, and **fail closed** (exit non-zero) if `bridgeRunning()` is already `true`.
   - In `startBridge()`: Return `false` immediately if `isReadOnly()` is `true`.
   - In `stop()`: Skip `stopBridge()` and the `runningTasks` mutation loop when `isReadOnly()` is `true`.
2. **`bridge.js`:**
   - At the top of `start()` (`line 291`), check `store.config.readOnly !== false` (via `./src/store`); if `true`, log to stderr and exit non-zero (`process.exit(1)`) without binding `127.0.0.1:5758` or creating `state/mcp-token`.
3. **Patch file list for Task 7.1:** `config.json`, `src/store.js`, `src/daemon.js`, `src/tools.js`, `bridge.js`, and `test/security.test.js`.
