# GOV-P2-4.7 — Governance Desktop Companion: Technical Research & Architecture

**Phase:** 1 — Research & Design Only  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Repository:** `thangnx-mc/Governance`  
**Baseline:** `c6d14e63d1195c1c1f4ef28c3a58f80f274ebff0` (`GOV-P2-4.6`)  
**Implementation Status:** NOT STARTED (strictly Phase 1 research & design; zero application source files modified)

---

## 1. Executive Architecture Recommendation

Governance should implement the **Governance Desktop Companion** as a standalone, lightweight Windows native **WPF (C#) application** (`GovernanceCompanion.exe`, targeting `.NET 8/9 WindowsDesktop` — verified installed on the target host as `Microsoft.WindowsDesktop.App 8.0.26 / 9.0.20 / 10.0.12`, with `.NET Framework 4.x WPF` noted as a zero-SDK fallback), coordinated by the existing Launcher (`GovernanceLauncher.exe` + `launch-owner-console.js`) and communicating exclusively with the loopback Owner Console BFF (`127.0.0.1:5762`) authenticated over the existing CurrentUser+SYSTEM Named Pipe.

Before building the companion executable (Phase 3), **Phase 2** should resolve three critical Owner Console usability and boundary items:
1. **Eliminate the ~30–60s page navigation stall** caused by `app.js` clearing/blocking on every tab switch while `server.js`, `broker-supervisor.js`, `windows-inspect.js`, and `dpapi.js` spawn up to **15–21 sequential/parallel `powershell.exe` child processes per click**. Switching to instant cached tab rendering, background delta refresh, and backend TTL + single-flight inspection coalescing reduces tab switches to `< 16 ms` UI render and `< 300 ms` API refresh.
2. **Fix Diagnostics telemetry layout:** Collapse `Bridge Readiness Probe Telemetry` by default inside an expandable `<details>` container, render JSON inside an independently scrollable `max-height: 350px` viewport, and provide a `Copy Telemetry` button.
3. **Remove the user-facing PET Enable/Disable policy toggle** introduced in `GOV-P2-4.6` from the Owner Console UI while keeping the Broker `petEnabled` policy enabled (`true`) and leaving `pet-token.dpapi.json` and Edge Native Messaging registration completely untouched. Companion visibility (`Show PET` / `Hide PET`) must never alter Broker authorization.

---

## 2. Existing Architecture & Source-File Audit

### 2.1 Inspected Source Areas
- **`implementation/owner-console/packaging/GovernanceLauncher.cs`:** `.NET Framework 4.x` WinExe compiled via `build-launcher.ps1`. Launches `node.exe bin/launch-owner-console.js` with hidden console, enforces a bounded 30s startup handshake (`GOVERNANCE_LAUNCHER_READY`), bounded 10s cancellation (`GOVERNANCE_LAUNCHER_CANCEL`), and strict two-phase backend identity verification before fallback termination.
- **`implementation/owner-console/bin/launch-owner-console.js`:** Enforces cross-process single-instance coordination via `.launcher.coord.lock` and `.launcher.lock` (recording `launcherPid`, `serverPid`, `serverPort`, `pipePath`, `browserPid`, `startedAt`). Launches Microsoft Edge App Mode (`msedge.exe --app=http://127.0.0.1:5762 --window-size=1280,840`).
  - **Window-focus limitation observed:** `defaultFocusWindow(browserPid)` (`lines 305–336`) looks up `Get-Process -Id $browserPid` and checks `MainWindowHandle`. When Edge already has a running browser process, `msedge.exe --app=...` commonly delegates to the existing Edge process and exits immediately, leaving `browserPid` stale/windowless. Phase 2 should supplement `browserPid` lookup with Win32 `EnumWindows` matching the `"Governance — Owner Control"` window title / loopback app window class.
- **`implementation/owner-console/src/server.js` & `auth.js`:** Loopback-only (`127.0.0.1:5762`) HTTP BFF with `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` `gov_session` cookie, in-memory CSRF token (`X-Governance-CSRF`), strict CSP (`default-src 'self'`), and CurrentUser+SYSTEM ACL Named Pipe (`arm_launch_unlock`, `issue_bootstrap`). Supports `exitOnQuit: true` (`POST /api/lifecycle/quit` `{ confirm: true }`) which shuts down Owner Console + coordinator while leaving Broker running.
- **`implementation/owner-console/src/broker-supervisor.js` & `windows-inspect.js` & `implementation/extension-host/src/dpapi.js`:**
  - **Root cause of the ~1-minute Owner Console navigation delay:**
    1. `app.js::switchView()` calls `refreshCurrentView()`, which executes `Promise.all([/api/overview, /api/lifecycle/components, /api/edge/native-messaging/status])`, then `/api/credentials/status`, and then view-specific calls (`/api/broker/status`, `/api/connections`, `/api/pet/status`, `/api/tasks`, `/api/events`).
    2. On **every** `/api/overview`, `/api/lifecycle/components`, `/api/broker/status`, `/api/pet/status`, and `/api/credentials/status` call, `supervisor.getStatus()` calls `reconcileState()` → `verifyBrokerIdentity()` → `inspectWindowsProcess()` (**1 `powershell.exe` CIM spawn**) + `getCurrentUserSid()` (cached after 1st call) + `getOwnerTokenForHealth()` → `dpapiUnprotect()` (**1 `powershell.exe` DPAPI spawn** if cache invalidated) + `getCredentialsStatus()` → `verifyRestrictiveAcl()` × 3 roles (**3 `powershell.exe` spawns**) — and `fetchOverview()` calls `getCredentialsStatus()` again (**+3 `powershell.exe` spawns**), while `app.js` also calls `/api/credentials/status` (**+3 `powershell.exe` spawns**) and `/api/pet/status` calls `getComponentsStatus()` + `getCredentialsStatus()` (**+4–5 `powershell.exe` spawns**).
    3. Result: **15–21 `powershell.exe` process spawns per page switch**, each paying .NET/PowerShell cold-start (~1.5–3s), totaling **30–60+ seconds** per navigation!
- **`implementation/broker/src/broker.js` & `store.js`:** Loopback-only (`127.0.0.1:5761`) central authorization plane. Rejects `Origin` headers (`403`). Enforces `owner`, `worker`, `pet` Bearer tokens. Manages 8 task states (`AWAITING_APPROVAL`, `QUEUED`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, `COMPLETED`, `CANCELLED`, `FAILED`), Event Foundation v2 (`tasks.json`), and persisted `policy.json` (`petEnabled: true` by default).
- **`implementation/extension-host/src/host.js` & `implementation/browser-extension/src/background.js`:** `host.js` is strictly read-only (`health`, `tasks.list`, `tasks.get`, `events.list`) using `pet-token.dpapi.json`. Edge Extension is browser-managed (`extensionConnected: null` / `UNKNOWN`).
- **`implementation/owner-console/packaging/install-governance.ps1` & `build-launcher.ps1`:** Compiles `GovernanceLauncher.exe` and installs app files + Desktop/Start Menu `Governance.lnk` shortcuts to `%LOCALAPPDATA%\Governance\App` without touching `%LOCALAPPDATA%\Governance\credentials\` or Edge HKCU registry.

---

## 3. Technology Comparison & Justified Selection

Verified host toolchain: `Microsoft.WindowsDesktop.App 8.0.26 / 9.0.20 / 10.0.12` and `.NET Framework 4.0.30319 WPF` (`PresentationFramework.dll`) are installed on the machine; Rust (`cargo`) is **not** installed.

| Criterion | **WPF (.NET 8/9 WindowsDesktop)** *(Recommended)* | **WPF (.NET Framework 4.x)** *(Fallback)* | **Tauri 2 (Rust + WebView2)** | **Electron (Chromium + Node)** |
|---|---|---|---|---|
| **Idle Memory (Overlay)** | **~30–60 MB** | ~30–55 MB | ~40–80 MB | ~150–300+ MB |
| **Binary / Installer Footprint** | **< 5 MB** framework-dependent (~60 MB self-contained) | **< 1 MB** (built into Windows) | ~3–10 MB | ~100–150+ MB |
| **Host Toolchain Ready** | **Yes** (`dotnet` 9/10 SDK + WindowsDesktop 8/9/10) | **Yes** (`csc.exe` v4.x, same as `GovernanceLauncher.cs`) | **No** (`cargo` not installed) | Requires bundling Chromium/Node |
| **Transparent Always-On-Top & Click-Through** | **Native DirectX MIL** (`AllowsTransparency`, `WS_EX_TRANSPARENT`), zero DWM flicker | Native (`AllowsTransparency`, `WS_EX_TRANSPARENT`) | Known WebView2 `set_ignore_cursor_events` DWM flicker quirks | Chromium layered window, higher GPU overhead |
| **Per-Monitor V2 DPI & Multi-Monitor** | **First-class** (`PerMonitorV2` manifest + `VisualTreeHelper.GetDpi`) | Requires manual P/Invoke scaling | WebView2 reflow quirks on mixed DPI | Fractional scaling border artifacts |
| **Win32 Hotkey & Window Focus** | **Direct P/Invoke** (`RegisterHotKey`, `EnumWindows`, `SetForegroundWindow`, `NotifyIcon`) | Direct P/Invoke | Requires Rust Win32 crate glue | Requires native C++ addon or external PS |
| **Migration Path to Native Desktop App** | **Direct foundation** for future Edge-independent Native App | Legacy .NET Fx ceiling | Separate Rust stack | Heavy runtime |

**Selection:** **WPF (C# / .NET 8 or .NET 9 WindowsDesktop)** is selected for `GovernanceCompanion.exe`. It delivers the lowest idle footprint (~30–60 MB), rock-solid Per-Monitor V2 DPI and `AllowsTransparency` rendering, native Win32 `RegisterHotKey`/`EnumWindows`/`NotifyIcon` integration, zero new external frameworks, and aligns directly with Governance's long-term Native Desktop App direction.

---

## 4. Component Architecture Diagram

```mermaid
flowchart LR
  User["Owner (Windows Desktop)"]
  Launcher["GovernanceLauncher.exe (WinExe)"]
  Coord["launch-owner-console.js (Coordinator)"]
  Companion["GovernanceCompanion.exe (WPF Overlay + Tray)"]
  EdgeUI["Edge App Mode UI (Temporary Renderer)"]
  Console["Owner Console BFF (127.0.0.1:5762)"]
  Pipe["Named Pipe (CurrentUser + SYSTEM ACL)"]
  Broker["Governance Broker (127.0.0.1:5761)"]
  MCP["broker-mcp.js (Worker Role)"]
  Host["host.js + Edge Extension (Read-Only PET Role)"]

  User -->|Double-click / Hotkey| Companion
  User -->|Desktop Shortcut| Launcher
  Launcher -->|Spawns & monitors| Coord
  Coord -->|Starts| Console
  Coord -->|Launches| Companion
  Coord -->|Opens --app| EdgeUI
  Companion <-->|arm_launch_unlock| Pipe
  EdgeUI <-->|Session + CSRF| Console
  Companion <-->|Session + CSRF| Console
  Pipe -.-> Console
  Console <-->|Owner Bearer Token| Broker
  MCP <-->|Worker Bearer Token| Broker
  Host <-->|Read-only PET Token| Broker
```

---

## 5. Process & Window Lifecycle Diagrams

### 5.1 Startup, Hide/Restore & Quit Lifecycle

```mermaid
sequenceDiagram
  participant O as Owner
  participant L as GovernanceLauncher.exe
  participant C as Coordinator (launch-owner-console.js)
  participant S as Owner Console (server.js)
  participant P as Companion (GovernanceCompanion.exe)
  participant E as Edge App Mode
  participant B as Governance Broker

  O->>L: Launch Governance
  L->>C: Start Coordinator
  C->>S: Spawn server.js (Auto-start Broker)
  S->>B: Supervise / Adopt Broker (127.0.0.1:5761)
  C->>P: Launch GovernanceCompanion.exe
  P->>S: Named Pipe arm -> POST /api/auth/launcher-exchange
  C->>E: Open Edge App Mode (127.0.0.1:5762)
  L-->>O: Exit 0 after READY

  Note over O,B: Owner minimizes or closes Edge App Mode window
  O->>E: Close / Minimize Window
  Note over S,B: Broker, server.js, and Companion stay alive

  O->>P: Double-click PET
  P->>E: Focus/Restore via Win32 EnumWindows (or re-launch via Launcher if closed)

  O->>S: Explicit Quit Governance (POST /api/lifecycle/quit)
  S->>C: Exit Coordinator & server.js
  P->>P: Observe quit / exit cleanly
  Note over B: Governance Broker continues running independently
```

### 5.2 Companion Visibility vs. Broker Authorization

```mermaid
flowchart TD
  A["Owner clicks Hide PET (or Tray Toggle)"] --> B["Companion sets visible=false in prefs.json"]
  B --> C["Companion hides WPF floating window; Tray icon remains"]
  C --> D["Broker petEnabled remains TRUE; pet-token.dpapi.json & Edge NM untouched"]
  E["Owner clicks Show PET / Win+Alt+G"] --> F["Companion clamps saved coords to active monitor rcWork & shows window"]
```

---

## 6. PET Interaction Specification

### 6.1 ChatGPT Desktop Pets vs. Governance Desktop Companion

Reference: `https://learn.chatgpt.com/docs/pets`

| Feature | Documented ChatGPT Desktop Pets Behavior | Proposed Governance Desktop Companion Behavior |
|---|---|---|
| **Floating Overlay** | Animated companion floating above windows | Always-on-top WPF transparent overlay (`Topmost`, `WS_EX_TOOLWINDOW`, `ShowInTaskbar=False`) |
| **Show / Hide** | Settings, `/pet`, right-click menu | Right-click `Hide PET`, System Tray `NotifyIcon` toggle, global hotkey; persisted in `prefs.json` |
| **Mini Mode** | Strips character sprite, keeps compact controls/progress | Compact pill mode showing status dot, active task count, Quick Command & Open Governance buttons |
| **Quick Chat / Command** | Floating prompt input (`@` context, `$` skills) | `Quick Command` popup submitting real `POST /api/tasks` via Owner Console BFF (Phase 4) |
| **Voice** | Built-in Voice chat from overlay | **Future extension slot** (`IVoiceInputAdapter` interface; not active in Phases 2–3) |
| **Activity Tray** | Progress ring / bell for `Running`, `Needs input`, `Ready`, `Blocked` | Clickable Activity Tray popover mapping Governance's 8 Broker task states truthfully |
| **Global Shortcut** | `Win + Alt + P` on Windows | Configurable; **`Win + Alt + G`** default (avoids colliding with ChatGPT's `Win + Alt + P`) |
| **Custom Artwork / Appshots** | `Create pet` / Windows Appshots | **Future extension slot** for static local PNG/SVG/XAML artwork packs (no executable code); no Appshots |

### 6.2 Windows-Specific Interaction Details
- **Drag & Double-Click:** Left-button drag moves the overlay smoothly using Win32 `DragMove()` / pointer delta with a 4px drag threshold so double-click reliably opens/restores the Owner Console window without accidental jitter.
- **Right-Click Context Menu:** Native WPF `ContextMenu` (`Open Governance`, `Quick Command`, `Activity Tray`, `Toggle Mini Mode`, `Hide PET`, `Preferences`, `Quit Governance`).
- **Multi-Monitor & Display Scaling:** Stores `{ monitorDeviceId, relX, relY, dpiScale }` in `%LOCALAPPDATA%\Governance\companion\prefs.json`. On startup and `WM_DISPLAYCHANGE`, clamps coordinates inside `MonitorFromPoint` → `MONITORINFO.rcWork` so the companion never spawns off-screen or covers the Windows Taskbar / notification area.
- **Reduced Motion:** Checks `SystemParameters.ClientAreaAnimation` (`SPI_GETCLIENTAREAANIMATION`) and a user `reducedMotion` preference to disable idle pulse/bob animations automatically.

---

## 7. Quick Command Integration Design

Quick Command must never be a fake input box:
1. Companion authenticates to Owner Console (`127.0.0.1:5762`) via the CurrentUser+SYSTEM Named Pipe (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`), holding `gov_session` and `X-Governance-CSRF` strictly in process memory.
2. Submitting a command calls `POST /api/tasks` on Owner Console (`{ summary, requestId, idempotencyKey }`), which proxies via `broker-client.js` (Owner role) to Broker `POST /tasks`, creating a real `AWAITING_APPROVAL` task.
3. Because `AWAITING_APPROVAL` requires Owner authorization, Quick Command displays the created task ID with an explicit `Approve & Queue` button (`POST /api/tasks/:id/approve` → Broker `POST /tasks/:id/approve`) so no task executes without explicit Owner confirmation.
4. PET credentials (`pet-token.dpapi.json`) are **never** used for Quick Command (PET remains strictly read-only).

---

## 8. Activity Tray & Task-State Mapping

| Companion Indicator | Governance Broker Source (`store.js` & `broker-supervisor.js`) | Visual Meaning & Notes |
|---|---|---|
| **`RUNNING`** | Tasks in `RUNNING`, `CANCELLING`, or `QUEUED` | Active execution or queued work (displays `Running` vs. `Queued` sub-label; never infers from `/health` alone) |
| **`NEEDS_INPUT`** | Tasks in `AWAITING_APPROVAL` or `INTERRUPTED` | Requires Owner action (approve, abort, or inspect interrupted task after Broker restart) |
| **`READY`** | Tasks in `COMPLETED` (with `CANCELLED` shown as archived/completed history) and healthy Broker | Work finished cleanly; ready for next command |
| **`BLOCKED`** | Unacknowledged `FAILED` tasks (`ack-failure` pending) OR Broker system fault (`STOPPED`, `ERROR`, `PORT_CONFLICT`, `CREDENTIAL_ERROR`, `paused: true`) | Explicitly distinguishes **Task Failure** from **System/Broker Blocked** |

**Documented Gap:** Governance Broker's current 8-state machine does not have a mid-execution `WAITING_FOR_USER_INPUT` state for interactive worker clarification. Until P3 Runner introduces such a state, `NEEDS_INPUT` maps strictly to `AWAITING_APPROVAL` and `INTERRUPTED`.

---

## 9. Broker & Owner Console API Changes Required

- **Broker (`implementation/broker/src/`):** **Zero mandatory changes for Phases 2–3.** Keep `policy.json` (`petEnabled: true`) intact; do not weaken `pet` read-only RBAC.
- **Owner Console BFF (`implementation/owner-console/src/`):**
  1. **Performance Caching (Phase 2):**
     - `dpapi.js` / `broker-supervisor.js`: Batch NTFS ACL verification for `owner`, `worker`, `pet` + `credentials` dir into **1 single `powershell.exe` invocation** with a **30s TTL** (bypassed on `forceRefresh=1`).
     - `windows-inspect.js`: Cache `inspectEdgeNativeMessaging()` for **30s TTL**; add **2s TTL + single-flight coalescing** on `supervisor.getStatus()` (`reconcileState()`).
     - `server.js`: Reuse `getCredentialsStatus()` inside `fetchOverview()` or pass cached snapshot instead of calling PowerShell 3× per page load.
  2. **UI Changes (Phase 2):**
     - `app.js`: Instant render from `stateCache` on `switchView()`, async background refresh, remove `Enable PET` / `Disable PET` policy buttons, collapse `Bridge Readiness Probe Telemetry` inside `<details>` with `max-height: 350px; overflow: auto` + `Copy Telemetry`.
  3. **Companion Endpoints (Phases 2–4):**
     - `GET /api/companion/summary`: Lightweight `< 20 ms` JSON endpoint returning Broker state, mapped Activity Tray counts (`running`, `needsInput`, `ready`, `blocked`), top active/pending tasks, and unread attention count without spawning PowerShell.
     - `POST /api/tasks` & `POST /api/tasks/:id/approve` (Phase 4): Authenticated, CSRF-protected Owner BFF proxies for Quick Command.
  4. **Launcher Window Restore (Phase 2):** Upgrade `defaultFocusWindow()` to fall back to `EnumWindows` matching `"Governance — Owner Control"` when `browserPid` merged into an existing Edge process.

---

## 10. Security & Authorization Analysis

- **Boundary Separation:** Companion visibility (`Show`/`Hide`) is purely a local presentation preference in `prefs.json`. It never mutates `policy.json`, `pet-token.dpapi.json`, or `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`.
- **Zero Secret Storage:** Companion holds `gov_session` cookie and `csrfToken` strictly in process memory after Named Pipe `arm_launch_unlock` + `POST /api/auth/launcher-exchange`. Zero tokens are written to `prefs.json`, CLI arguments, environment variables, or logs.
- **Custom Artwork Safety (Future):** Artwork packs must be restricted to static image/vector/XAML-resource assets validated without `x:Class` or code-behind; executable plugins/DLLs are prohibited.

---

## 11. Windows Installation & Startup Design

- **Build & Install:** `build-companion.ps1` compiles `GovernanceCompanion.exe` into `implementation/owner-console/packaging/dist/GovernanceCompanion.exe`; `install-governance.ps1` copies it to `%LOCALAPPDATA%\Governance\App\GovernanceCompanion.exe` (preserving existing credentials and Edge HKCU registration).
- **Preferences Path:** `%LOCALAPPDATA%\Governance\companion\prefs.json` (non-secret UI state: `visible`, `miniMode`, `monitorDeviceId`, `relX`, `relY`, `hotkey`, `reducedMotion`).
- **Startup Coordination:** `launch-owner-console.js` spawns `GovernanceCompanion.exe` alongside Edge App Mode (or focuses existing Companion via single-instance mutex/IPC). **No automatic Windows login startup (`HKCU\...\Run`) is added** unless explicitly authorized in a later phase.

---

## 12. Resource Usage & Performance Considerations

- **Companion Budget:** ~30–60 MB working set idle, `< 1%` CPU idle, adaptive `GET /api/companion/summary` polling (3s when `RUNNING` tasks exist, 10s when idle/hidden).
- **Owner Console Navigation Performance Remediation:**

| Bottleneck | Current Cost (Per Tab Click) | Phase 2 Fix | Target Cost |
|---|---|---|---|
| `switchView()` clears & blocks on network | 30–60s blank/stale wait | Render `stateCache` immediately + async delta fetch | **`< 16 ms` render** |
| `getCredentialsStatus()` × 2–3 calls × 3 `powershell.exe` | 6–9 `powershell.exe` spawns (~12–25s) | Single batched PS ACL check + 30s TTL + single-flight | **0 spawns (cache hit)** |
| `supervisor.getStatus()` × 3–4 calls | 3–8 `powershell.exe` spawns (~6–20s) | 2s single-flight TTL coalescing in `reconcileState()` | **0–1 spawns** |
| `inspectEdgeNativeMessaging()` | `reg.exe` spawn every click | 30s TTL cache (`forceRefresh=1` on Diagnostics) | **0 spawns (cache hit)** |

---

## 13. Failure Recovery & Restart Behavior

- **Companion Crash:** Isolated from Broker and Owner Console (`server.js`); Owner can relaunch Companion from Owner Console or Desktop shortcut without interrupting running tasks.
- **Owner Console Restart / Session Expiry:** Companion detects `ECONNREFUSED` or `401`, displays a quiet `Reconnecting` status in its tooltip/tray, and re-authenticates via Named Pipe once `.launcher.lock` reports a verified backend.
- **Display / DPI Change:** `WM_DISPLAYCHANGE` and startup clamping ensure the overlay stays inside visible `rcWork` bounds across monitor disconnects.
- **Quit Governance:** Companion listens for backend shutdown / `GOVERNANCE_QUIT_REQUESTED` (or `ECONNREFUSED` after explicit quit flag) and exits cleanly while Broker continues running independently.

---

## 14. Implementation Breakdown for Phases 2–4

- **Phase 2 — Owner Console Performance, Diagnostics & UI Alignment:**
  - Implement backend TTL + single-flight inspection caching and batched ACL verification (`dpapi.js`, `broker-supervisor.js`, `windows-inspect.js`, `server.js`).
  - Implement instant cached tab rendering in `app.js`, collapse `Bridge Readiness Probe Telemetry` (`max-height: 350px; overflow: auto` + `Copy Telemetry`), and remove the PET Enable/Disable policy toggle from the UI.
  - Add `GET /api/companion/summary` and upgrade `defaultFocusWindow()` with `EnumWindows` fallback.
- **Phase 3 — Standalone WPF Desktop Companion (`GovernanceCompanion.exe`):**
  - Implement floating transparent always-on-top overlay, drag/double-click restore, right-click context menu, System Tray `NotifyIcon` Show/Hide, Mini Mode, multi-monitor/DPI `prefs.json` persistence, reduced-motion support, read-only Activity Tray, and `install-governance.ps1` packaging.
- **Phase 4 — Quick Command, Global Hotkey & Extensibility:**
  - Add `POST /api/tasks` & `POST /api/tasks/:id/approve` BFF routes, Quick Command UI with explicit approval step, configurable global shortcut (`Win+Alt+G`), and extension interfaces for future Voice input and static custom PET artwork packs.

---

## 15. Test Strategy & Acceptance Criteria

- **Performance Tests:** Assert `switchView()` renders cached content in `< 50 ms`, repeated `/api/overview` + `/api/lifecycle/components` calls within TTL trigger `<= 1` `powershell.exe` spawn, and `GET /api/companion/summary` completes in `< 50 ms`.
- **Security & Boundary Tests:** Verify Companion Show/Hide never alters `policy.json` (`petEnabled`), `pet-token.dpapi.json`, or Edge HKCU registration; verify Quick Command enforces session cookie, CSRF, Origin, and Owner approval; verify zero secrets in `prefs.json`.
- **Companion Tests:** Unit tests for `StrictJsonParser`, multi-monitor/DPI `rcWork` clamping, `prefs.json` corruption recovery, single-instance mutex, and integration tests against live `server.js` Named Pipe auth.
- **Owner Manual Windows GUI Acceptance:** Visual verification of floating PET over other windows, drag across mixed-DPI monitors, double-click restoring minimized/hidden Edge App Mode window, Show/Hide independence, `< 1s` Owner Console tab switching, and collapsible 350px Diagnostics telemetry.

---

## 16. Risks, Limitations & Unresolved Decisions

1. **Decision 1 — WPF Target Runtime:** Target `.NET 8/9 WindowsDesktop` (verified installed on host; best Per-Monitor V2 DPI support) vs. `.NET Framework 4.x WPF` (zero extra runtime prerequisite on clean Windows machines).
2. **Decision 2 — Default Global Hotkey:** Use `Win+Alt+G` by default (recommended to avoid colliding with ChatGPT Desktop's `Win+Alt+P`) vs. `Win+Alt+P` (both configurable in `prefs.json`).
3. **Decision 3 — `Quit Governance` vs. Companion Lifetime:** Confirm whether `Quit Governance` should close both Owner Console and Desktop Companion (recommended clean UI exit while Broker stays alive) or keep Companion running until explicitly exited from the system tray.
4. **Decision 4 — Quick Command Approval Flow:** Confirm creating `AWAITING_APPROVAL` with an explicit `Approve & Queue` button in Quick Command (recommended fail-safe default) vs. a single-step Create+Approve confirmation.
5. **Decision 5 — Windows Login Auto-start (`HKCU\...\Run`):** Deferred by default; not added in Phases 2–3 unless explicitly requested by the Owner.
