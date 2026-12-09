# GOV-P2-4.7 — Governance Desktop Companion & Browser-Independent Platform: Technical Research & Architecture (Revision R1)

**Phase:** 1 — Research & Architecture Revision R1  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Repository:** `thangnx-mc/Governance`  
**Baseline:** `84e3885723047e8d7d2dafd27aca7a1e41cba4f3` (`GOV-P2-4.7` initial)  
**Implementation Status:** NOT AUTHORIZED (strictly Phase 1 research & design; zero application source files modified)

---

## 0. Normative Architecture Principle

> **Governance MUST operate independently of all browsers. Core Service startup, availability, task execution, authorization, orchestration, Owner Console, and Desktop Companion MUST NOT require Microsoft Edge, Chrome, Opera GX, WebView2, or any browser renderer.**
>
> **Browser Extensions are optional external clients that communicate with Governance through explicitly authorized Extension integration interfaces.**

---

## 1. Executive Architecture Recommendation (Revised)

Governance must evolve from the transitional Edge App Mode renderer into a **browser-independent native Windows service and desktop platform** built on **pure WPF (.NET 8/9 WindowsDesktop)** — using **zero Edge App Mode, zero WebView2, and zero bundled Chromium** for both the **Native Owner Console** (`GovernanceConsole.exe`) and the **Native Desktop Companion** (`GovernanceCompanion.exe`), sharing a common `Governance.Client.dll` Named Pipe / loopback HTTP client library.

- **Verified Host Toolchain:** `Microsoft.WindowsDesktop.App` (`8.0.26`, `9.0.20`, `10.0.12`) and `.NET 9/10` SDKs are already installed on the target host, alongside `.NET Framework 4.0.30319` (`PresentationFramework.dll`).
- **Transitional Migration Boundary:** Edge App Mode may remain temporarily during migration, **but is demoted strictly to an optional fallback and MUST NOT remain a permanent architectural dependency**. `discoverEdgeExecutable()` (`EDGE_NOT_FOUND`) will no longer block Governance startup once the Native Owner Console is introduced.
- **Multi-Browser Extension Model:** Browser Extensions (Edge, Chrome, Opera GX, and compatible Chromium browsers) are treated strictly as **optional external clients** with browser-specific registry/manifest adapters, isolated extension IDs, and independent `host.js` stdio processes using the read-only `pet` DPAPI role.
- **Immediate Pre-Migration Fixes (Phase 2):** Resolve the ~30–60s Owner Console navigation stall (caused by 15–21 `powershell.exe` spawns per click) via instant cached rendering + backend TTL/single-flight coalescing, collapse `Bridge Readiness Probe Telemetry` (`max-height: 350px` scrollable + `Copy Telemetry`), and remove the user-facing PET Enable/Disable policy toggle while keeping Broker `petEnabled` enabled (`true`) and PET credentials/Native Messaging untouched.

---

## 2. Existing Architecture & Source-File Audit

### 2.1 Inspected Source Areas
- **`implementation/owner-console/packaging/GovernanceLauncher.cs`:** `.NET Framework 4.x` WinExe compiled via `build-launcher.ps1`. Launches `node.exe bin/launch-owner-console.js` with hidden console, enforces bounded 30s startup handshake (`GOVERNANCE_LAUNCHER_READY`), bounded 10s cancellation (`GOVERNANCE_LAUNCHER_CANCEL`), and strict two-phase backend identity verification before fallback termination.
- **`implementation/owner-console/bin/launch-owner-console.js`:** Enforces single-instance `.launcher.coord.lock` and `.launcher.lock` (`launcherPid`, `serverPid`, `serverPort`, `pipePath`, `browserPid`, `startedAt`).
  - **Current Browser Dependency (To Be Removed):** Calls `discoverEdgeExecutable()` (`lines 171–214`) as a **fatal startup gate** (`EDGE_NOT_FOUND`) and opens `msedge.exe --app=http://127.0.0.1:5762 --window-size=1280,840`.
  - **Window-Focus Limitation:** `defaultFocusWindow(browserPid)` (`lines 305–336`) relies on `Get-Process -Id $browserPid` `MainWindowHandle`, which fails when Edge delegates to an already-running browser process. Replacing Edge App Mode with a Native Owner Console eliminates this browser-process merge issue entirely.
