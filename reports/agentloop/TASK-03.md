# TASK 03 — Design a Safe AgentLoop Read-only Test

## 1. Executive Summary

Static source inspection of `aiedwardyi/AgentLoop` (`main` branch, `package.json` version `1.2.0`) confirms that AgentLoop's built-in MCP servers (`bridge.js` over HTTP and `src/mcp-server.js` over stdio) **do not support a read-only mode or tool allowlisting**. Both transports expose all four tools defined in `src/tools.js` (`agentloop_status`, `dispatch_task`, `start_loop`, and `send_message`) unconditionally. While `agentloop_status` carries an advisory `readOnlyHint: true` annotation, `callTool()` enforces no restriction against invoking the remaining mutation tools.

To test `Antigravity Desktop -> MCP -> AgentLoop -> status response` without exposing task-dispatch, loop-start, or message-send capabilities to Antigravity Desktop, **Option A** (a separate, minimal local stdio MCP server that registers and implements only `agentloop_status` via `GET http://127.0.0.1:5757/api/state`) is recommended. It technically eliminates mutation tools at the MCP boundary without modifying AgentLoop's source code or starting `bridge.js`, though the AgentLoop daemon's own `127.0.0.1:5757` HTTP API remains unauthenticated to other local processes while running.

No code was modified, no dependencies were installed, and no AgentLoop service or engine was executed during this investigation.

---

## 2. Source Files and Relevant Code Locations Inspected

All AgentLoop source files were inspected read-only from `https://raw.githubusercontent.com/aiedwardyi/AgentLoop/main/`:

- **`src/tools.js`**
  - Lines 1–2: Shared tool definitions and dispatch used by both `bridge.js` (HTTP) and `src/mcp-server.js` (stdio).
  - Lines 12–45 (`daemonRequest`): Issues `GET` or `POST` requests to `127.0.0.1:<dashboardPort>` (default `5757`).
  - Lines 52–77 (`statusSnapshot`): Maps `/api/state` into `{ daemonAlive, counts, runningTasks, recentResults }`.
  - Lines 98–152 (`tools` array): Hardcoded array of 4 tools: `agentloop_status` (`readOnlyHint: true`), `dispatch_task` (`readOnlyHint: false`), `start_loop` (`readOnlyHint: false`), and `send_message` (`readOnlyHint: false`).
  - Lines 160–216 (`callTool`): Dispatches `agentloop_status` -> `GET /api/state`, `dispatch_task` -> `POST /api/dispatch`, `start_loop` -> `POST /api/loop`, and `send_message` -> `POST /api/message`.
- **`bridge.js`**
  - Lines 12–13, 46–77 (`readToken`): Reads or generates a 32-byte random hex token (`crypto.randomBytes(32).toString('hex')`) in `state/mcp-token` (`mode: 0o600`).
  - Lines 160–181 (`timingSafeEqual`, `authorized`): Validates `Authorization: Bearer <token>` or `?key=<token>` using `crypto.timingSafeEqual()`.
  - Lines 183–218 (`handleMessage`): Returns `{ tools }` verbatim on `tools/list` and delegates `tools/call` directly to `callTool(message.params)`.
  - Lines 305–309 (`start`): Binds exclusively to `127.0.0.1` on `bridgePort()` (default `5758`).
- **`src/mcp-server.js`**
  - Lines 1–109: Newline-delimited JSON-RPC 2.0 stdio transport; imports `{ tools, callTool }` from `./tools`, returns `{ tools }` verbatim on `tools/list`, and delegates `tools/call` to `callTool()`. Uses no token authentication.
