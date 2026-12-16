# TASK 7.1 — Implement AgentLoop Read-only Hardening

## 1. Executive Summary

Implemented the fail-closed read-only hardening architecture in an isolated clone at `C:\PROJECT\agentloop-test\AgentLoop` (baseline `f3cdcd096888eaa71588342435771dc3d4dc4c41`, implementation commit `306fa99f364c6d61442200a6fd6c4bf5fa4cf782`).

- **In-process security tests (`node test/security.test.js`) passed** without starting any daemon, bridge, or MCP service.
- **`C:\PROJECT\Governance` remains untouched** except for this report.
- **No dependencies, CLI tools, or Antigravity Desktop MCP registrations were installed or modified**, and no services were started.

---

## 2. Modified & Created Files (`C:\PROJECT\agentloop-test\AgentLoop`)

| File | Change Summary |
| :--- | :--- |
| **`config.json`** | Added `"readOnly": true`. |
| **`src/store.js`** | Added `readOnly: true` to `defaults` and validated `typeof loaded.readOnly === 'boolean' ? loaded.readOnly : defaults.readOnly` in `loadConfig()` (fail-closed when missing or non-boolean). |
| **`src/daemon.js`** | Added `isReadOnly()`, `isAuthorizedApiRequest()` (Bearer token via `crypto.timingSafeEqual` against `AGENTLOOP_API_TOKEN`), `isAllowedHost()` (`127.0.0.1:<port>` / `localhost:<port>`, rejecting any `Origin` header), and `bridgeMayBeRunning()`. Gated `handleRequest()` (`403` on bad Host/Origin; `401` on unauthenticated `/api/*`; `403` on all routes except `GET /api/state` in `readOnly` mode), `spawnEngine()`, `startBridge()`, `fillSlots()`, `start()` (refuses startup if `bridgeMayBeRunning()`, skips `recoverBridgeHeartbeat()` and `recoverRunningTasks()`), and `stop()` (skips `stopBridge()` and `runningTasks` mutations). Made `daemonState()` null-safe on `daemonInfo` for in-process testing. |
| **`src/tools.js`** | Filtered exported `tools` to `[agentloop_status]` when `isReadOnly()` is `true`; rejected all other tool names in `callTool()`; attached `Authorization: Bearer <AGENTLOOP_API_TOKEN>` in `daemonRequest()`; surfaced `401`/`403` via `toolFailure()` instead of returning `daemonAlive: false`. |
| **`bridge.js`** | Added `store = require('./src/store')` and a fail-closed guard at the top of `start()` exiting with `process.exitCode = 1` if `store.config.readOnly !== false`. |
| **`test/security.test.js`** | New in-process unit test suite verifying all security gates without starting any listening service. |
| **`src/mcp-server.js`** | **Unchanged** (imports `{ tools, callTool }` directly from `./tools`, so `src/tools.js` enforces the allowlist). |

---

## 3. Permitted Operational Writes

`readOnly` mode is **API- and execution-read-only**, not completely filesystem-immutable. When `daemon.js` or `mcp-server.js` runs in `readOnly` mode, the following operational metadata writes remain permitted:
- `store.ensureDirs()` (`src/store.js:76–80`): creates `state/tasks/{pending,running,done}`, `state/results`, and `state/logs`.
- `store.acquireHeartbeat()` / `store.writeHeartbeat()` (`src/store.js:332–390`): creates/updates `state/daemon.json` and unlinks it on clean `stop()`.
- `src/mcp-server.js` `log()` (`src/mcp-server.js:12–18`): appends bounded lifecycle lines to `state/logs/mcp.log`.

---

## 4. Tests & Validation

### Executed Tests
- **`node C:\PROJECT\agentloop-test\AgentLoop\test\security.test.js`** — **PASSED** (`security.test.js: all assertions passed`). Verified in-process:
  - `readOnly` defaults to `true` when omitted from `config.json`.
  - Bad `Host` and present `Origin` headers return `403`.
  - Missing or wrong `AGENTLOOP_API_TOKEN` returns `401`.
  - Authenticated `GET /api/state` returns `200`; all 12 other routes (`/`, `/index.html`, `/api/bridge`, `/api/log/t-1`, `/api/dispatch`, `/api/loop`, `/api/bridge/start`, `/api/bridge/stop`, `/api/cancel`, `/api/message`, `/api/answer`, `/api/unknown`) return `403`.
  - `startBridge()` returns `false` and `fillSlots()` returns `undefined`.
  - `tools` exposes only `agentloop_status`; `dispatch_task`, `start_loop`, `send_message`, and unknown tools return `isError: true`.
  - HTTP `401` on `/api/state` surfaces `isError: true` in `agentloop_status`.

### Not Executed (Outside Current Authorization)
- Upstream `npm test` / `e2e.test.js` (requires `readOnly: false` and spawning services).
- Live `node src\daemon.js`, `node bridge.js`, `node src\mcp-server.js` process startup.
- Antigravity Desktop MCP registration and Windows 11 Home runtime network verification (TASK-07 Tasks 7.3–7.6).

---

## 5. Remaining Risks & Rollback

- **Remaining risks:** On `Windows 11 Home`, same-user local processes share user-level environment/filesystem access; `bridge.js` and `daemon.js` startup guards have not yet been runtime-verified in live subprocesses; `AgentLoop` local commit `306fa99` is not pushed to upstream `aiedwardyi/AgentLoop` (no upstream write access).
- **Rollback:** `git -C C:\PROJECT\agentloop-test\AgentLoop revert --no-edit 306fa99f364c6d61442200a6fd6c4bf5fa4cf782`
