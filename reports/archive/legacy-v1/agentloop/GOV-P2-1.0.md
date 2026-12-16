# GOV-P2-1.0 — Component Integration Surface Audit & Verification Plan

## 1. Executive Summary

- **Task Profile:** `C — HIGH-RISK / SECURITY / PROTOCOL AUDIT` (Read-only audit; zero source, test, or configuration modifications).
- **Baseline Commit:** `cd86365e0e017cabd9c670d3c499f9c4b8623e5f` (`HEAD == origin/main`, clean working tree).
- **Boundary 1 — Browser Extension ↔ Governance Broker:** **NOT IMPLEMENTED / NOT VERIFIED**. No Browser Extension source, manifest, native-messaging host, or test exists in the tracked repository. Furthermore, `broker.js:197-200` unconditionally rejects any HTTP request with an `Origin` header (`403 Forbidden host or origin.`) and provides no CORS/preflight support, blocking direct browser-context `fetch()` from a `chrome-extension://` origin unless bridged via a Native Messaging host or an explicitly authorized Broker `Origin` allow-list. External OpenAI MCP Events / tunnel dependencies (`EXT-01`–`EXT-04`) remain **`NOT VERIFIED`**.
- **Boundary 2 — Antigravity Desktop ↔ `broker-mcp.js`:** **IMPLEMENTED (`broker-mcp.js`) / INTEGRATION `NOT VERIFIED`**. `broker-mcp.js` implements stdio JSON-RPC 2.0 (`2025-06-18` / `2025-03-26` / `2024-11-05`) with `7` tools (`broker_task_state` read-only + `6` mutating tools) and `events/subscribe` / `events/unsubscribe`, authenticating to `127.0.0.1:5761` via `BROKER_API_TOKEN` without an `Origin` header. Antigravity Desktop `2.38.0` generic `stdio` MCP client support is **`VERIFIED`** (via `agentloop-readonly`), but `broker-mcp.js` is **not configured** in `C:\Users\nguye\.gemini\config\mcp_config.json` and has **not** been called from Antigravity Desktop. Broker-to-Desktop push (`Direction B`) remains **`UNSUPPORTED`**.

---

## 2. Baseline and Inspected File Inventory

### 2.1 Frozen Baseline References (`[VERIFIED]`)

| File | Baseline Blob SHA |
| --- | --- |
| `docs/ROADMAP.md` | `af6fe3f171c4a1d4a1fe4563f45de827859b81e2` |
| `docs/PROJECT_CONTEXT.md` | `6fb487c4783594fbded53fee59ac3f04cbea61b6` |
| `docs/ARCHITECTURE.md` | `e0a5f7c4382d3ab1236221fceea3cd02dc072922` |
| `docs/GOVERNANCE_STANDARDS.md` | `e86ace96546f04faad357c5a8bc9bf6fb4225f6f` |
| `docs/TESTING_AND_EVIDENCE.md` | `7df23a9a7148c7b7b0ec41688805820f35f13b23` |
| `reports/agentloop/ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md` | `b570754fac7a44b9433bc7e2f308da0885c997d7` |

### 2.2 Tracked Repository Component Inventory (`[VERIFIED]` via `git ls-files`)

| Component | Tracked Paths | State |
| --- | --- | --- |
| Governance Broker | `implementation/broker/src/{broker.js,broker-mcp.js,store.js,webhook.js}`, `test/{phase1.test.js,ef51.test.js}`, `README.md` | **`IMPLEMENTED`** |
| Owner Console | `implementation/owner-console/src/{server.js,broker-client.js,sanitize.js}`, `public/{index.html,app.js,styles.css}`, `test/owner-console.test.js`, `README.md` | **`IMPLEMENTED`** |
| Browser Extension | *(none)* | **`NOT IMPLEMENTED`** |
| Local Agent Runner | *(none)* | **`NOT IMPLEMENTED`** |
| Desktop `mcp_config.json` (`C:\Users\nguye\.gemini\config\mcp_config.json`) | Read-only local check: contains only `agentloop-readonly` (`command`, `args` to `C:\PROJECT\agentloop-test\AgentLoop\src\mcp-launcher.js`, empty `envKeys`/`headerKeys`); no `broker-mcp` entry | **`NOT CONFIGURED`** (`broker-mcp.js`) |

---

## 3. Extension ↔ Broker Findings

