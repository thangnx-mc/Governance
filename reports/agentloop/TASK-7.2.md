# TASK 7.2 — Read-only Security Regression Review

## 1. Executive Summary

Independent review of TASK 7.1 (`C:\PROJECT\agentloop-test\AgentLoop`, commit `306fa99f364c6d61442200a6fd6c4bf5fa4cf782`) confirms that **no security defects block proceeding to supervised runtime testing (Tasks 7.3–7.6)**. All five mandatory review points passed static inspection and expanded in-process regression testing (`node test/security.test.js`, commit `d08729814b9d55f74dcfa0d63996f4aa20edd9a7`).

- **No implementation source files were modified** during TASK 7.2 (only `test/security.test.js` was expanded).
- **No daemon, bridge, or MCP service was started**, and no runtime/network verification is claimed.

---

## 2. Review Findings by Mandatory Point

### 1. `bridgeMayBeRunning()` (`src/daemon.js:155–166`, `src/store.js:400–418`)
- **Active bridge detection:** Checks `fs.existsSync(store.paths.bridge)` (`state/bridge.json`). If absent, returns `false`. If present, parses via `readBridgeHeartbeat()`; if `null`/malformed/unreadable, returns `true` (fail-closed). Otherwise delegates to `store.isAlive(heartbeat)`, which requires a timestamp within `15000ms`, a positive integer `pid`, and `process.kill(pid, 0)` succeeding (or throwing `EPERM`).
- **Fail-closed behavior:** Malformed JSON, inaccessible files (`readBridgeHeartbeat()` -> `null`), and `EPERM` on `process.kill(pid, 0)` all fail closed (`true`).
- **PID reuse & missing heartbeat edge cases (non-blocking):**
  - If a bridge crashed within the last 15s and the OS reused its PID, `bridgeMayBeRunning()` treats it as active (false-positive fail-closed, safe).
  - If an external bridge were running on port `5758` without `state/bridge.json` (or stale >15s), `bridgeMayBeRunning()` returns `false`; Task 7.6 preflight (`Get-NetTCPConnection -LocalPort 5758`) covers port-level verification.

### 2. Daemon Startup & Shutdown (`src/daemon.js:2885–2908`, `2708–2883`, `1743–1747`, `168–171`)
- `start()` checks `if (isReadOnly() && bridgeMayBeRunning())` at `line 2886` and exits (`process.exitCode = 1; return;`) **before** `store.ensureDirs()`, `acquireHeartbeat()`, or `server.listen()`.
- `recoverBridgeHeartbeat()` (`line 2906`) and `recoverRunningTasks()` (`line 2907`) are skipped when `isReadOnly()` is `true`.
- `stop()` skips `stopBridge()` (`line 2733`) and skips `store.listTasks('running')` (`line 2743`) when `isReadOnly()` is `true`, so an external PID in `state/bridge.json` is never terminated.
- `fillSlots()` (`line 1744`) and `spawnEngine()` (`line 169`) both fail closed in `readOnly` mode.

### 3. Bridge Startup Guard (`bridge.js:6, 292–297`)
- `store` is loaded at `bridge.js:6`. At `bridge.js:293`, `if (store.config.readOnly !== false)` logs to stderr, sets `process.exitCode = 1`, and returns **before** `readToken()`, `writeHeartbeat()`, or `server.listen(bridgePort(), '127.0.0.1')`.
- Missing, malformed JSON, or non-boolean `readOnly` (e.g. `"false"`) all evaluate to `store.config.readOnly === true` (`src/store.js:58`), failing closed.

### 4. MCP Tool Exposure (`src/tools.js:6–218`)
- `tools` (`lines 176–178`) filters `allTools` to `['agentloop_status']` when `isReadOnly()` is `true`.
- `callTool()` (`line 191`) rejects any tool name other than `agentloop_status` with `toolFailure('Tool is disabled in read-only mode.')`.
- `daemonRequest()` (`lines 24–29`) attaches `Authorization: Bearer <AGENTLOOP_API_TOKEN>` when set.
- `callTool()` (`lines 197–199`) surfaces `401`/`403` via `toolFailure(daemonError(response))`.
- *Minor diagnostic note (non-blocking):* Non-auth HTTP `500` responses from `/api/state` still fall through to `statusSnapshot(null)` (`daemonAlive: false`).

### 5. HTTP Authorization (`src/daemon.js:134–153`, `2553–2570`)
- `isAllowedHost(req)` (`lines 149–153`) requires `Host` to match `127.0.0.1:<port>` or `localhost:<port>`.
- `req.headers?.origin !== undefined` (`line 2554`) rejects any `Origin` header with `403`.
- `requestPath.startsWith('/api/') && !isAuthorizedApiRequest(req)` (`line 2562`) enforces `Authorization: Bearer` via `crypto.timingSafeEqual` (`401`).
- `isReadOnly() && !(req.method === 'GET' && requestPath === '/api/state')` (`line 2567`) blocks all other routes and methods with `403` before body parsing.
- Alternate paths (`POST /api/state`, `GET /api/state/`, `GET /api/../api/dispatch`) all resolve to `403` (fail-closed).

---

## 3. Tests Added & Executed

Updated `C:\PROJECT\agentloop-test\AgentLoop\test\security.test.js` (commit `d08729814b9d55f74dcfa0d63996f4aa20edd9a7`) and executed `node test/security.test.js` in-process:
- **Result:** **PASSED** (`Refusing to start in read-only mode: bridge process may be running.` followed by `security.test.js: all assertions passed`).
- **New assertions verified in-process:**
  - Non-boolean (`readOnly: "false"`) and malformed JSON configs default to `readOnly: true`.
  - Alternate paths (`POST /api/state`, `GET /api/state/`, `GET /api/../api/dispatch`) return `403`.
  - `daemonRequest()` sends `Authorization: Bearer <AGENTLOOP_API_TOKEN>`, and both `401` and `403` surface `isError: true` in `agentloop_status`.
  - `bridgeMayBeRunning()` returns `false` when missing/stale (>15s) and `true` when malformed or live.
  - `daemon.start()` refuses startup (`process.exitCode === 1`, no `daemon.json` written) when `bridgeMayBeRunning()` is `true`.
  - `daemon.stop()` in `readOnly` mode exits `0` without calling `stopBridge()` or unlinking `bridge.json`.

---

## 4. Readiness & Next-Step Recommendation

- **Ready for runtime testing?** **Yes.** TASK 7.1 implementation is verified in-process with no blocking defects.
- **Next step:** Request Owner approval to execute **Task 7.3** (local `stdio` smoke test with `daemon.js` + `mcp-server.js` and ephemeral `AGENTLOOP_API_TOKEN`), followed by **Tasks 7.4–7.6** (Antigravity Desktop registration, single `agentloop_status` functional test, and Windows 11 Home network observation).
