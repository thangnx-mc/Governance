# GOV-P2-4.4 — Owner Console Dashboard Component Cards & Explicit Quit Governance

- **Baseline:** `b4049c3b1eb1daf8592e21044384cc5ddc1fe5ca`
- **Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 1. Architecture & API Reuse

GOV-P2-4.4 completes the Owner Console operational Dashboard while strictly preserving the Broker-central architecture and existing security boundaries:

- **Single Broker Supervisor:** Reuses `createBrokerSupervisor()` via `/api/broker/status`, `/api/broker/start`, `/api/broker/stop`, `/api/broker/restart`, `/api/broker/adopt`, and `/api/broker/recover-stale-lock`. No duplicate process discovery, `.broker.lock` manipulation, or shutdown logic was added in the UI.
- **Single Operational Coordinator:** Reuses `createAutostartCoordinator()` and `createBridgeProbes()` via `GET /api/lifecycle/components`, `POST /api/lifecycle/autostart`, `POST /api/mcp/probe`, `POST /api/mcp/stop`, `POST /api/extension/probe`, and `POST /api/extension/stop`.
- **Security Boundaries Preserved:** All mutations require a valid `gov_session` cookie, exact allowed `Host` and `Origin`, `application/json` `Content-Type`, and in-memory `X-Governance-CSRF`. Zero `localStorage`/`sessionStorage`, zero `innerHTML`, and zero credential exposure in browser JavaScript.

## 2. Dashboard Component Behavior

`public/app.js` renders a unified `#component-cards-grid` fed by `GET /api/lifecycle/components`, `/api/broker/status`, `/api/edge/native-messaging/status`, `/api/overview`, and `/api/credentials/status`:

1. **Governance Broker (`#broker-lifecycle-card`):**
   - Displays actual lifecycle state (`STOPPED`, `STARTING`, `RUNNING_SUPERVISED`, `ATTACHED_EXTERNAL`, `STALE_LOCK_DETECTED`, `PORT_CONFLICT`, `CREDENTIAL_ERROR`, `ERROR`), ownership (`SUPERVISED` / `EXTERNAL` / `NONE`), PID/port, authenticated health, session auto-start flag (`ACTIVE` / `PAUSED_IN_SESSION`), queue/tasks, last operation, verified process identity, and recovery guidance.
   - Supported actions: `Start Broker`, `Stop Broker` (confirmed), `Restart Broker` (confirmed), `Adopt / Inspect External`, `Recover Stale Lock` (confirmed), `Explicit External Stop...`, and `Force Stop After Timeout...`.
2. **MCP Bridge (`#mcp-bridge-card`):**
   - Displays probe state (`STOPPED`, `PROBING`, `READY`, `DEGRADED`, `ERROR`), monitoring status (`ACTIVE` / `PAUSED_IN_SESSION`), ownership (`EXTERNAL_CLIENT_MANAGED` / `GOVERNANCE_SHORT_LIVED_STDIO`), last probe time/operation/result/error, and explicit **Antigravity Desktop Connection: `UNKNOWN`**.
   - Supported actions: `Probe MCP` (`POST /api/mcp/probe`), `Pause Monitoring` (confirmed, `POST /api/mcp/stop` with `{ confirm: true }`), and `Resume Monitoring` (`POST /api/mcp/probe`).
   - **Unsupported (Explicitly Omitted):** No fake Start/Stop buttons for Antigravity Desktop MCP client; boundary note states that a `READY` probe verifies `broker-mcp.js` + `worker` DPAPI + Broker connectivity only.
3. **Extension Bridge (`#extension-bridge-card`):**
   - Displays probe state (`STOPPED`, `PROBING`, `READY`, `DEGRADED`, `ERROR`, `UNKNOWN`), Edge Native Messaging HKCU registration status, monitoring status, ownership (`BROWSER_MANAGED` / `GOVERNANCE_SHORT_LIVED_STDIO`), last probe time/operation/result/error, and explicit **Edge Extension Connection: `UNKNOWN`**.
   - Supported actions: `Probe Extension Host` (`POST /api/extension/probe`), `Pause Monitoring` (confirmed, `POST /api/extension/stop` with `{ confirm: true }`), and `Resume Monitoring` (`POST /api/extension/probe`).
   - **Unsupported (Explicitly Omitted):** No fake enable/disable Extension buttons or forced `connectNative`.

### UI Concurrency & Stale-Response Protections