1. **Repository Absence (`[VERIFIED]`):** Zero Browser Extension files exist in `thangnx-mc/Governance` (`git ls-files` shows only `implementation/broker/` and `implementation/owner-console/`).
2. **Broker `Origin` / `Host` / CORS Contract (`[VERIFIED]` in `broker.js:179-206`):**
   - `isAllowedHost(req)` accepts only `127.0.0.1:<port>` or `localhost:<port>`.
   - `req.headers?.origin !== undefined` is unconditionally rejected with `HTTP 403 Forbidden host or origin.` (`broker.js:197-200`).
   - Broker emits no `Access-Control-Allow-*` headers and has no `OPTIONS` preflight handler.
   - **Integration Consequence:** Browser-context `fetch()` from a Manifest V3 extension (`Origin: chrome-extension://<id>`) or web page will fail with `403` against the current Broker unless bridged via a local Native Messaging host (no `Origin` header) or an explicitly authorized, pinned `Origin` allow-list in Broker.
3. **Required Broker Endpoints for Extension (`[VERIFIED]` in `broker.js`):**
   - **Read:** `GET /health` (`owner | worker | pet`), `GET /tasks`, `GET /tasks/:id`, `GET /events?sinceSeq=...&limit=...`.
   - **Owner Task Actions (if Extension acts as `owner`):** `POST /tasks` (`idempotencyKey`, `summary`, `mode !== 'DISCUSS'`), `POST /tasks/:id/approve`, `POST /tasks/:id/abort`, `POST /tasks/:id/cancel`, `POST /tasks/:id/ack-failure`, `POST /pause`.
   - **Pull Cursors:** `POST /consumers/:id/ack`, `POST /consumers/:id/resync` (role-bound via `ROLE_TO_CONSUMER_ID`).
4. **`EXT-01`–`EXT-04` Audit (`[NOT VERIFIED]` per `TASK-EF-5.0.3.md:206-211`, `REQUIREMENTS.md:9, 30`):**

| ID | Dependency | Classification | Notes |
| --- | --- | --- | --- |
| `EXT-01` | Work-chat MCP Events eligibility | **`NOT VERIFIED`** | No live Work-chat / ChatGPT MCP `events/subscribe` handshake verified. |
| `EXT-02` | Secure MCP Tunnel availability | **`NOT VERIFIED`** | No live tunnel endpoint stability or header forwarding verified. |
| `EXT-03` | Live callback verification & secret rotation | **`NOT VERIFIED`** | Verified locally with mocks (`ef51.test.js`), not against live external platform. |
| `EXT-04` | Platform billing / entitlement | **`NOT VERIFIED`** | Live platform plan/tier quota behavior not verified. |

5. **Security Risks (`[VERIFIED]`):**
   - Storing `BROKER_OWNER_TOKEN` in an extension requires strict isolation from `chatgpt.com` page/DOM scripts so untrusted web content cannot exfiltrate tokens or forge `owner` mutations.
   - Weakening `broker.js:197` to accept wildcard `Origin` headers would expose localhost Broker to DNS-rebinding or cross-origin CSRF attacks.

---

## 4. Desktop ↔ Broker MCP Findings