- **`implementation/owner-console/src/server.js` & `auth.js`:** Loopback-only (`127.0.0.1:5762`) HTTP BFF with `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` `gov_session` cookie, in-memory CSRF token (`X-Governance-CSRF`), strict CSP (`default-src 'self'`), and CurrentUser+SYSTEM ACL Named Pipe (`arm_launch_unlock`, `issue_bootstrap`). `POST /api/lifecycle/quit` (`{ confirm: true }`) shuts down Owner Console + coordinator while preserving Broker.
- **`implementation/owner-console/src/broker-supervisor.js`, `windows-inspect.js`, and `implementation/extension-host/src/dpapi.js`:**
  - **Root cause of the ~1-minute Owner Console navigation delay:** `switchView()` blocks on `/api/overview`, `/api/lifecycle/components`, `/api/edge/native-messaging/status`, `/api/credentials/status`, `/api/broker/status`, and `/api/pet/status`, triggering **15–21 `powershell.exe` cold-start spawns per click** (~30–60s).
- **`implementation/broker/src/broker.js` & `store.js`:** Loopback-only (`127.0.0.1:5761`) central authorization plane (`owner`, `worker`, `pet` Bearer tokens), 8 task states (`AWAITING_APPROVAL`, `QUEUED`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, `COMPLETED`, `CANCELLED`, `FAILED`), Event Foundation v2 (`tasks.json`), and persisted `policy.json` (`petEnabled: true`).
- **`implementation/extension-host/src/host.js`, `manifests/*.json`, and `implementation/browser-extension/src/background.js`:** `host.js` is strictly read-only (`health`, `tasks.list`, `tasks.get`, `events.list`) using `pet-token.dpapi.json`. Repo already contains manifest templates for both Edge (`com.governance.broker_bridge.edge.json`) and Chrome (`com.governance.broker_bridge.chrome.json`).
- **`implementation/owner-console/packaging/install-governance.ps1` & `build-launcher.ps1`:** Compiles `GovernanceLauncher.exe` and installs to `%LOCALAPPDATA%\Governance\App` without modifying `%LOCALAPPDATA%\Governance\credentials\` or browser registries.

---

## 3. Pure Native Windows UI Technology Comparison & Selection

Under the **Mandatory Browser-Independence Principle**, any technology requiring a browser or WebView2 runtime is **disqualified** as a permanent architecture:
- **Disqualified:** Edge App Mode, Microsoft WebView2, **Tauri 2** (relies on Edge WebView2 on Windows), and **Electron** (bundles Chromium).

| Criterion | **WPF (.NET 8/9 WindowsDesktop)** *(Recommended)* | **WPF (.NET Framework 4.x)** *(Fallback)* | **WinUI 3 (Windows App SDK)** | **Avalonia UI (Skia)** | **WinForms (.NET)** |
|---|---|---|---|---|---|
| **Browser / WebView2 Dependency** | **None** (DirectX MIL) | **None** (DirectX MIL) | **None** (DirectComposition) | **None** (Skia GPU/CPU) | **None** (GDI+) |
| **Idle RAM (Console / Companion)** | **~40–65 MB / ~30–55 MB** | ~35–55 MB / ~28–45 MB | ~70–120+ MB | ~30–50 MB | ~25–40 MB |
| **Packaging Size** | **< 5 MB** framework-dependent (~45–65 MB self-contained) | **< 1 MB** (inbox Windows) | ~80–150+ MB (WASDK + MSIX overhead) | ~35–55 MB self-contained | < 5 MB |
| **Host Toolchain Ready** | **Yes** (`Microsoft.WindowsDesktop.App 8/9/10` + `dotnet 9/10`) | **Yes** (`csc.exe` v4.x) | Requires Windows App SDK nuget/runtime | Requires Avalonia NuGet stack | Yes |
| **Layered Transparency & Overlay** | **First-class** (`AllowsTransparency`, `WS_EX_TRANSPARENT`) | First-class | Limited transparent window support | Supported via Skia | Poor anti-aliased transparency |
| **Per-Monitor V2 DPI & Modern Styling** | **Native** (`.NET 9` Fluent theme + `PerMonitorV2`) | Manual DPI P/Invoke | Native Fluent | Custom XAML styling | Weak high-DPI vector scaling |

**Selected Stack:** **WPF (.NET 8/9 WindowsDesktop)** for both **Native Owner Console** and **Native Desktop Companion**. It has zero browser/WebView2 dependency, low RAM (~30–60 MB), native `.NET 9` Fluent styling, Per-Monitor V2 DPI scaling, seamless `AllowsTransparency` overlay support, and direct Win32 `RegisterHotKey` / `NotifyIcon` / `SetForegroundWindow` control.

---

## 4. Native Owner Console Migration Design

- **Architecture:** A dedicated WPF desktop application (`GovernanceConsole.exe`) implementing the 5 approved sections (`Overview`, `Services & Integrations`, `Activity`, `Security & Credentials`, `Diagnostics & Recovery`), `Ctrl+K` Command Palette, Light/Dark theme, and accessible in-app confirmation dialogs — communicating exclusively with the local Owner Console BFF (`127.0.0.1:5762`) over authenticated loopback HTTP.
- **Independent Lifecycle:** Starts and runs with **zero browsers installed or open**. Closing or minimizing the Native Owner Console hides/closes only the window (or minimizes to tray/companion) without stopping Broker, `server.js`, or `GovernanceCompanion.exe`.
- **Preserved Security & Ownership:** Authenticates via CurrentUser+SYSTEM Named Pipe (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`), storing `gov_session` and `X-Governance-CSRF` strictly in memory. Preserves single Supervisor ownership (`broker-supervisor.js`) and Broker-Central RBAC.
- **Temporary Migration Bridge:** During Phase 3 migration, `launch-owner-console.js` prefers `GovernanceConsole.exe` when present and only falls back to Edge App Mode if explicitly invoked in legacy mode; once Phase 3 completes, Edge App Mode is no longer required at startup.

