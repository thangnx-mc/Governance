# GOV-P2-4.5 — Owner Console UX Restructure & Operational Usability

- **Baseline:** `d400dddc740c5ce36741cc2a0fe2fa6052051136`
- **Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 1. Before / After Navigation Structure

| Before (`GOV-P2-4.4`) | After (`GOV-P2-4.5`) | Purpose |
|---|---|---|
| **Dashboard** (Broker + MCP + Extension + Credentials + Edge NM + 4-layer TCP/JSON + Integrations + Communication Evidence stacked vertically) | **Dashboard** (`#view-dashboard`) | Concise system overview: Overall status, 4 component summary cards with page links, current warnings/actionable errors, recent operations & events |
| **Connections** | **Connections** (`#view-connections`) | Dedicated status, ownership, probe status, last probe, failure reasons & controls for Broker, MCP Bridge, Antigravity Desktop (`UNKNOWN`), Edge Extension (`UNKNOWN`), Native Messaging Host, plus Webhook Consumers |
| *(Inside Dashboard)* | **Operations** (`#view-operations`) | Auto-start All, Broker Supervisor (`Start`/`Stop`/`Restart`/`Adopt`/`Recover Stale Lock`), verified process identity, and Recent Operational Actions |
| *(Inside Dashboard)* | **Credentials & Security** (`#view-credentials`) | Exclusive home of Owner/Worker/PET DPAPI credential status, `keyId`, `createdAt`, `aclOk`, actionable CLI guidance, and security boundary posture |
| **Task Monitor** | **Task Monitor** (`#view-tasks`) | Task state filter (`ALL`/`NON_TERMINAL`/`COMPLETED`/`FAILED`/`CANCELLED`), task list, and selectable Task Detail panel |
| **Event Timeline** | **Event Timeline** (`#view-events`) | Text search + outcome filter, `CURSOR_EXPIRED` recovery banners, and expandable `<details>` inspection per event |
| **Diagnostics** (on-demand checks only) | **Diagnostics** (`#view-diagnostics`) | 4 collapsible `<details>` groups: Broker transport/protocol layers, Edge Native Messaging registration & manifest verification, detailed Bridge probe output, and on-demand Diagnostics Runner + Missing Broker Interfaces |

## 2. UI Changes by Page & Everyday UX

- **Authentication & Everyday UX (`public/index.html`, `public/app.js`):**
  - Removed `#logout-btn` from normal application navigation while keeping `POST /api/auth/logout` intact in `src/server.js`.
  - Preserved launcher-mediated one-click unlock (`POST /api/auth/launcher-exchange`) and added transparent single-retry session recovery on `401` when a valid Launcher arm is present, falling back to `#auth-panel` without bypassing authentication.
  - Preserved explicit `Quit Governance` (`#quit-governance-btn` -> `POST /api/lifecycle/quit`) and closing-window independence (closing UI does not stop Broker).
- **Accessibility & Desktop Usability (`public/styles.css`, `public/index.html`, `public/app.js`):**
  - Added `aria-current="page"` tracking on `.nav-btn`, `:focus-visible` keyboard focus rings, compact `.summary-grid` / `.two-col-grid` layouts, `.filter-bar` controls, and `<details class="diag-group">` collapsible technical sections.

## 3. Source Files Changed / Created