- **`src/daemon.js`**
  - Lines 121–125 (`spawnEngine`): Looks up and spawns `codex` or `claude` CLI only when executing a worker/critic cycle.
  - Lines 193–196 (`bridgePort`), 231–238 (`readBridgeToken`), 240–322 (`detectQuickTunnelHostname`, `bridgeDetails`): Probes local ports `20241–20245` (`/quicktunnel`) for an existing Cloudflare Quick Tunnel and returns `{ running, port, localEndpoint, connectorUrl, publicUrl, token }`.
  - Lines 324–361 (`startBridge`), 363–385 (`stopBridge`): Spawns/stops `bridge.js` on demand.
  - Lines 1910–1950 (`daemonState` / `/api/state` payload): Reports daemon status, bridge status, per-engine `installed` boolean (`engines.available`), task counts, and task lists.
  - Lines 2010–2044 (`dispatch`): Handles `POST /api/dispatch` without authentication.
  - Lines 2315–2378 (`createLoop`): Handles `POST /api/loop` without authentication; validates `PLAN.md` presence and `knownEngines`, and seeds `STATE.md`/`GUIDELINES.md`.
  - Lines 2495–2554 (`handleRequest` routes): Routes `GET /api/state`, `GET /api/bridge`, `POST /api/dispatch`, `POST /api/loop`, `POST /api/bridge/start`, `POST /api/bridge/stop`, `POST /api/cancel`, `POST /api/message` with no authentication middleware.
  - Lines 2806–2853 (`start`): Starts the daemon HTTP server on `127.0.0.1:<dashboardPort>` (default `5757`); calls `recoverBridgeHeartbeat()` (line 2820) but does not auto-start `bridge.js`.
- **`config.json`**
  - Sets `dashboardPort: 5757`, `defaultEngine: "codex"`, `mcpBridge: { port: 5758 }`.
- **Antigravity Documentation**
  - `https://antigravity.google/docs/mcp.md`: Documents Antigravity App (Desktop) MCP client support configured via **Customizations -> MCP Servers** (`stdio` and HTTP transports).

---

## 3. Verified Findings

### Source-Code Observations
1. **Unconditional tool exposure:** `src/tools.js` defines all four tools in a single static array. Neither `bridge.js` nor `src/mcp-server.js` filters `tools/list` or blocks `tools/call` by tool name, config flag, CLI argument, or environment variable.
2. **Hiding vs. preventing invocation:** `agentloop_status` has `annotations: { readOnlyHint: true }`, which is only an advisory hint for MCP clients. Removing a tool from a client UI or relying on `readOnlyHint` does not prevent `callTool()` from executing `dispatch_task`, `start_loop`, or `send_message`.
3. **Unauthenticated daemon HTTP API (`127.0.0.1:5757`):** `src/daemon.js` binds exclusively to `127.0.0.1:5757` and enforces no authentication on any route—including `GET /api/state`, `GET /api/bridge` (which returns the plaintext MCP token and `?key=<token>` URL), `POST /api/dispatch`, `POST /api/loop`, and `POST /api/message`.
4. **Bridge authentication (`127.0.0.1:5758`):** `bridge.js` binds exclusively to `127.0.0.1:5758` and requires a 256-bit random hex token (`state/mcp-token`) via `Authorization: Bearer` or `?key=`. `src/mcp-server.js` (stdio) has no token auth.
5. **Bridge startup:** Starting `node src\daemon.js` does not start `bridge.js`; the bridge only starts on `POST /api/bridge/start` or manual `node bridge.js`.
6. **Engine dependency:** `start()` in `src/daemon.js` does not require `codex` or `claude` to be installed. `GET /api/state` reports `installed: false` for missing engines.

### Reasoned Conclusions (Inferences from Source)
- **Inference:** Because `agentloop_status` only performs `GET http://127.0.0.1:5757/api/state` and formats `statusSnapshot()`, it can return valid daemon status even when neither `codex` nor `claude` is installed.
- **Inference:** Connecting Antigravity Desktop directly to `bridge.js` or `src/mcp-server.js` would expose `dispatch_task`, `start_loop`, and `send_message` to the model/MCP client, violating the read-only test requirement.

---

## 4. Comparison of Options A, B, and C