---

## 5. Multi-Browser Extension Architecture (Optional External Clients)

Browser Extensions are **strictly optional external clients**. Governance Core must never assume any browser is installed.

### 5.1 Multi-Browser Feasibility & Registry Contract

| Browser | Official Native Messaging Registry Path (HKCU) | Repo / Verification Status | Feasibility & Constraints |
|---|---|---|---|
| **Microsoft Edge** | `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` | `com.governance.broker_bridge.edge.json` in repo; verified on host | **Supported (Verified).** Official docs: `https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/developer-guide/native-messaging` |
| **Google Chrome** | `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` | `com.governance.broker_bridge.chrome.json` template already in repo | **Supported (Design Ready).** Official docs: `https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging`. Requires Chrome-specific `allowed_origins` Extension ID & runtime verification |
| **Opera / Opera GX** | No dedicated vendor registry path officially documented (`https://dev.opera.com/extensions/`); Chromium builds commonly probe `HKCU\Software\Google\Chrome\NativeMessagingHosts\` or `HKCU\Software\Opera Software\NativeMessagingHosts\` | Not yet verified on Opera GX runtime | **Experimental / `[REQUIRES EXTERNAL VERIFICATION]`.** Do not claim out-of-the-box Opera GX compatibility until verified on a real Opera GX installation |
| **Other Chromium (Brave, Vivaldi)** | Vendor-specific or Chrome fallback (`Google\Chrome` / `BraveSoftware\Brave-Browser` / `Vivaldi`) | Not verified | **Opt-in adapter only; `[REQUIRES EXTERNAL VERIFICATION]`** |

### 5.2 Multi-Browser Isolation & Honesty Guarantees
- **Per-Browser Adapters:** Each browser adapter independently reports `NOT_INSTALLED` (browser binary absent), `INSTALLED_NOT_REGISTERED` (browser present, Governance NM key not registered — normal for optional client), `VERIFIED_OK` (manifest, launcher, and browser-specific `allowed_origins` valid), or specific mismatch error.
- **Strict Isolation:** Each browser has its own manifest JSON (e.g., `com.governance.broker_bridge.edge.json`, `com.governance.broker_bridge.chrome.json`, `com.governance.broker_bridge.opera.json`) and browser-specific Extension IDs. When a browser invokes `connectNative`, Chromium spawns an independent `host.js` stdio process; closing, crashing, or uninstalling one browser never affects Governance Core, Desktop Companion, or any other browser.
- **Least-Privilege Preserved:** All browser extensions remain strictly read-only (`health`, `tasks.list`, `tasks.get`, `events.list`) via the `pet` DPAPI credential.

---

## 6. Revised Component Architecture Diagram

```mermaid
flowchart LR
  subgraph Core["Mandatory Governance Core & Native Platform (Zero Browser Dependency)"]
    Launcher["GovernanceLauncher.exe"]
    Coord["Coordinator (launch-owner-console.js)"]
    BFF["Owner Console BFF (127.0.0.1:5762)"]
    Pipe["Named Pipe (CurrentUser + SYSTEM ACL)"]
    Sup["Single Broker Supervisor"]
    Broker["Governance Broker (127.0.0.1:5761)"]
    NativeUI["Native Owner Console (WPF .NET 9)"]
    Companion["Native Desktop Companion (WPF .NET 9)"]

    Launcher --> Coord
    Coord --> BFF
    Coord --> NativeUI
    Coord --> Companion
    BFF --- Pipe
    BFF --> Sup
    Sup --> Broker
    NativeUI <-->|Named Pipe + Loopback HTTP/CSRF| BFF
    Companion <-->|Named Pipe + Loopback HTTP/CSRF| BFF
  end

  subgraph Optional["Optional External Clients (Never Required by Core)"]
    MCP["broker-mcp.js (Worker Role)"]
    Antigravity["Antigravity Desktop (External)"]
    HostEdge["host.js (Edge NM)"]
    HostChrome["host.js (Chrome NM)"]
    HostOpera["host.js (Opera GX NM - Experimental)"]
    EdgeExt["Microsoft Edge Extension"]
    ChromeExt["Google Chrome Extension"]
    OperaExt["Opera GX Extension"]

    Antigravity <--> MCP
    MCP <-->|Worker Bearer| Broker
    EdgeExt <--> HostEdge
    ChromeExt <--> HostChrome
    OperaExt <--> HostOpera
    HostEdge <-->|Read-only PET Bearer| Broker
    HostChrome <-->|Read-only PET Bearer| Broker
    HostOpera <-->|Read-only PET Bearer| Broker
  end
