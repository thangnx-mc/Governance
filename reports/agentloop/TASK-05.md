# TASK 05 — AgentLoop API Hardening Design

## 1. Executive Summary

This report defines a minimal, fail-closed security hardening design for `aiedwardyi/AgentLoop` so Antigravity Desktop can retrieve daemon status (`agentloop_status`) without exposing task execution, mutation, or token-leakage surfaces—and without requiring Windows Pro, Hyper-V, or third-party virtualization.

Upstream AgentLoop (`src/daemon.js`, `src/tools.js`, `bridge.js`, `src/mcp-server.js`) binds its primary HTTP API to `127.0.0.1:5757` with **no authentication**, exposes plaintext MCP tokens via `GET /api/bridge`, accepts unauthenticated mutations (`POST /api/dispatch`, `POST /api/loop`, `POST /api/bridge/start`, `POST /api/message`, `POST /api/cancel`), and registers all four MCP tools unconditionally.

**Recommended hardening (Option D — Combined Hardening):**
1. **Deny-by-default `readOnly` mode** (`readOnly !== false` fail-closed default) in `src/daemon.js` and `src/tools.js` that returns `403` on all `POST` mutation routes and `GET /api/bridge`, disables `fillSlots()` execution, and restricts MCP `tools/list` and `callTool()` strictly to `agentloop_status`.
2. **Bearer-token authentication** on `/api/*` in `src/daemon.js` (using `crypto.timingSafeEqual`, no `?key=` query-string tokens, no unauthenticated `/api/bridge` secret disclosure).
3. **Dedicated read-only `stdio` MCP transport** (keeping `bridge.js` on `127.0.0.1:5758` stopped).

No source code or configuration was modified, and no service, daemon, bridge, or agent engine was executed during this task.

---

## 2. API Attack Surface

### HTTP Routes (`src/daemon.js` — `127.0.0.1:5757`, unauthenticated)
| Method & Path | Handler / Line(s) | Classification | Risk / Exposure |
| :--- | :--- | :--- | :--- |
| `GET /`, `GET /index.html` | `serveDashboard` (2497–2500) | Read-only UI | Serves local dashboard HTML; UI can trigger `POST` routes. |
| `GET /api/state` | `state.sanitizeState(daemonState())` (2502–2505) | Read-only status | Strips absolute paths; exposes PID, port, engine list, task counts, and task titles/statuses. |
| `GET /api/bridge` | `bridgeDetails()` (2507–2510, 304–322) | **Secret disclosure** | Returns plaintext `token` (`state/mcp-token`), `connectorUrl` (`?key=<token>`), and `publicUrl`. |
| `GET /api/log/*` | `serveLog` (2512–2515, 2405–2414) | Read-only logs | Reads task/cycle log lines by validated ID (`^[A-Za-z0-9_-]+$`). |
| `POST /api/dispatch` | `dispatch` (2517–2520, 2010–2044) | **Mutation / Exec** | Enqueues one-shot task to `state/pending/` for `fillSlots()` execution. |
| `POST /api/loop` | `createLoop` (2522–2525, 2315–2378) | **Mutation / Exec** | Validates `PLAN.md`, seeds `STATE.md`/`GUIDELINES.md`, enqueues loop. |
| `POST /api/bridge/start` | `startBridge()` (2527–2530, 324–361) | **Mutation** | Spawns `bridge.js` on `127.0.0.1:5758`. |
| `POST /api/bridge/stop` | `stopBridge()` (2532–2536, 363–385) | **Mutation** | Stops `bridge.js`. |
| `POST /api/cancel` | `cancelTask` (2538–2541, 2416–2491) | **Mutation** | Cancels active worker/loop and terminates child process. |
| `POST /api/message` | `createMessage` (2543–2546, 2046–2076) | **Mutation** | Appends message to `state/messages`. |
| `POST /api/answer` | Inline stub (2548–2551) | Disabled | Returns `400 { error: 'not enabled' }`. |

### Indirect Execution Paths & MCP Surface
- **Background polling (`src/daemon.js`):** `tick()` (line 2556) calls `fillSlots()` (lines 1687–1705), which reads `state/pending` and calls `startLoop()` / `startTask()` -> `spawnEngine()` (line 121). Any task file placed in `state/pending` will be executed unless `fillSlots()` is gated.
- **MCP Transports (`bridge.js` on `127.0.0.1:5758` and `src/mcp-server.js` over `stdio`):** Both import `{ tools, callTool }` from `src/tools.js` (lines 98–216), exposing `agentloop_status`, `dispatch_task`, `start_loop`, and `send_message` with no filtering or read-only enforcement.