| Criterion | Option A: Separate minimal MCP server (only `agentloop_status`) | Option B: Patched AgentLoop MCP server with tool allowlisting | Option C: Separate local read-only HTTP wrapper |
| :--- | :--- | :--- | :--- |
| **Endpoint access** | Wrapper process accesses only `GET 127.0.0.1:5757/api/state`. Antigravity Desktop communicates only with the wrapper (stdio). | Patched `bridge.js` / `mcp-server.js` accesses `127.0.0.1:5757`; other routes remain in `src/tools.js` unless gated. | HTTP wrapper accesses `GET 127.0.0.1:5757/api/state`, but Antigravity Desktop still needs an MCP server to call it. |
| **Mutation tools technically unavailable?** | **Yes** at the MCP boundary: `dispatch_task`, `start_loop`, and `send_message` do not exist in the wrapper's code or `tools/list`. | **Yes, if correctly patched** in both `tools/list` and `callTool()`, but depends on maintaining a custom patch to upstream AgentLoop. | **Partially**: HTTP wrapper blocks mutations, but Antigravity Desktop cannot speak plain REST without an MCP layer. |
| **Local unauthenticated access risk** | Any local process on the machine can still call `127.0.0.1:5757` directly while `daemon.js` is running. | Same: `127.0.0.1:5757` remains unauthenticated to any local process. | Same: `127.0.0.1:5757` remains unauthenticated to any local process. |
| **Secret / MCP token exposure** | **None**: `bridge.js` stays stopped; `state/mcp-token` is never created or stored in Antigravity config. | If using `bridge.js` HTTP with `?key=`, token is persisted in Antigravity config/URLs. Stdio avoids tokens. | No AgentLoop token needed, unless the wrapper adds its own auth. |
| **Antigravity Desktop compatibility** | Connects via documented **Customizations -> MCP Servers** (`stdio` command: `node <wrapper.js>`). | Connects via documented **Customizations -> MCP Servers** (`stdio` or HTTP). | Not directly usable as an MCP server without adding an MCP wrapper on top. |
| **Required changes / software** | One standalone ~60-line Node.js script (zero npm dependencies, uses existing Node.js `v24.16.0`). No AgentLoop source edits. | Requires modifying AgentLoop's `src/tools.js` / `bridge.js` / `src/mcp-server.js` (diverges from upstream). | Requires a new HTTP service **plus** an MCP adapter (unnecessary extra hop). |

---

## 5. Recommended Approach and Rationale

**Recommended approach: Option A — A separate minimal stdio MCP server exposing only `agentloop_status`.**

**Rationale:**
1. **Technical enforcement (not UI hiding):** The wrapper literally implements only `initialize`, `notifications/initialized`, `ping`, `tools/list` (returning only `agentloop_status`), and `tools/call` (handling only `agentloop_status` -> `GET http://127.0.0.1:5757/api/state`). `dispatch_task`, `start_loop`, and `send_message` cannot be invoked because they are absent from the server.
2. **Zero upstream modification:** AgentLoop can be cloned cleanly into an isolated test directory without patching its source code.
3. **Zero token/tunnel exposure:** Running via local `stdio` with `bridge.js` stopped avoids creating `state/mcp-token`, avoids `?key=` URL secrets, and uses no network listener for MCP.
4. **Minimal footprint:** Uses only Node.js built-in modules (`node:http`, `process.stdin`/`stdout`), matching the local environment (`Node.js v24.16.0` already installed).

---

## 6. Security Risks and Mitigations

1. **Risk: AgentLoop daemon (`127.0.0.1:5757`) is unauthenticated to local processes.**
   - *Mitigation:* Run the daemon only for the duration of the short manual test, on a single-user trusted workstation, with no `codex`/`claude` engine installed (so even if `/api/dispatch` were called locally, `spawnEngine()` cannot execute any coding agent).
2. **Risk: Accidental execution against real repositories (`C:\PROJECT\Governance`).**
   - *Mitigation:* Place AgentLoop and the test wrapper in a separate isolated folder (e.g., `C:\PROJECT\agentloop-test`), never point AgentLoop at `C:\PROJECT\Governance`, and keep `Governance` unmodified.
3. **Risk: Accidental exposure of `bridge.js` or external tunnels.**
   - *Mitigation:* Do not start `bridge.js` (`POST /api/bridge/start`) and do not start `cloudflared` or any external tunnel.