```

---

## 7. Revised Process & Window Lifecycle Diagrams

### 7.1 Browserless Startup, Window Restore & Browser Isolation

```mermaid
sequenceDiagram
  participant O as Owner
  participant L as GovernanceLauncher.exe
  participant BFF as Owner Console BFF (5762)
  participant BR as Broker (5761)
  participant NC as Native Owner Console (WPF)
  participant DC as Desktop Companion (WPF)
  participant EX as Optional Browser (Edge/Chrome/Opera)

  Note over O,EX: Scenario A: Zero browsers installed or running
  O->>L: Launch Governance Shortcut
  L->>BFF: Start Coordinator + BFF -> Auto-start Broker
  BFF->>BR: Start / Adopt Supervised Broker
  L->>NC: Launch Native Owner Console (WPF)
  L->>DC: Launch Native Desktop Companion (WPF)
  NC->>BFF: Named Pipe arm -> launcher-exchange (in-memory CSRF)
  DC->>BFF: Named Pipe arm -> launcher-exchange (in-memory CSRF)
  L-->>O: Exit 0 (Core + Native UI + Companion running; 0 browsers needed)

  Note over O,EX: Scenario B: Minimize/Hide Native Console & Restore via PET
  O->>NC: Minimize / Close to Tray
  Note over BR,DC: Broker, BFF, and Companion stay alive
  O->>DC: Double-click PET
  DC->>NC: Activate / Restore Native Owner Console window directly

  Note over O,EX: Scenario C: Optional Browser Closed or Removed
  O->>EX: Close / Crash / Uninstall Browser
  Note over BFF,DC: Core, Native Console, Companion, and other browsers stay unaffected
```

### 7.2 Companion Visibility vs. Broker Authorization

```mermaid
flowchart TD
  A["Owner clicks Hide PET (or Tray Toggle)"] --> B["Companion updates visible=false in prefs.json & hides WPF window"]
  B --> C["Tray NotifyIcon remains; Broker petEnabled stays TRUE; pet-token.dpapi.json & browser NM untouched"]
  D["Owner clicks Show PET / Win+Alt+G"] --> E["Companion clamps saved coords to active monitor rcWork & shows overlay"]