- [implementation/owner-console/public/index.html](file:///C:/PROJECT/Governance/implementation/owner-console/public/index.html)
- [implementation/owner-console/public/styles.css](file:///C:/PROJECT/Governance/implementation/owner-console/public/styles.css)
- [implementation/owner-console/public/app.js](file:///C:/PROJECT/Governance/implementation/owner-console/public/app.js)
- [implementation/owner-console/test/dashboard.test.js](file:///C:/PROJECT/Governance/implementation/owner-console/test/dashboard.test.js)
- [docs/ROADMAP.md](file:///C:/PROJECT/Governance/docs/ROADMAP.md)
- [docs/PROJECT_CONTEXT.md](file:///C:/PROJECT/Governance/docs/PROJECT_CONTEXT.md)
- [reports/agentloop/GOV-P2-4.5.md](file:///C:/PROJECT/Governance/reports/agentloop/GOV-P2-4.5.md)

## 4. API Compatibility & Security Regression Results

- Zero breaking changes to backend routes (`src/server.js`, `src/autostart-coordinator.js`, `src/broker-supervisor.js`, `src/bridge-probes.js`, `src/auth.js` unchanged).
- `gov_session` cookie (`HttpOnly; SameSite=Strict`), `Host` / `Origin` checks, `X-Governance-CSRF` enforcement, `POST /api/auth/logout`, `POST /api/auth/launcher-exchange`, and `POST /api/lifecycle/quit` security checks all remain passing.
- `app.js` verified free of `localStorage`, `sessionStorage`, `innerHTML`, and token patterns (`owner-console.test.js`, `lifecycle.test.js`, `dashboard.test.js`).

## 5. Automated Test Results (Sequential Windows Runs)

- `implementation/owner-console/test/dashboard.test.js`: 3/3 pass (exit 0) — 7-page navigation, concise Dashboard, exclusive Credentials isolation, Diagnostics collapsible groups & runner, Connections/Operations controls & duplicate/stale guards, 401 session recovery, no `#logout-btn`, `POST /api/lifecycle/quit` security (401/403/415/400/200), and real coordinator + `server.js` + isolated `broker.js` Quit Governance integration.
- `implementation/owner-console/test/probes.test.js`: 9/9 pass (exit 0)
- `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
- `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
- `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
- `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
- `implementation/extension-host/test/host.test.js`: 19/19 pass (exit 0)
- `implementation/browser-extension/test/extension.test.js`: 10/10 pass (exit 0)
- `implementation/broker/test/ef51.test.js`: 7/7 pass (exit 0)
- `implementation/broker/test/phase1.test.js`: 1/1 pass (exit 0, re-run after closing old installed `127.0.0.1:5762` Owner Console instance)

## 6. Build & Installation Evidence

- Built launcher: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\implementation\owner-console\packaging\build-launcher.ps1` -> exit 0 (`C:\PROJECT\Governance\implementation\owner-console\packaging\dist\GovernanceLauncher.exe`, SHA256 `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`).
- Safely closed the prior running installed Owner Console (`127.0.0.1:5762`) via authenticated `arm_launch_unlock` -> `POST /api/auth/launcher-exchange` -> `POST /api/lifecycle/quit` (`200 OK`, `brokerStopped: false`).
- Installed via official installer: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\implementation\owner-console\packaging\install-governance.ps1` -> exit 0 (`Installed Governance to C:\Users\nguye\AppData\Local\Governance\App`).
- Verified installed file SHA256 parity with repository (`GovernanceLauncher.exe`, `public/index.html`, `public/app.js`), verified Desktop (`C:\Users\nguye\OneDrive\Desktop\Governance.lnk`) and Start Menu (`C:\Users\nguye\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Governance\Governance.lnk`) shortcuts, and confirmed `pet-token.dpapi.json` (`556` bytes) and `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` remain untouched.

## 7. Known Limitations

- UI tests execute real `public/app.js` and `public/index.html` inside a deterministic Node `vm` DOM/fetch harness; visual layout rendering inside live Microsoft Edge App Mode on the Owner's Desktop requires manual visual inspection after launching the `Governance.lnk` shortcut.

## 8. Corrective Fix (`GOV-P2-4.5-C1` — Paused Monitoring Overall Status)

- **Finding:** `computeOverallStatus()` in `implementation/owner-console/public/app.js` previously treated `monitoringPaused === true` as equivalent to `READY` for MCP Bridge and Extension Bridge, causing Overall Governance Status to display `READY` even when bridge readiness monitoring was paused and current readiness was unverified.
- **Correction ([app.js](file:///C:/PROJECT/Governance/implementation/owner-console/public/app.js)):**
  - `computeOverallStatus()` now reports `READY` only when Broker is running (`RUNNING_SUPERVISED` or `ATTACHED_EXTERNAL`), neither MCP nor Extension monitoring is paused (`!mcpPaused && !extPaused`), and both `mcp.state === 'READY'` and `extension.state === 'READY'`.
  - When Broker is running and one or both bridges have monitoring paused (`monitoringPaused` or `manualStopFlags`), it returns `PAUSED_IN_SESSION` (or `DEGRADED` if the non-paused bridge is not `READY`) with an explicit explanation that readiness monitoring is paused and external Antigravity Desktop / Edge Extension attachment remain `UNKNOWN`.
- **Regression Coverage ([dashboard.test.js](file:///C:/PROJECT/Governance/implementation/owner-console/test/dashboard.test.js)):**
  - Added `GOV-P2-4.5-C1` verifying: (1) both probes `READY` -> overall `READY`; (2) MCP monitoring paused -> overall `PAUSED_IN_SESSION` (not `READY`); (3) Extension monitoring paused -> overall `PAUSED_IN_SESSION` (not `READY`); (4) both monitoring paused -> overall `PAUSED_IN_SESSION` (not `READY`); and (5) external Antigravity Desktop and Edge Extension attachment remain `UNKNOWN` on Dashboard and Connections.
- **Sequential Windows Verification Results:**
  - `implementation/owner-console/test/dashboard.test.js`: 4/4 pass (exit 0)
  - `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
  - `implementation/owner-console/test/probes.test.js`: 9/9 pass (exit 0)
  - `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
  - `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)

## 9. Final Deployment Synchronization (`GOV-P2-4.5-C1`)

- **Pre-install check & graceful shutdown:** Checked port `5762` and `%LOCALAPPDATA%\Governance\owner-console\.launcher.lock` prior to installation; no Owner Console listener or `.launcher.lock` was active (`PRE_PORT_5762_LISTENERS=` empty, `PRE_LOCK_EXISTS=false`), so no live instance required `POST /api/lifecycle/quit`.
- **Build & Install:** `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` was already newer than `GovernanceLauncher.cs` (`LAUNCHER_REBUILD_NEEDED=False`). Ran `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\implementation\owner-console\packaging\install-governance.ps1` (exit 0), installing to `C:\Users\nguye\AppData\Local\Governance\App`.
- **SHA256 Parity (Repo vs. `%LOCALAPPDATA%\Governance\App`):**
  - `public/app.js`: `9285B7B3D5FAA623F645682ADACE36B1C44B5A2579E9FFA665C2A25D04F96521` (match: `True`)
  - `public/index.html`: `4F5F03749C05A49D2BD90C0CFDB0BAD7B4710324743B6123EC82C870E645D777` (match: `True`)
  - `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04` (match: `True`)
- **Shortcuts Verified:**
  - Desktop: `C:\Users\nguye\OneDrive\Desktop\Governance.lnk` -> `C:\Users\nguye\AppData\Local\Governance\App\GovernanceLauncher.exe` (WorkDir `C:\Users\nguye\AppData\Local\Governance\App`, Icon `C:\Users\nguye\AppData\Local\Governance\App\governance.ico,0`)
  - Start Menu: `C:\Users\nguye\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Governance\Governance.lnk` -> `C:\Users\nguye\AppData\Local\Governance\App\GovernanceLauncher.exe` (WorkDir `C:\Users\nguye\AppData\Local\Governance\App`, Icon `C:\Users\nguye\AppData\Local\Governance\App\governance.ico,0`)
- **Production Safety Preserved:**
  - PET DPAPI credential untouched (`C:\Users\nguye\AppData\Local\Governance\credentials\pet-token.dpapi.json`, `556` bytes, SHA256 `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`).
  - Edge Native Messaging registration untouched (`HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` -> `C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json`).
  - No credentials provisioned or rotated; no source code or architecture changes.
- **Installed Launch & Process Survival Check:**
  - Launching `C:\Users\nguye\AppData\Local\Governance\App\GovernanceLauncher.exe` succeeded within the launch command's process context: wrapper PID `19888` exited with code `0`, `.launcher.lock` recorded `launcherPid: 29544`, `serverPid: 19376`, `browserPid: 5888`, `url: http://127.0.0.1:5762`, and port `5762` was listening on PID `19376`.
  - In a separate subsequent command outside the launch command's process context, PIDs `29544`, `19376`, and `5888` were all terminated (`ALIVE=false`), port `5762` had no listener, and `http://127.0.0.1:5762/` returned `Unable to connect to the remote server` (leaving `.launcher.lock` on disk). This execution environment terminates background child processes when the spawning `run_command` session exits, so persistent background survival outside the command context requires launching directly from the Windows Desktop or Start Menu shortcut.

## 10. Corrective Fix (`GOV-P2-4.5-C2` — Extension Bridge Probe Status Contract)

- **Root Cause:** `inspectEdgeNativeMessaging()` in [windows-inspect.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/windows-inspect.js) returns `'VERIFIED_OK'` for valid Edge Native Messaging registration (alongside `'UNKNOWN'`, `'NOT_REGISTERED'`, `'MANIFEST_MISSING'`, `'MANIFEST_INVALID'`, `'HOST_NAME_MISMATCH'`, `'LAUNCHER_MISSING'`, `'EXTENSION_ID_MISMATCH'`), and [server.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/server.js) injects it directly into `createBridgeProbes()` with no normalization adapter. However, `probeExtensionBridge()` in [bridge-probes.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/bridge-probes.js) checked `nm.status !== 'REGISTERED_VALID'`, causing every valid `'VERIFIED_OK'` inspection result to fail closed as `DEGRADED` (`lastError.code: 'VERIFIED_OK'`) before executing `runDefaultHostStdioProbe()`. `renderDiagnostics()` in [app.js](file:///C:/PROJECT/Governance/implementation/owner-console/public/app.js) also checked `edgeStatus.status !== 'REGISTERED_VALID'`. Live Host execution against the running Broker (`127.0.0.1:5761`) with adapted status succeeded (`{ ok: true, state: 'READY', details: { op: 'health', brokerOk: true, paused: false } }`), confirming a status-enum contract mismatch rather than a Host execution/protocol defect.
- **Changed Files:**
  - [windows-inspect.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/windows-inspect.js): Defined and exported `EDGE_NM_VALID_STATUS = 'VERIFIED_OK'` and used it in `inspectEdgeNativeMessaging()`.
  - [bridge-probes.js](file:///C:/PROJECT/Governance/implementation/owner-console/src/bridge-probes.js): Updated `probeExtensionBridge()` to check `nm.status !== winInspect.EDGE_NM_VALID_STATUS`, preserving all fail-closed gates (invalid registration, `UNKNOWN`, Broker unavailable, missing PET credential, Host handshake failure, and cleanup failure).
  - [app.js](file:///C:/PROJECT/Governance/implementation/owner-console/public/app.js): Updated `renderDiagnostics()` to check `edgeStatus.status !== 'VERIFIED_OK'`.
  - [probes.test.js](file:///C:/PROJECT/Governance/implementation/owner-console/test/probes.test.js): Updated mocked inspector stubs to `'VERIFIED_OK'` and added `GOV-P2-4.5-C2` end-to-end tests wiring real `inspectEdgeNativeMessaging()` into `createBridgeProbes()` and `createAutostartCoordinator()` (verifying `READY` + `extensionConnected === null` only after Host probe succeeds, fail-closed rejection of all 7 invalid/unknown registration states without invoking Host probe, fail-closed Broker/PET/Host failures, and rejection of stale `'REGISTERED_VALID'`).
  - [dashboard.test.js](file:///C:/PROJECT/Governance/implementation/owner-console/test/dashboard.test.js): Updated mocked Edge NM status to `'VERIFIED_OK'` and added `GOV-P2-4.5-C2` Diagnostics `<details>` expansion test (`VERIFIED_OK` collapsed, `NOT_REGISTERED` expanded).
- **Sequential Windows Verification Results:**
  - `implementation/owner-console/test/probes.test.js`: 10/10 pass (exit 0)
  - `implementation/owner-console/test/dashboard.test.js`: 5/5 pass (exit 0)
  - `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
  - `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
  - `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
- **Production Safety:** `pet-token.dpapi.json` (`556` bytes, SHA256 `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`), `owner-token.dpapi.json`, `worker-token.dpapi.json`, and Edge Native Messaging HKCU registration remain unchanged.
- **Operational Verification Instructions (Post-Approval Deployment):**
  1. Gracefully quit the currently running installed Owner Console via `Quit Governance` in the UI (or authenticated `POST /api/lifecycle/quit`).
  2. Re-run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\implementation\owner-console\packaging\install-governance.ps1` to synchronize `%LOCALAPPDATA%\Governance\App` with the updated `windows-inspect.js`, `bridge-probes.js`, and `app.js`.
  3. Launch `Governance` from the Desktop/Start Menu shortcut and verify on Dashboard and Connections that Broker is `RUNNING_SUPERVISED`, MCP Bridge is `READY`, Extension Bridge is `READY`, and Antigravity Desktop / Edge Extension remain `UNKNOWN`.