1. **`broker-mcp.js` Transport & Protocol (`[VERIFIED]` in `broker-mcp.js:1-260`):**
   - Uses newline-delimited JSON-RPC 2.0 over `stdin`/`stdout` (`process.stdin` line buffering, `process.stdout.write`).
   - Supports `PROTOCOL_VERSION = '2025-06-18'` and `SUPPORTED_VERSIONS = {'2024-11-05', '2025-03-26', '2025-06-18'}`.
   - Handles `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `events/subscribe`, and `events/unsubscribe`.
2. **Tool Inventory & Schemas (`[VERIFIED]` in `broker-mcp.js:7-116`):**
   - `broker_task_state` (`readOnlyHint: true`): `GET /tasks` or `GET /tasks/:id`.
   - `broker_next_task` (`readOnlyHint: false`): `POST /tasks/next` (returns `{ task, paused }`).
   - `broker_heartbeat` (`readOnlyHint: false`): `POST /tasks/:id/heartbeat`.
   - `broker_report_result` (`readOnlyHint: false`): `POST /tasks/:id/result`.
   - `broker_report_failure` (`readOnlyHint: false`): `POST /tasks/:id/fail`.
   - `broker_cancel_ack` (`readOnlyHint: false`): `POST /tasks/:id/cancel-ack`.
   - `broker_cancel_confirm` (`readOnlyHint: false`): `POST /tasks/:id/cancel-confirm` (`{ executionGen }`; Broker invokes internal `terminationVerifier` and fails closed `409` when `null`).
3. **Authentication & Connectivity (`[VERIFIED]` in `broker-mcp.js:118-142`):**
   - Reads `BROKER_PORT` (default `5761`) and `BROKER_API_TOKEN` from environment variables; sends `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${token}`, and **no `Origin` header**, with a `5000 ms` HTTP timeout.
   - Note: `BROKER_API_TOKEN` authenticates as `worker` role (`broker.js:191`), so `broker-mcp.js` cannot invoke `owner`-only endpoints (`POST /tasks`, `approve`, `abort`, `cancel`, `ack-failure`, `pause`) unless explicitly given an owner token (which would violate least privilege for an agent worker).
4. **Desktop Compatibility & Client/Server Boundary (`[VERIFIED]` / `[NOT VERIFIED]`):**
   - Antigravity Desktop `2.38.0` supports `stdio` MCP servers configured in `C:\Users\nguye\.gemini\config\mcp_config.json` (`ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md` `[VERIFIED]`; `agentloop-readonly` `[TESTED / PASS]`).
   - **Client vs. Server:** Antigravity Desktop acts solely as an **MCP client** (`Direction A`); `broker-mcp.js` is the **MCP server**. Broker cannot push tasks into Antigravity Desktop (`Direction B` = **`UNSUPPORTED`**).
   - **Actual `broker-mcp.js` Integration Evidence:** **`NOT VERIFIED`**. No existing report or log demonstrates Antigravity Desktop calling `broker-mcp.js` (`mcp_config.json` has no `broker-mcp` entry).

---

## 5. Protocol and Security Assessment

- **Broker Centrality (`[VERIFIED]`):** Broker (`127.0.0.1:5761`) remains the sole task/event/RBAC authority. Owner Console (`127.0.0.1:5762`) communicates read-only with Broker without `Origin` headers (`broker-client.js`).
- **No Desktop Push (`[VERIFIED]`):** No design in `broker.js` or `broker-mcp.js` attempts unsupported push to Desktop.
- **Secret Hygiene (`[VERIFIED]`):** `mcp_config.json` inspection printed keys/paths only (`envKeys: []`); no tokens or credentials were read or exposed. `broker.js` logs zero tokens (`P1-06` `[VERIFIED]`).
- **Fail-Closed `Origin` Guard (`[VERIFIED]`):** Current `broker.js:197` prevents browser cross-origin access; any future Extension bridge must preserve CSRF/origin safety and token isolation.

---

## 6. Integration Verification Plan (Ordered, Gated)

### Stage 1 — Read-Only Antigravity Desktop ↔ `broker-mcp.js` (Priority 1)
- **Owner Authorization Required:** Explicit Owner authorization to temporarily add a `broker-mcp` entry to `C:\Users\nguye\.gemini\config\mcp_config.json` for scoped local testing.
- **Preconditions:** Dedicated test Broker instance on `127.0.0.1:5761` (or test port) with isolated temp `stateDir`, fresh ephemeral `BROKER_API_TOKEN` (`worker`) and `BROKER_OWNER_TOKEN` (`owner`).
- **Protocol Operations:**
  1. Desktop starts `node implementation/broker/src/broker-mcp.js` via `stdio` and executes `initialize` + `notifications/initialized` + `tools/list`.
  2. Desktop calls read-only `broker_task_state` with `{}` (expected `{ count: 0, paused: false, tasks: [] }`) and `{ taskId: "tsk-nonexistent" }` (expected `isError: true`, `404`).
- **Negative Cases:** Invalid/missing `BROKER_API_TOKEN` -> `isError: true` (`Unauthorized.`); Broker stopped -> `ECONNREFUSED` surfaced cleanly as `isError: true`.
- **Evidence to Capture:** Redacted `mcp_config.json` schema, exact JSON-RPC `initialize` / `tools/list` (`7` tools) / `tools/call` outputs, and Broker request log confirmation (zero token strings).
- **Rollback / Safe-Stop:** Remove the temporary `broker-mcp` entry from `mcp_config.json`, stop the test Broker, delete temp `stateDir`, and verify `mcp_config.json` matches its pre-test state.

### Stage 2 — Mutating Antigravity Desktop ↔ `broker-mcp.js` (Priority 2; gated on Stage 1 `PASS` + separate Owner authorization)
- **Preconditions:** Stage 1 `PASS`; test task pre-created and approved via Owner REST (`POST /tasks` + `POST /tasks/:id/approve`) outside Desktop.
- **Protocol Operations:** `broker_next_task` (`POST /tasks/next` -> `RUNNING`, `gen=1`, `paused=false`) -> `broker_heartbeat` -> `broker_report_result` (or `broker_report_failure` on a second task) -> `broker_cancel_ack` (on a `CANCELLING` task).
- **Negative Cases:** `broker_cancel_confirm` without verifier -> `isError: true` (`409`); stale `executionGen` -> `isError: true` (`409`); `pet` token -> `isError: true` (`403`).
- **Evidence & Rollback:** Same as Stage 1 plus task/event JSON snapshots from temp `stateDir`.

### Stage 3 — Browser Extension ↔ Broker (Priority 3; blocked pending architecture decision + implementation)
- **Preconditions:** Owner decision on Extension transport (Native Messaging host vs. pinned `chrome-extension://<id>` `Origin` allow-list + CORS), Extension implementation + unit tests, and Owner authorization.
- **Protocol Operations:** `GET /health`, `GET /tasks`, `POST /tasks` (with `idempotencyKey`), `POST /tasks/:id/approve`.
- **Negative Cases:** Disallowed `Origin` -> `403`; disallowed `Host` -> `403`; missing/invalid Bearer token -> `401`; `pet` token on mutations -> `403`.
- **Evidence & Rollback:** Extension test logs, Broker HTTP status captures, and uninstall/disable test extension after verification.