```

---

## 8. PET Interaction Specification

Reference: `https://learn.chatgpt.com/docs/pets`

| Feature | Documented ChatGPT Desktop Pets Behavior | Proposed Governance Desktop Companion Behavior |
|---|---|---|
| **Floating Overlay** | Animated companion above other windows | Always-on-top WPF transparent overlay (`Topmost`, `WS_EX_TOOLWINDOW`, `ShowInTaskbar=False`) |
| **Show / Hide** | Settings, `/pet`, right-click menu | Right-click `Hide PET`, System Tray `NotifyIcon`, configurable hotkey; persisted in `prefs.json` |
| **Mini Mode** | Compact controls/progress without sprite | Compact pill showing status dot, active task count, Quick Command & Open Governance |
| **Quick Chat / Command** | Floating prompt input (`@` context, `$` skills) | `Quick Command` submitting `POST /api/tasks` via Owner Console BFF (Phase 6) |
| **Voice** | Built-in Voice chat from overlay | **Future extension slot** (`IVoiceInputAdapter`; inactive initially) |
| **Activity Tray** | Progress ring / bell (`Running`, `Needs input`, `Ready`, `Blocked`) | Clickable Activity Tray popover mapping Governance's 8 Broker task states |
| **Global Shortcut** | `Win + Alt + P` on Windows | Configurable; **`Win + Alt + G`** default (avoids colliding with ChatGPT's `Win + Alt + P`) |
| **Custom Artwork** | `Create pet` / Windows Appshots | **Future extension slot** for static local PNG/SVG/XAML packs (no code-behind); no Appshots |

- **Drag & Double-Click:** Left-button drag with 4px threshold moves smoothly via Win32 pointer delta; double-click restores/activates the Native Owner Console directly via IPC/window handle (no browser needed).
- **Multi-Monitor & DPI:** Persists `{ monitorDeviceId, relX, relY, dpiScale }` in `%LOCALAPPDATA%\Governance\companion\prefs.json` and clamps inside `MonitorFromPoint` → `MONITORINFO.rcWork` on startup and `WM_DISPLAYCHANGE` so the taskbar/tray are never covered.
- **Reduced Motion:** Honors `SystemParameters.ClientAreaAnimation` (`SPI_GETCLIENTAREAANIMATION`) and user `reducedMotion` setting.

---

## 9. Quick Command Integration Design

1. Companion authenticates to Owner Console BFF (`127.0.0.1:5762`) via Named Pipe (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`), keeping `gov_session` and `X-Governance-CSRF` strictly in memory.
2. Submitting a command calls `POST /api/tasks` (`{ summary, requestId, idempotencyKey }`) → Broker `POST /tasks` (Owner role), creating an `AWAITING_APPROVAL` task.
3. Quick Command shows the created task ID with an explicit `Approve & Queue` button (`POST /api/tasks/:id/approve` → Broker `POST /tasks/:id/approve`) so no task executes without explicit Owner confirmation.
4. `pet-token.dpapi.json` is **never** used for Quick Command.

---

## 10. Activity Tray & Task-State Mapping

| Companion Indicator | Governance Broker Source (`store.js` & `broker-supervisor.js`) | Visual Meaning & Notes |
|---|---|---|
| **`RUNNING`** | Tasks in `RUNNING`, `CANCELLING`, or `QUEUED` | Active or queued work (`Running` vs. `Queued` sub-label; never inferred from `/health`) |
| **`NEEDS_INPUT`** | Tasks in `AWAITING_APPROVAL` or `INTERRUPTED` | Requires Owner approval, abort, or restart recovery inspection |
| **`READY`** | Tasks in `COMPLETED` (with `CANCELLED` in archived history) and healthy Broker | Work finished cleanly; ready for next command |
| **`BLOCKED`** | Unacknowledged `FAILED` tasks OR Broker system fault (`STOPPED`, `ERROR`, `PORT_CONFLICT`, `CREDENTIAL_ERROR`, `paused: true`) | Explicitly separates **Task Failure** from **System/Broker Blocked** |

**Missing State Note:** Governance Broker does not yet have a mid-execution `WAITING_FOR_USER_INPUT` state for worker clarification; until P3 Runner adds one, `NEEDS_INPUT` maps strictly to `AWAITING_APPROVAL` and `INTERRUPTED`.

---

## 11. Minimal Backend & UI Changes Required

- **Broker (`implementation/broker/src/`):** Zero mandatory changes for Phases 2–5. Keep `policy.json` (`petEnabled: true`) intact and `pet` strictly read-only.
- **Owner Console BFF (`implementation/owner-console/src/`):**
  - **Phase 2 Performance:** Batch NTFS ACL checks (`dpapi.js`) into 1 `powershell.exe` spawn with 30s TTL; cache `inspectEdgeNativeMessaging()` for 30s; add 2s single-flight TTL coalescing on `supervisor.getStatus()`; reuse `getCredentialsStatus()` in `fetchOverview()`; support `forceRefresh=1`.
  - **Phase 2 UI Cleanup:** Instant cached tab render in `app.js`, collapse `Bridge Readiness Probe Telemetry` inside `<details>` (`max-height: 350px; overflow: auto` + `Copy Telemetry`), and remove the user-facing `Enable PET` / `Disable PET` policy buttons.
  - **Phases 3–6 Endpoints:** `GET /api/companion/summary` (`< 20 ms`, zero PowerShell spawns), `GET /api/browsers/status` (multi-browser NM inspection), `POST /api/tasks` & `POST /api/tasks/:id/approve` (Owner Quick Command).

---

## 12. Security & Lifecycle Analysis

1. **Core Startup Without Any Browser:** `GovernanceLauncher.exe` + `launch-owner-console.js` start `server.js`, Broker Supervisor, Native Owner Console, and Native Desktop Companion with zero browser executables or WebView2 checks required.
2. **Core Behavior When All Browsers Are Closed:** Closing Edge, Chrome, or Opera GX closes only those browser processes (and their optional `host.js` stdio pipes); Broker, `server.js`, Native Owner Console, and Desktop Companion continue running uninterrupted.
3. **Companion Lifecycle Independent of Browsers:** `GovernanceCompanion.exe` communicates solely with `127.0.0.1:5762` and Named Pipe; hiding/showing it never modifies `petEnabled`, DPAPI credentials, or browser registries.
4. **Native Owner Console & Companion Authentication:** Both acquire `gov_session` (`HttpOnly`) + `X-Governance-CSRF` via the CurrentUser+SYSTEM Named Pipe (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`) held strictly in memory; zero secrets on disk, CLI args, or env vars.
5. **Extension Client Authorization & Multi-Browser Isolation:** Browser extensions use per-browser manifests/Extension IDs and independent `host.js` processes authenticated only with read-only `pet` DPAPI token. One browser client failing, disconnecting, or being uninstalled cannot affect Governance Core or sibling browsers.
6. **Explicit `Quit Governance`:** `POST /api/lifecycle/quit` (`{ confirm: true }`) cleanly shuts down `server.js`, coordinator, Native Owner Console, and Native Desktop Companion while leaving Governance Broker running independently.
7. **Recovery After Individual Client Failure:** If Native Console or Companion crashes, Broker and the surviving UI component keep running; the Launcher/Tray can restart the crashed UI process and re-authenticate via Named Pipe.

---

## 13. Windows Installation, Resource Usage & Performance

- **Installation (`install-governance.ps1`):** Installs `GovernanceLauncher.exe`, `GovernanceConsole.exe`, `GovernanceCompanion.exe`, and Node core runtime files into `%LOCALAPPDATA%\Governance\App`. Browser Native Messaging manifests live in `%LOCALAPPDATA%\Governance\native-messaging\` and are registered **opt-in** only for browsers the Owner chooses to integrate.
- **Companion Preferences:** `%LOCALAPPDATA%\Governance\companion\prefs.json` (non-secret UI state only).
- **Resource Targets:** Native Owner Console ~40–65 MB RAM; Native Companion ~30–55 MB RAM; `< 1%` idle CPU; **tab switch UI render `< 16 ms`** (down from 30–60s).

---

## 14. Revised Implementation Roadmap

1. **Phase 2 — Owner Console Performance Remediation & PET Policy UI Cleanup:**
   - Eliminate 15–21 `powershell.exe` spawns/click via batched ACL + 30s/2s TTL single-flight caching; instant cached tab rendering in `app.js`; collapse `Bridge Readiness Probe Telemetry` (`~350px` scrollable + `Copy Telemetry`); remove user-facing PET Enable/Disable policy toggle; add `GET /api/companion/summary`.
2. **Phase 3 — Native Owner Console Architecture & Migration:**
   - Build pure WPF (`.NET 9`) `GovernanceConsole.exe` (zero Edge/WebView2), wire Named Pipe + loopback HTTP/CSRF auth, migrate all 5 views + `Ctrl+K` Command Palette + accessible confirmation dialogs, remove `EDGE_NOT_FOUND` startup gate from `launch-owner-console.js` (keeping Edge App Mode only as an optional legacy fallback during transition).
3. **Phase 4 — Native Desktop Companion:**
   - Build pure WPF (`.NET 9`) `GovernanceCompanion.exe` (floating transparent always-on-top PET overlay, drag, double-click activating `GovernanceConsole.exe`, right-click context menu, Show/Hide + System Tray `NotifyIcon`, Mini Mode, multi-monitor/DPI `rcWork` persistence, reduced motion, Activity Tray).
4. **Phase 5 — Multi-Browser Extension Integration & Compatibility Expansion:**
   - Add per-browser optional Native Messaging adapters (`Microsoft Edge`, `Google Chrome`, experimental `Opera GX` pending runtime verification), `GET /api/browsers/status`, isolated manifests/Extension IDs, and honest per-browser status display.
5. **Phase 6 — Quick Command, Global Hotkey & Future Capabilities:**
   - Add `POST /api/tasks` & `POST /api/tasks/:id/approve`, Quick Command UI with explicit approval, configurable global hotkey (`Win+Alt+G`), and extension interfaces for future Voice capture and static custom PET artwork packs.

---

## 15. Test Strategy & Acceptance Criteria

- **Browser-Independence Tests:** Verify Core, Native Owner Console, and Desktop Companion start, authenticate, supervise Broker, and execute tasks with **no browser executable configured or running** (`EDGE_NOT_FOUND` no longer blocks).
- **Performance Benchmarks:** Tab switches render in `< 50 ms`; repeated status polls within TTL trigger `<= 1` `powershell.exe` spawn; `GET /api/companion/summary` responds in `< 50 ms`.
- **Multi-Browser Isolation Tests:** Verify Edge, Chrome, and experimental Opera GX manifests/registries are independent; missing/unregistered/crashed browser A never degrades Core or browser B; `pet` remains strictly read-only.
- **Security & Lifecycle Tests:** Verify Show/Hide Companion never alters `petEnabled`, `pet-token.dpapi.json`, or browser registries; Named Pipe ACL + CSRF enforced; `Quit Governance` exits UI/Companion cleanly while Broker remains alive.

---

## 16. Risks, Limitations & Unresolved Decisions

1. **Decision 1 — WPF Target Runtime:** `.NET 8/9 WindowsDesktop` (verified installed on host; native `.NET 9` Fluent styling + Per-Monitor V2 DPI) vs. `.NET Framework 4.x WPF`.
2. **Decision 2 — Single vs. Dual WPF Executables:** Separate `GovernanceConsole.exe` and `GovernanceCompanion.exe` sharing `Governance.Client.dll` (recommended for crash/process isolation) vs. single multi-window process.
3. **Decision 3 — Default Global Hotkey:** `Win+Alt+G` (avoids colliding with ChatGPT Desktop's `Win+Alt+P`) vs. `Win+Alt+P`.
4. **Decision 4 — `Quit Governance` vs. Companion Lifetime:** Close both Native Console and Companion on `Quit Governance` (while keeping Broker running) vs. keeping Companion in tray.
5. **Decision 5 — Opera GX Runtime Verification:** Opera GX Native Messaging registry resolution must be empirically verified on a real Opera GX installation (`[REQUIRES EXTERNAL VERIFICATION]`) before claiming full Opera GX support.
6. **Decision 6 — Quick Command Approval Mode:** Always create `AWAITING_APPROVAL` with explicit `Approve & Queue` confirmation vs. optional one-step Create+Approve.
