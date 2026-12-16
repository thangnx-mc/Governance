# GOV-P2-4.0 — Owner Console Auto-start All & Operational Control Architecture Design

**Status:** `PROPOSED DESIGN — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Task Type:** Architecture & Lifecycle Audit / Design Only (Zero feature implementation)  
**Baseline Commit:** `22b53d7208f18cd5f99b272a96b48c37f0c8433f`  
**Owner-Approved Product Direction:**  
> Open Governance -> all required components start automatically -> Dashboard becomes ready -> Owner can independently Start / Stop / Restart each component.  
> On subsequent Governance launches, all components return to their default auto-start behavior.  
> If the Owner manually stops a component during the current Governance session, it must remain stopped during that session.  
> Closing the Owner Console UI must not implicitly stop Broker, MCP, or Extension components.  
> Authentication remains mandatory without manual Bootstrap code copy-paste during normal launch.

---

## 1. Existing Architecture & Source-File Trace

| Layer | Verified Source Files | Current Verified Behavior |
| --- | --- | --- |
| **Windows GUI Wrapper** | `implementation/owner-console/packaging/GovernanceLauncher.cs`, `dist/GovernanceLauncher.exe` | Resolves install root dynamically, checks Node `v20+`, spawns `launch-owner-console.js` (`CreateNoWindow = true`), runs strict JSON handshake (`GOVERNANCE_LAUNCHER_READY`), exits `0` while coordinator stays alive, enforces unified cancellation deadline + `VerifyAndCleanupOwnedBackend` on timeout/early exit. |
| **Launcher Coordinator** | `implementation/owner-console/bin/launch-owner-console.js`, `app-manifest.json` | Validates install/Node/Edge, coordinates single instance via `.launcher.coord.lock` + `.launcher.lock`, spawns `src/server.js` (`windowsHide: true`, zero secrets in CLI/env), reads `bootstrapCode` from Named Pipe, opens `msedge.exe --app=<url>`, spawns WinForms dialog showing `bootstrapCode` for manual entry. |
| **Owner Console Auth** | `implementation/owner-console/src/auth.js` | Creates `CurrentUser` + `S-1-5-18` `PipeSecurity` Named Pipe, issues single-use `60s` CSPRNG `bootstrapCode` (`3` attempts, `BOOTSTRAP_ALREADY_ACTIVE` if active), validates `POST /api/auth/bootstrap` (`Origin`, `application/json`, `timingSafeEqual` on SHA-256), issues `gov_session` (`HttpOnly; SameSite=Strict; Path=/`) + `X-Governance-CSRF`. |
| **Owner Console BFF & Supervisor** | `implementation/owner-console/src/server.js`, `broker-supervisor.js`, `windows-inspect.js`, `broker-client.js` | Enforces `gov_session` + `Origin` + `X-Governance-CSRF` on `/api/*`. `createBrokerSupervisor()` manages `STOPPED`/`STARTING`/`RUNNING_SUPERVISED`/`ATTACHED_EXTERNAL`/etc., loads 3 DPAPI roles (`owner`, `worker`, `pet`), verifies `Win32_Process` + SID + `CreationDate` + `/health`. **Does NOT auto-start Broker on server startup.** |
| **Governance Broker** | `implementation/broker/src/broker.js`, `store.js`, `webhook.js` | Loopback `127.0.0.1:5761`, role-based Bearer auth (`owner`/`worker`/`pet`), rejects `Origin` (`403`), `.broker.lock` (`ownerToken` nonce), `POST /shutdown` (`owner` only). |
| **Broker MCP Server** | `implementation/broker/src/broker-mcp.js` | Pure `stdio` JSON-RPC 2.0 server (`stdin` -> `stdout`, exits on `stdin` EOF). Talks to Broker HTTP using `BROKER_API_TOKEN`. **No HTTP port, no daemon mode, no remote start/stop API.** |
| **Extension & Native Host** | `implementation/browser-extension/src/background.js`, `popup.js`; `implementation/extension-host/src/host.js`, `dpapi.js`, `bin/governance-broker-host.cmd` | MV3 Extension (`oedbgdahjdbpahemcfnmjcleccdhlgpi`) connects on demand to `com.governance.broker_bridge` via `chrome.runtime.connectNative()`. Edge spawns `governance-broker-host.cmd` (`host.js`) per Native Messaging session; `host.js` reads `pet-token.dpapi.json` (`pet` read-only role). |

---

## 2. Current Implementation vs. Target Behavior Matrix

| Capability | Current (`22b53d7`) | Target (`GOV-P2-4.0`) | Gap / Constraint |
| --- | --- | --- | --- |
| **Authentication on Launch** | Manual copy-paste from WinForms dialog into `#bootstrap-form` | One-click / zero-manual-entry Launcher-mediated session establishment | Requires Named-Pipe-armed `POST /api/auth/launcher-exchange` with strict `Origin` + `Sec-Fetch-Site`; manual fallback retained. |
| **Broker Startup** | Starts `STOPPED`; Owner must click `Start Broker` | Auto-starts on Governance launch (or adopts verified `ATTACHED_EXTERNAL`) | Add session auto-start coordinator + `manualStopFlags.broker` session memory. |
| **Broker Stop / Restart** | Supported (`SUPERVISED`), guarded (`ATTACHED_EXTERNAL`) | Supported; manual Stop sets `manualStopFlags.broker = true` for session | Must not auto-restart during same session; resets on next Governance launch. |
| **MCP Lifecycle** | `UNKNOWN` in Dashboard; `broker-mcp.js` is client-spawned `stdio` | Truthful MCP Readiness + on-demand `stdio` self-test probe | **UNSUPPORTED:** Remote Start/Stop of Antigravity Desktop MCP client or `stdio`-only `broker-mcp.js` daemonization without client. |
| **Extension Bridge** | Read-only HKCU + manifest inspection | Readiness inspection + on-demand Host `stdio` PET probe + session monitoring toggle | **UNSUPPORTED:** Local UI cannot enable/disable Edge extension or kill Edge-owned host without stopping Broker/Edge. |
| **UI Close** | `GovernanceLauncher.exe` exits `0`; Broker stays alive | UI closure never stops Broker, MCP, or Extension | Preserve existing `shutdownLauncherOwnedResources` boundary; Broker remains independent. |

---

## 3. Separate Lifecycle Models (Broker, MCP, Extension)

### 3.1 Governance Broker (`broker`) — Full Lifecycle Control
- **Process Owner:** Owner Console `createBrokerSupervisor()` (`RUNNING_SUPERVISED`) or external process (`ATTACHED_EXTERNAL`).
- **Supported Actions:** `Start`, `Stop` (`RUNNING_SUPERVISED` default; `ATTACHED_EXTERNAL` guarded), `Restart`, `Adopt`, `Recover Stale Lock`.
- **Auto-start Rule:** On Governance launch, if `manualStopFlags.broker !== true`:
  - `STOPPED` -> Supervisor starts Broker (`owner`, `worker`, `pet` DPAPI creds).
  - `RUNNING_SUPERVISED` / `ATTACHED_EXTERNAL` -> Reused safely without duplicate spawn.
  - `STALE_LOCK_DETECTED` / `PORT_CONFLICT` / `CREDENTIAL_ERROR` -> Fail closed; surface `DEGRADED`/`ERROR` with recovery UI (never silently delete `.broker.lock`).

### 3.2 MCP Integration (`mcp`) — Readiness & Probe Model (Honest Boundary)
- **Process Ownership Analysis:**
  1. `broker-mcp.js`: Spawned as `stdio` child by its MCP client (exits on `stdin` EOF).
  2. Antigravity Desktop MCP client (`~/.gemini/config/mcp_config.json`): Owned by Antigravity Desktop (`UNSUPPORTED` for Governance remote Start/Stop; Direction B push `UNSUPPORTED`).
  3. Antigravity-launched MCP servers (e.g. `agentloop-readonly`): Owned by Antigravity Desktop (`OUT OF SCOPE`).
- **Supported Lifecycle Model:** Because `broker-mcp.js` has no daemon/HTTP interface, Governance exposes an **MCP Bridge Readiness & Self-Test** lifecycle:
  - States: `STOPPED` (Owner disabled MCP probe for session or Broker down), `PROBING`, `READY` (Broker `/health` OK + `worker` DPAPI credential valid + `broker-mcp.js` `initialize` + `tools/list` + `broker_task_state` `stdio` probe passed), `DEGRADED` (Broker up but `worker` cred missing or probe failed), `ERROR`.
  - Actions: `Run Probe / Verify` (`Start` / `Restart` probe) and `Disable Monitoring` (`Stop` session probe, sets `manualStopFlags.mcp = true`). Explicitly labels Antigravity Desktop client connection as `EXTERNAL_CLIENT_MANAGED (UNKNOWN)`.

### 3.3 Browser Extension Bridge (`extension`) — Readiness & Host Probe Model
- **Process Ownership Analysis:**
  - MV3 Extension runs inside Microsoft Edge (`oedbgdahjdbpahemcfnmjcleccdhlgpi`). Edge spawns `governance-broker-host.cmd` (`host.js`) on demand via `chrome.runtime.connectNative()`.
  - A local UI **cannot** enable/disable an Edge extension, modify Edge profile state, or force Edge to call `connectNative()`.
- **Supported Lifecycle Model:**
  - States: `STOPPED` (monitoring paused by Owner for session or Broker down), `PROBING`, `READY` (HKCU registry + manifest + launcher + Extension ID consistent + `pet` DPAPI/ACL valid + Broker `/health` OK + optional `host.js` `stdio` `{ op: "health" }` probe passed), `DEGRADED` (registration/manifest mismatch or `pet` cred error), `UNKNOWN` (Registry unreadable).
  - Actions: `Verify Bridge` (`Start` / `Restart` Host `stdio` probe) and `Pause Monitoring` (`Stop` session monitoring, sets `manualStopFlags.extension = true`).

---

## 4. Secure One-Click Launcher-Mediated Authentication Design

### 4.1 Why Manual Bootstrap Entry Exists Today
`launch-owner-console.js` retrieves `bootstrapCode` over the `CurrentUser`-ACL Named Pipe, opens `msedge.exe --app=http://127.0.0.1:5762/` with a clean URL, and displays `bootstrapCode` in a WinForms dialog so `POST /api/auth/bootstrap` receives `{ code }` from browser JS without placing any secret in the URL, CLI args, or static JS files.

### 4.2 Target One-Click Flow (`POST /api/auth/launcher-exchange`)
1. **Named Pipe Arming (Launcher -> BFF):**
   - `launch-owner-console.js` connects to the `CurrentUser` + `S-1-5-18` `PipeSecurity` Named Pipe and sends `{"action":"arm_launch_unlock"}`.
   - `auth.js` verifies no active `launchArm` exists (or replaces expired arm), creates an in-memory single-use arm record `{ armed: true, expiresAt: now + 15000, attemptsRemaining: 1 }` (15s TTL, zero secrets sent to browser), and returns `{ ok: true, armed: true, expiresAt }` to the Launcher over the pipe.
2. **Clean Browser Launch:**
   - Launcher opens `msedge.exe --app=http://127.0.0.1:<port>/` (clean URL, zero query params, zero CLI secrets).
3. **Browser Auto-Exchange:**
   - On page load, `app.js` calls `GET /api/session`:
     - If already authenticated (`200`), loads Dashboard immediately.
     - If `401` and `GET /api/auth/mode` (or `401` payload on `/api/session`) indicates `{ launcherArmed: true }`, `app.js` immediately sends `POST /api/auth/launcher-exchange` (`Content-Type: application/json`, body `{}`).
4. **Server Validation on `POST /api/auth/launcher-exchange`:**
   - Must satisfy ALL of:
     1. `POST` method, `application/json` `Content-Type`.
     2. Exact `Host` (`127.0.0.1:<port>` or `localhost:<port>`) and exact `Origin` (`http://127.0.0.1:<port>`).
     3. `Sec-Fetch-Site: same-origin` header present (blocks cross-site/non-browser simple requests; allows standard Edge App Mode same-origin `fetch()`).
     4. Active, unexpired (`< 15s`), unconsumed `launchArm` in memory; atomically set `launchArm = null` BEFORE issuing `gov_session` (`HttpOnly; SameSite=Strict; Path=/`) + `csrfToken` (zero replay!).
   - If `launchArm` is missing, expired, or already consumed: return `401`, and `app.js` displays the manual `#auth-panel` (allowing manual `POST /api/auth/bootstrap` via the Named Pipe dialog fallback).
5. **Security Boundary Note:**
   - Zero secrets in URLs, CLI args, env vars, `localStorage`, or logs.
   - Blocks external websites (`Origin` + `Sec-Fetch-Site` + no CORS) and unauthenticated `curl` probes (no `launchArm` + missing `Sec-Fetch-Site`).
   - Same-user malicious processes on the host remain outside the `CurrentUser` Named Pipe / same-user OS boundary (consistent with DPAPI `CurrentUser`).

---

## 5. Dependency Graph & Startup Ordering

```
1. GovernanceLauncher.exe (Install/Node/Edge checks)
   └── 2. launch-owner-console.js (Single-instance + Owner Console server.js)
         ├── 3. Named Pipe: arm_launch_unlock (15s single-use)
         ├── 4. Auto-start All Orchestrator (in server.js, respecting manualStopFlags):
         │     ├── 4a. Broker Supervisor -> Start / Adopt Governance Broker (127.0.0.1:5761)
         │     │     ├── 4b. MCP Readiness Probe (depends on Broker + worker DPAPI)
         │     │     └── 4c. Extension Bridge Probe (depends on Broker + pet DPAPI + HKCU/Manifest)
         └── 5. Edge App Mode (--app=http://127.0.0.1:<port>/) -> POST /api/auth/launcher-exchange -> Dashboard
```

- **Strict Ordering:** Broker must reach `RUNNING_SUPERVISED` or `ATTACHED_EXTERNAL` before MCP and Extension probes run. If Broker fails to start (`CREDENTIAL_ERROR`, `PORT_CONFLICT`, `STALE_LOCK_DETECTED`), MCP and Extension bridges truthfully report `DEGRADED` / `BLOCKED_BY_BROKER` rather than `RUNNING`.

---

## 6. Component State Machine & Ownership Model

- **Unified Component Status Schema (for `broker`, `mcp`, `extension`):**
  - `state`: `'STOPPED' | 'STARTING' | 'RUNNING' | 'DEGRADED' | 'STOPPING' | 'ERROR' | 'UNKNOWN'` (mapped cleanly from Broker's 10 internal states: `RUNNING_SUPERVISED`/`ATTACHED_EXTERNAL` -> `RUNNING` with `ownership` badge, `PORT_CONFLICT`/`STALE_LOCK_DETECTED`/`CREDENTIAL_ERROR` -> `DEGRADED` or `ERROR`).
  - `ownership`: `'SUPERVISED' | 'ATTACHED_EXTERNAL' | 'CLIENT_MANAGED' | 'BROWSER_MANAGED' | 'NONE'`
  - `manuallyStoppedInSession`: `boolean` (`manualStopFlags[component]`)
  - `healthVerified`: `boolean`
  - `lastOperation`: `{ action, status, timestamp, detail }`
  - `lastError`: `{ code, message, recovery, timestamp }`
  - `capabilities`: `{ canStart, canStop, canRestart }` (explicitly disables unsupported remote actions).

---

## 7. Required API Contracts (Authenticated + `Origin` + `X-Governance-CSRF`)

| Endpoint | Method | Auth / CSRF | Purpose |
| --- | --- | --- | --- |
| `/api/auth/launcher-exchange` | `POST` | `Origin` + `Sec-Fetch-Site: same-origin` + `launchArm` | One-click session establishment (consumes 15s Named-Pipe-armed window). |
| `/api/lifecycle/autostart` | `POST` | `gov_session` + `Origin` + `CSRF` | Runs/re-runs Auto-start All sequence (respecting `manualStopFlags` unless `{ force: true }`). |
| `/api/lifecycle/components` | `GET` | `gov_session` | Returns aggregate `{ broker, mcp, extension }` normalized component status cards + `manualStopFlags`. |
| `/api/broker/start\|stop\|restart` | `POST` | `gov_session` + `Origin` + `CSRF` + `{ confirm: true }` | Existing P2-3.3 endpoints updated to set/clear `manualStopFlags.broker`. |
| `/api/mcp/probe` & `/api/mcp/stop` | `POST` | `gov_session` + `Origin` + `CSRF` + `{ confirm: true }` | Runs on-demand `broker-mcp.js` `stdio` probe (`READY`/`DEGRADED`) or sets `manualStopFlags.mcp = true`. |
| `/api/extension/probe` & `/api/extension/stop` | `POST` | `gov_session` + `Origin` + `CSRF` + `{ confirm: true }` | Runs HKCU/Manifest + `host.js` `stdio` PET probe or sets `manualStopFlags.extension = true`. |

---

## 8. Failure, Timeout, Retry, Shutdown & Recovery Behavior

- **Auto-start Partial Failure:** If Broker fails (e.g., `STALE_LOCK_DETECTED`), Auto-start All halts dependent probes cleanly, marks Broker `ERROR`/`STALE_LOCK_DETECTED` with recovery CTA (`Recover Stale Lock`), and still opens the Dashboard so the Owner can see and fix the issue without CMD/PowerShell.
- **Session Manual-Stop Memory:** Stored in-memory inside `server.js` (`manualStopFlags`). Cleared on fresh `launch-owner-console.js` / `server.js` startup; never persisted across Governance restarts so next launch always restores Auto-start All.
- **UI Close:** Closing Edge App Mode does NOT stop Broker, MCP, or Extension. If Owner Console `server.js` stays running across UI close/reopen within the same session, `manualStopFlags` remains preserved; if `server.js` was restarted on next Governance launch, Auto-start All runs again while safely adopting any already-running verified Broker (`ATTACHED_EXTERNAL` / `RUNNING_SUPERVISED`).

---

## 9. Security Implications & Trust Boundaries

1. **No Secret Leakage:** `launchArm` never leaves `server.js` memory; Named Pipe remains restricted to `CurrentUser` + `S-1-5-18`.
2. **CSRF / Cross-Origin Protection:** `POST /api/auth/launcher-exchange` enforces `Origin`, `Sec-Fetch-Site: same-origin`, `application/json`, and 1-attempt atomic consumption. All control endpoints keep `gov_session` (`HttpOnly; SameSite=Strict`), `X-Governance-CSRF`, and `{ confirm: true }`.
3. **Broker-Central Boundary Preserved:** Owner Console never bypasses Broker RBAC, never modifies `.broker.lock` directly during Auto-start, and never writes to Edge profile/Registry.

---

## 10. Proposed Implementation Work Breakdown

1. **`GOV-P2-4.1` — Launcher-Mediated One-Click Auth:** Add `arm_launch_unlock` Named Pipe command in `auth.js`, `POST /api/auth/launcher-exchange` in `server.js`, and auto-unlock + manual fallback in `app.js` / `launch-owner-console.js`.
2. **`GOV-P2-4.2` — Auto-start All Coordinator & Session `manualStopFlags`:** Add ordered startup orchestrator in `server.js` (wrapping `broker-supervisor.js` without duplicating it) + `GET /api/lifecycle/components` + `manualStopFlags` tracking.
3. **`GOV-P2-4.3` — MCP & Extension Bridge Probes:** Add read-only `stdio` self-test probes for `broker-mcp.js` (`worker` DPAPI) and `host.js` (`pet` DPAPI) + session pause controls (`/api/mcp/*`, `/api/extension/*`).
4. **`GOV-P2-4.4` — Operational Dashboard UI & E2E Windows Verification:** Upgrade `app.js` Dashboard to render unified Broker / MCP / Extension component cards with actual states, Start/Stop/Restart/Verify buttons, ownership badges, and live Windows E2E tests.

---

## 11. Test Strategy

- **Unit & API Security:** `launcher-exchange` replay/expiry/bad-`Origin`/missing-`Sec-Fetch-Site`, `manualStopFlags` set/clear/reset across restart, probe timeout/failure redaction.
- **Integration (Isolated Temp Dirs & Ports):** Auto-start All from `STOPPED` -> Broker `RUNNING_SUPERVISED` -> MCP & Extension `READY`; manual Stop Broker -> stays `STOPPED` during session -> next launch auto-starts; UI close leaves Broker running.
- **Windows Runtime E2E:** Real `GovernanceLauncher.exe` + real DPAPI + real `NamedPipeServerStream` + real `msedge.exe --app` session unlock without manual code copy-paste.

---

## 12. Production Migration & Rollback Considerations

- **Non-Breaking Upgrade:** Existing `POST /api/auth/bootstrap` manual unlock remains intact as fallback. Existing `pet-token.dpapi.json`, Edge HKCU registration, and Broker `state/` require zero migration.
- **Rollback:** Disabling `arm_launch_unlock` / Auto-start All via config or reverting to `22b53d7` cleanly restores manual Start + manual Bootstrap without touching credentials or Broker state.

---

## 13. Explicitly Unsupported Capabilities & Unresolved Decisions

1. **UNSUPPORTED:** Remote Start/Stop/Restart of Antigravity Desktop's MCP client connection (`~/.gemini/config/mcp_config.json`) or external Antigravity-launched MCP servers.
2. **UNSUPPORTED:** Programmatic enable/disable of the Edge browser extension or forcing Edge to invoke `connectNative()` from Owner Console.
3. **UNRESOLVED DECISION (Requires Owner/Architect Approval):** Confirm whether `GOV-P2-4.1` should auto-submit `POST /api/auth/launcher-exchange` immediately on page load during the 15s `launchArm` window, or require a single **"Open Dashboard"** button click on the local page.
4. **UNRESOLVED DECISION:** Confirm whether `launch-owner-console.js` should keep `server.js` alive in the background after Edge App Mode closes (preserving `manualStopFlags` until explicit Quit), or exit `server.js` when no UI window remains (which would reset `manualStopFlags` on next launch).