---

## 3. Source Evidence

All findings are derived from read-only inspection of `https://raw.githubusercontent.com/aiedwardyi/AgentLoop/main/`:
- `src/daemon.js`: `handleRequest()` (lines 2493–2554), `bridgeDetails()` (lines 304–322), `dispatch()` (lines 2010–2044), `createLoop()` (lines 2315–2378), `fillSlots()` (lines 1687–1705), `recoverRunningTasks()` (lines 2565–2615), `start()` (lines 2806–2853).
- `src/tools.js`: `tools` array (lines 98–152), `callTool()` (lines 160–216), `daemonRequest()` (lines 12–45), `statusSnapshot()` (lines 52–77).
- `bridge.js`: `readToken()` (lines 46–77), `authorized()` (lines 171–181), `handleMessage()` (lines 183–218), `start()` (lines 291–310).
- `src/mcp-server.js`: `handleMessage()` (lines 25–60).
- `src/state.js`: `sanitizeState()` (lines 23–43).
- `test/`: `daemon.test.js`, `tools.test.js`, `state.test.js`, `sandbox.test.js`, `engines.test.js`, `prompts.test.js`, `ui.test.js`, `e2e.test.js`.

---

## 4. Options Comparison

| Criterion | Option A: Disable Mutation Endpoints | Option B: Auth on Every HTTP Endpoint | Option C: Dedicated Read-Only Service | Option D: Combined Hardening (A+B+C) |
| :--- | :--- | :--- | :--- | :--- |
| **Blocks direct `POST /api/dispatch` & `/api/loop`?** | Yes (returns `403`). | Only if caller lacks token. | **No**, if original `daemon.js` still runs on `5757`. | **Yes** (disabled by default + auth required). |
| **Prevents `/api/bridge` token leak?** | Only if `/api/bridge` is also disabled. | Yes, if `/api/bridge` requires auth or omits token. | Yes in wrapper, not in original `daemon.js`. | **Yes** (`/api/bridge` disabled in read-only mode). |
| **Prevents indirect `state/pending` execution?** | Only if `fillSlots()` is also gated. | No (local file drop still executes). | No. | **Yes** (`fillSlots()` skipped in read-only mode). |
| **Localhost not treated as boundary?** | Partial (unauthenticated `GET /api/state` & `/api/log`). | **Yes** (requires Bearer token). | Partial. | **Yes** (Bearer token + read-only enforcement). |
| **Maintains upstream compatibility?** | Small diff in `daemon.js` / `tools.js`. | Moderate diff in `daemon.js`. | Zero diff if wrapper-only, but leaves `5757` open. | Small, localized, config-gated diff. |

---

## 5. Threat Analysis (Failure Cases)

1. **Antigravity attempts to call a mutation endpoint/tool:** `src/tools.js` omits `dispatch_task`, `start_loop`, and `send_message` from `tools/list` and `callTool()` returns an error for any tool other than `agentloop_status`. Even if Antigravity attempts an HTTP `POST`, `daemon.js` rejects it with `403`.
2. **Another local process sends an HTTP `POST` directly to `127.0.0.1:5757`:** Rejected with `401 Unauthorized` (missing Bearer token) **and** `403 Forbidden` (read-only mode).
3. **An unauthenticated request accesses `/api/bridge`:** Rejected with `401 Unauthorized` (and `403 Forbidden` in read-only mode); `bridgeDetails()` never returns `token` or `connectorUrl`.
4. **A token leaks from configuration or logs:**
   - Tokens must **not** be stored in `config.json` or passed via `?key=` URL query strings.
   - Use `Authorization: Bearer <token>` only; never log `Authorization` headers or token values.
   - *Residual limitation:* If a same-user local process can read `state/daemon-token` on disk, file-based token auth is bypassable by that same OS user. Using an ephemeral in-memory token passed via process environment to the `stdio` child (or restricting NTFS ACLs) mitigates disk leakage.
5. **The daemon restarts with default settings:** `readOnly` defaults to `true` (`store.config.readOnly !== false`), so missing or reset `config.json` fails closed into read-only mode.
6. **A future AgentLoop update reintroduces an exposed route:** Because `handleRequest()` enforces auth and `readOnly` gating **at the top of `handleRequest()`** (allowlisting only `GET /`, `GET /index.html`, `GET /api/state` in read-only mode) rather than blacklisting individual routes, newly added routes are blocked by default.
7. **An unexpected route or tool is registered:** `handleRequest()` allowlist rejects unknown routes with `403`/`404`; `src/tools.js` allowlist (`ALLOWED_TOOLS = new Set(['agentloop_status'])`) rejects unknown tools.