4. **Risk: Malformed/unexpected `/api/state` response or daemon offline.**
   - *Mitigation:* The wrapper should treat `/api/state` strictly as read-only JSON, bound timeout (e.g., 5s), and return `{ daemonAlive: false, ... }` or an MCP `isError: true` message on failure without writing any files.

---

## 7. Proposed Test Procedure (Not Executed; Requires Separate Owner Approval)

### Components Involved
1. **AgentLoop daemon** (`node src\daemon.js` in `C:\PROJECT\agentloop-test\AgentLoop`), listening only on `127.0.0.1:5757`.
2. **Minimal read-only stdio MCP wrapper** (`C:\PROJECT\agentloop-test\readonly-mcp.js`), zero dependencies, exposing only `agentloop_status`.
3. **Antigravity Desktop** configured via **Customizations -> MCP Servers** to launch `node C:\PROJECT\agentloop-test\readonly-mcp.js` over `stdio`.

### Bindings, Authentication, Allowed & Prohibited Operations
- **Network bindings:** `127.0.0.1:5757` (AgentLoop daemon only). No MCP HTTP port (`5758` stays closed). No external tunnels.
- **Authentication:** Local OS process boundary (`stdio` child process spawned by Antigravity Desktop).
- **Allowed operations:** `GET http://127.0.0.1:5757/api/state` via `agentloop_status`.
- **Prohibited operations:** `bridge.js` startup, `dispatch_task`, `start_loop`, `send_message`, `POST /api/dispatch`, `POST /api/loop`, installing `codex`/`claude`, or touching `C:\PROJECT\Governance`.

### Preconditions & Isolation
- Owner explicitly approves cloning `AgentLoop` into `C:\PROJECT\agentloop-test\AgentLoop` and creating `readonly-mcp.js`.
- `C:\PROJECT\Governance` remains untouched and clean.
- Ports `5757` and `5758` are free before starting.

### Minimal Steps
1. Clone `https://github.com/aiedwardyi/AgentLoop.git` into `C:\PROJECT\agentloop-test\AgentLoop`.
2. Create `C:\PROJECT\agentloop-test\readonly-mcp.js` implementing JSON-RPC 2.0 stdio with only `agentloop_status`.
3. Start the AgentLoop daemon: `node C:\PROJECT\agentloop-test\AgentLoop\src\daemon.js`.
4. Register `readonly-mcp.js` in Antigravity Desktop (**Customizations -> MCP Servers**) and verify only 1 tool (`agentloop_status`) appears.
5. In a new Antigravity Desktop chat, ask to check AgentLoop status using `agentloop_status`.
6. Stop the AgentLoop daemon (`Ctrl+C`) when finished.

### Expected Successful Result
- Antigravity Desktop lists only `agentloop_status`.
- Calling `agentloop_status` returns JSON with `daemonAlive: true`, `counts: { pending: 0, running: 0, done: 0, failed: 0 }`, `runningTasks: []`, and `recentResults: []`.

### Failure Conditions & Rollback
- **Failure conditions:** Daemon fails to bind `127.0.0.1:5757`, Antigravity Desktop fails to handshake over `stdio`, or more than one tool is listed.
- **Rollback:** Stop `node src\daemon.js`, remove the `readonly-mcp.js` entry from Antigravity Desktop **Customizations -> MCP Servers**, and delete `C:\PROJECT\agentloop-test`.

---

## 8. Unresolved Questions

The following cannot be established from static source inspection alone and require a separately approved runtime test:
1. Whether `node src\daemon.js` starts and serves `GET /api/state` cleanly on this specific Windows 11 host with `Node.js v24.16.0` and no `codex`/`claude` installed.
2. Whether Antigravity Desktop's MCP client (`stdio` transport) completes `initialize` -> `notifications/initialized` -> `tools/list` -> `tools/call` cleanly with a minimal custom Node.js `stdio` script on Windows.
3. Whether Antigravity Desktop surfaces `structuredContent` alongside `content[0].text` or only reads `content[0].text` from `agentloop_status`.

---

## 9. Investigation Integrity Statement

No source code, configuration, credentials, or repository files were modified, created, or deleted during the TASK 03 investigation, and no AgentLoop daemon, bridge, MCP server, or coding agent engine was executed.