- `inFlightOps` (`broker`, `mcp`, `extension`, `autostart`, `quit`) disables conflicting controls and ignores duplicate clicks while operations are active.
- `refreshSeq` and active-view checks discard out-of-order/stale refresh responses so slower requests never overwrite newer UI state.
- `scheduleTransientPoll()` triggers bounded `1500ms` follow-up refreshes only while authenticated on Dashboard and at least one component is in a transient state (`STARTING`, `STOPPING`, `RESTARTING`, `PROBING`, or `autostartInFlight`).

## 3. Quit Governance Process Ownership & Shutdown Sequence

- **UI Flow (`#quit-governance-btn`):** Prompts confirmation explaining that Owner Console backend and coordinator will exit and the window will close while Governance Broker continues running. Calls `POST /api/lifecycle/quit` (`{ confirm: true }` with `X-Governance-CSRF`), clears in-memory CSRF token, cancels timers, renders `#quit-screen`, and invokes `window.close()`.
- **Backend Flow (`src/server.js`):** Validates `gov_session`, `Host`, `Origin`, `X-Governance-CSRF`, JSON `Content-Type`, and `body.confirm === true`. Revokes session, returns `200 { ok: true, quitting: true, brokerStopped: false }` with `Clear` cookie, waits boundedly for `coordinator.waitForIdle()`, closes the Named Pipe and HTTP server, and calls `process.exit(0)` when started as CLI (`exitOnQuit: true`). **Never calls `supervisor.stopBrokerProcess()`.**
- **Coordinator Flow (`bin/launch-owner-console.js`):** When `serverProc` exits, `cleanupLockIfOwned()` verifies `.launcher.lock` matches both `serverPid` and `launcherPid`, removes `.launcher.lock`, and exits `0`. Closing only the Edge App Mode window leaves `server.js`, the coordinator, and Broker running.

## 4. Changed & Created Files

- [implementation/owner-console/src/server.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/server.js)
- [implementation/owner-console/bin/launch-owner-console.js](file:///C:/PROJECT/Governance/implementation/owner-console/bin/launch-owner-console.js)
- [implementation/owner-console/public/index.html](file:///C:/PROJECT/Governance/implementation/owner-console/public/index.html)
- [implementation/owner-console/public/styles.css](file:///C:/PROJECT/Governance/implementation/owner-console/public/styles.css)
- [implementation/owner-console/public/app.js](file:///C:/PROJECT/Governance/implementation/owner-console/public/app.js)
- [implementation/owner-console/test/dashboard.test.js](file:///C:/PROJECT/Governance/implementation/owner-console/test/dashboard.test.js)
- [docs/ROADMAP.md](file:///C:/PROJECT/Governance/docs/ROADMAP.md)
- [docs/PROJECT_CONTEXT.md](file:///C:/PROJECT/Governance/docs/PROJECT_CONTEXT.md)
- [reports/agentloop/GOV-P2-4.4.md](file:///C:/PROJECT/Governance/reports/agentloop/GOV-P2-4.4.md)

## 5. Verification Results (Sequential Windows Runs)

- `implementation/owner-console/test/dashboard.test.js`: 3/3 pass (exit 0) — UI DOM/controller cards, state mapping, honest `UNKNOWN` external client status, action controls, duplicate/stale guards, `POST /api/lifecycle/quit` security (401/403/415/400/200), and real Windows `launch-owner-console.js` + `server.js` + isolated `broker.js` Quit Governance integration.
- `implementation/owner-console/test/probes.test.js`: 9/9 pass (exit 0)
- `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
- `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
- `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
- `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
- `implementation/extension-host/test/host.test.js`: 19/19 pass (exit 0)
- `implementation/browser-extension/test/extension.test.js`: 10/10 pass (exit 0)
- `implementation/broker/test/ef51.test.js`: 7/7 pass (exit 0)
- `implementation/broker/test/phase1.test.js`: 1/1 pass (exit 0)
- **Production Safety:** Port `5762` has no listening socket; production `pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`) and `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` remain untouched.

## 6. Known Limitations & Manual Verification Requirements

- `dashboard.test.js` exercises real `public/app.js` in a deterministic Node `vm` DOM/fetch harness rather than a live Edge GUI window; live Edge App Mode visual rendering and `window.close()` behavior on Windows Desktop remain recommended for Owner/manual visual acceptance.
- Antigravity Desktop MCP attachment and Edge Extension runtime `connectNative` attachment remain `UNKNOWN` by design because neither external host exposes a Governance-controlled attachment API.