---

## 6. Recommended Hardening Architecture

**Option D — Combined Hardening (Deny-by-Default):**
- **Security boundary:**
  1. **HTTP API boundary (`127.0.0.1:5757`):** Top-level `handleRequest()` gate in `src/daemon.js` enforces (a) Bearer token authentication (`crypto.timingSafeEqual`) on `/api/*` and (b) strict read-only route allowlist (`GET /api/state` only) when `readOnly !== false`.
  2. **Execution boundary:** `tick()` skips `fillSlots()` when `readOnly !== false`, preventing any `spawnEngine()` invocation.
  3. **MCP boundary (`stdio`):** `src/mcp-server.js` (or dedicated `readonly-mcp.js`) exposes only `agentloop_status`; `bridge.js` (`127.0.0.1:5758`) stays stopped and `POST /api/bridge/start` is blocked.
- **No VM/Hyper-V required:** Eliminates mutation and token-disclosure risks at the application/API boundary on `Windows 11 Home`.

---

## 7. Minimal Patch Specification (Design Only — Not Implemented)

- **Files to modify (in an isolated clone only):**
  1. `config.json`: Add `"readOnly": true`.
  2. `src/daemon.js`:
     - Add `isReadOnly()` helper returning `store.config.readOnly !== false` (fail-closed default).
     - Add `requireApiAuth(req)` checking `Authorization: Bearer <token>` against an ephemeral or `0o600` daemon token using `crypto.timingSafeEqual`.
     - At the top of `handleRequest()`, enforce `requireApiAuth(req)` for `/api/*` and reject any route other than `GET /`, `GET /index.html`, `GET /api/state` with `403` when `isReadOnly()` is true.
     - In `tick()`, skip `fillSlots()` when `isReadOnly()` is true.
  3. `src/tools.js`:
     - Filter exported `tools` to `agentloop_status` only when `store.config.readOnly !== false`.
     - In `callTool()`, reject any tool other than `agentloop_status` when `store.config.readOnly !== false`, and pass the Bearer header in `daemonRequest()`.
- **Upstream update review:** Maintain the patch as a small, isolated commit/diff on top of upstream `main`; before pulling upstream updates, diff `handleRequest()` and `src/tools.js` to verify no routes bypass the top-level gate.

---

## 8. Regression Test Plan

### Automated Tests (Node.js test runner, `test/daemon.test.js` & `test/tools.test.js`)
1. `GET /api/state` with valid Bearer token returns `200` and valid `statusSnapshot`.
2. `GET /api/state` without token returns `401`.
3. `GET /api/bridge` returns `401` (unauthenticated) and `403` (authenticated in read-only mode), never returning a token.
4. `POST /api/dispatch`, `POST /api/loop`, `POST /api/bridge/start`, `POST /api/cancel`, `POST /api/message` all return `403` in read-only mode (even with valid token).
5. Restarting daemon with `readOnly` omitted from `config.json` still enforces `403` on mutations (fail-closed default).
6. `tools/list` returns only `agentloop_status`; `callTool({ name: 'dispatch_task' })` returns `isError: true`.

### Manual Integration Tests (Antigravity Desktop)
1. Register the read-only `stdio` MCP server in Antigravity Desktop and verify only `agentloop_status` appears.
2. Invoke `agentloop_status` from chat and confirm valid status JSON is returned.

---

## 9. Rollback Strategy

- Stop the hardened AgentLoop daemon (`Ctrl+C`), remove the MCP entry from Antigravity Desktop, and revert the isolated local patch (`git checkout -- .` in the isolated test clone) or delete the isolated test folder. `C:\PROJECT\Governance` remains unaffected.

---

## 10. Unresolved Questions

1. Whether `npm test` (upstream Node.js test suite) passes out-of-the-box on Windows 11 with `Node.js v24.16.0` before applying any hardening patch.
2. Whether Antigravity Desktop's `stdio` MCP configuration cleanly passes an environment variable (for an ephemeral Bearer token) to the spawned Node.js process on Windows.

---

## 11. Investigation Integrity Statement

- No software, dependencies, plugins, or MCP servers were installed or updated.
- No source code or configuration files in AgentLoop or Governance were modified.
- No Windows settings, firewall rules, accounts, permissions, or registry entries were modified.
- No AgentLoop service, daemon, bridge, or agent engine was executed.