---

## 7. Explicit Blockers & Required Owner Decisions

1. **Owner Authorization for `mcp_config.json` Test Entry (Blocks Stage 1):** Required before modifying `C:\Users\nguye\.gemini\config\mcp_config.json` to test Desktop ↔ `broker-mcp.js`.
2. **Browser Extension Transport & Origin Policy Decision (Blocks Stage 3):** No Extension code exists, and `broker.js:197` rejects all `Origin` headers (`403`). Owner/Architect must decide between a local Native Messaging host (no `Origin` header) vs. pinned `chrome-extension://<id>` CORS support in `broker.js`.
3. **External OpenAI MCP Events / Tunnel (`EXT-01`–`EXT-04`):** Remain `NOT VERIFIED` and outside local loopback verification unless explicitly authorized.

---

## 8. Acceptance Criteria (`AC-01`–`AC-07`)

| ID | Result | Evidence |
| --- | --- | --- |
| `AC-01` Repository Inventory | `PASS` | Full `git ls-files` inventory recorded; absent Extension and unconfigured Desktop `broker-mcp.js` explicitly identified. |
| `AC-02` Extension Boundary | `PASS` | Extension `NOT IMPLEMENTED`; `broker.js:197` `Origin` `403` block documented; `EXT-01`–`EXT-04` classified `NOT VERIFIED`. |
| `AC-03` Desktop MCP Boundary | `PASS` | `broker-mcp.js` (`7` tools, `stdio` JSON-RPC 2.0, `BROKER_API_TOKEN`) audited; `broker-mcp.js` Desktop integration classified `NOT VERIFIED`; `Direction B` push `UNSUPPORTED`. |
| `AC-04` Verification Plan | `PASS` | Ordered 3-stage plan with preconditions, expected requests/responses, negative cases, evidence, rollback, and Owner gates. |
| `AC-05` Architecture Integrity | `PASS` | Broker centrality preserved; no Desktop push or Broker bypass proposed; zero secrets exposed. |
| `AC-06` Safety and Scope | `PASS` | Read-only audit; zero source, test, config, or runtime changes; `mcp_config.json` untouched. |
| `AC-07` Report and Git Handoff | `PASS` | Report created, `git diff --check` passed, committed and pushed to `origin/main` with `HEAD == origin/main` and clean tree. |

---

## 9. Changed-File Inventory

- **Created:** `reports/agentloop/GOV-P2-1.0.md`
- **Modified:** None.

---

## 10. Git Commit & Push Verification

- Executed immediately after `git diff --check` (`exit 0`): single commit on `main`, pushed to `origin/main`, with `HEAD == origin/main` and clean `git status --short` reported in the handoff summary.
