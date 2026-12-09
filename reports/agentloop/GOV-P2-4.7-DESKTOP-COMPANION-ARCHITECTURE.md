# GOV-P2-4.7 — Governance Desktop Companion & Browser-Independent Platform: Technical Research & Architecture (Revision R2 — Finalized)

**Phase:** 1 — Research & Architecture Finalization R2  
**Status:** `FINALIZED — ARCHITECT REVIEW PASS SUBJECT TO R2 CORRECTIONS; AWAITING PHASE 2 AUTHORIZATION`  
**Repository:** `thangnx-mc/Governance`  
**Baseline:** `dbf980fa289091c8b27e34ab226c4707ab8b41ae` (`GOV-P2-4.7` Revision R1)  
**Implementation Status:** NOT AUTHORIZED (strictly Phase 1 architecture finalization; zero application source files modified)

---

## 0. Normative Architecture Principle

> **Governance MUST operate independently of all browsers. Core Service startup, availability, task execution, authorization, orchestration, Owner Console, and Desktop Companion MUST NOT require Microsoft Edge, Chrome, Opera GX, WebView2, or any browser renderer.**
>
> **Browser Extensions are optional external clients that communicate with Governance through explicitly authorized Extension integration interfaces.**

Specifically, **no browser or WebView runtime** may be required for:
- Core startup.
- Broker availability.
- Task and Event management.
- Native Owner Console (`GovernanceConsole.exe`).
- Desktop Companion (`GovernanceCompanion.exe`).
- Authentication and lifecycle management.

Browser Extensions remain **optional external clients**. **Opera GX** remains **Experimental / `[REQUIRES EXTERNAL VERIFICATION]`** pending real runtime verification.

---

## 1. Executive Architecture Recommendation (Finalized R2)

Governance will evolve from the transitional Edge App Mode renderer into a **browser-independent native Windows service and desktop platform** built on **WPF on .NET 10 LTS (`net10.0-windows`)** — using **zero Edge App Mode, zero WebView2, and zero bundled Chromium** for both the **Native Owner Console** (`GovernanceConsole.exe`) and the **Native Desktop Companion** (`GovernanceCompanion.exe`), sharing a common `Governance.Client.dll` (`net10.0-windows`) Named Pipe and loopback HTTP/CSRF client library.

- **Mandatory .NET 10 LTS Target:** Both `GovernanceConsole.exe` and `GovernanceCompanion.exe` (plus `Governance.Client.dll`) MUST target **WPF on .NET 10 LTS (`net10.0-windows`)**. **Do NOT target `.NET 8` or `.NET 9` because both reached end of support on November 10, 2026.**
- **Verified Host Toolchain:** `.NET 10` SDK `10.0.401 [C:\Program Files\dotnet\sdk]` and `Microsoft.WindowsDesktop.App 10.0.12` (`.NET 10 LTS`) are already installed on the target Windows host, alongside `.NET Framework 4.0.30319` (`PresentationFramework.dll`).
- **Transitional Migration Boundary:** Edge App Mode may remain temporarily during migration, **but is demoted strictly to an optional fallback and MUST NOT remain a permanent architectural dependency**. `discoverEdgeExecutable()` (`EDGE_NOT_FOUND`) will no longer block Governance startup once the Native Owner Console is introduced.
- **Multi-Browser Extension Model:** Browser Extensions (Edge, Chrome, Opera GX, and compatible Chromium browsers) are treated strictly as **optional external clients** with browser-specific registry/manifest adapters, isolated extension IDs, and independent `host.js` stdio processes using the read-only `pet` DPAPI role.
- **Immediate Pre-Migration Fixes (Phase 2):** Resolve the ~30–60s Owner Console navigation stall (caused by 15–21 `powershell.exe` spawns per click) via instant cached rendering + backend TTL/single-flight coalescing, collapse `Bridge Readiness Probe Telemetry` (`max-height: 350px` scrollable + `Copy Telemetry`), remove the user-facing PET Enable/Disable policy toggle while keeping Broker `petEnabled: true` and PET credentials/Native Messaging untouched, and add `GET /api/companion/summary`.

---

## 2. Existing Architecture & Source-File Audit

### 2.1 Inspected Source Areas
- **`implementation/owner-console/packaging/GovernanceLauncher.cs`:** `.NET Framework 4.x` WinExe compiled via `build-launcher.ps1`. Launches `node.exe bin/launch-owner-console.js` with hidden console, enforces bounded 30s startup handshake (`GOVERNANCE_LAUNCHER_READY`), bounded 10s cancellation (`GOVERNANCE_LAUNCHER_CANCEL`), and strict two-phase backend identity verification before fallback termination.
- **`implementation/owner-console/bin/launch-owner-console.js`:** Enforces single-instance `.launcher.coord.lock` and `.launcher.lock` (`launcherPid`, `serverPid`, `serverPort`, `pipePath`, `browserPid`, `startedAt`).
  - **Current Browser Dependency (To Be Removed):** Calls `discoverEdgeExecutable()` as a **fatal startup gate** (`EDGE_NOT_FOUND`) and opens `msedge.exe --app=http://127.0.0.1:5762 --window-size=1280,840`.
  - **Window-Focus Limitation:** `defaultFocusWindow(browserPid)` relies on `Get-Process -Id $browserPid` `MainWindowHandle`, which fails when Edge delegates to an already-running browser process. Replacing Edge App Mode with a Native Owner Console eliminates this browser-process merge issue entirely.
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

| Criterion | **WPF (.NET 10 LTS WindowsDesktop)** *(Selected)* | **WPF (.NET Framework 4.x)** *(Fallback)* | **WinUI 3 (Windows App SDK)** | **Avalonia UI (Skia)** | **WinForms (.NET)** |
|---|---|---|---|---|---|
| **Browser / WebView2 Dependency** | **None** (DirectX MIL) | **None** (DirectX MIL) | **None** (DirectComposition) | **None** (Skia GPU/CPU) | **None** (GDI+) |
| **Support Lifecycle** | **LTS (Supported; `.NET 8`/`.NET 9` EOL Nov 10, 2026)** | Windows inbox | Active | Active | LTS on `.NET 10` |
| **Idle RAM (Console / Companion)** | **~40–65 MB / ~30–55 MB** | ~35–55 MB / ~28–45 MB | ~70–120+ MB | ~30–50 MB | ~25–40 MB |
| **Packaging Size** | **< 5 MB** framework-dependent (~45–65 MB self-contained) | **< 1 MB** (inbox Windows) | ~80–150+ MB (WASDK + MSIX overhead) | ~35–55 MB self-contained | < 5 MB |
| **Host Toolchain Ready** | **Yes** (`Microsoft.WindowsDesktop.App 10.0.12` + SDK `10.0.401`) | **Yes** (`csc.exe` v4.x) | Requires Windows App SDK NuGet/runtime | Requires Avalonia NuGet stack | Yes |
| **Layered Transparency & Overlay** | **First-class** (`AllowsTransparency`, `WS_EX_TRANSPARENT`) | First-class | Limited transparent window support | Supported via Skia | Poor anti-aliased transparency |
| **Per-Monitor V2 DPI & Modern Styling** | **Native** (`.NET 10` Fluent theme + `PerMonitorV2`) | Manual DPI P/Invoke | Native Fluent | Custom XAML styling | Weak high-DPI vector scaling |

**Selected Stack:** **WPF on .NET 10 LTS (`net10.0-windows`)** for both `GovernanceConsole.exe` and `GovernanceCompanion.exe`, sharing `Governance.Client.dll`. It has zero browser/WebView2 dependency, active LTS support, low RAM (~30–60 MB), native `.NET 10` Fluent styling, Per-Monitor V2 DPI scaling, seamless `AllowsTransparency` overlay support, and direct Win32 `RegisterHotKey` / `NotifyIcon` / `SetForegroundWindow` control.

---

## 4. Native Authentication Contract (Console & Companion)

Both `GovernanceConsole.exe` and `GovernanceCompanion.exe` authenticate exclusively through the shared `Governance.Client.dll` against the existing `auth.js` and `server.js` protections. **No weakened native-client authentication exception is permitted.**

### 4.1 Security & Isolation Rules
1. **Independent Per-Process Sessions:** Each native process obtains its own independent session in `auth.js` (`sessions` Map, `DEFAULT_SESSION_TTL_MS = 3600000 ms`).
2. **Single-Use Atomic Launch Arm:** `arm_launch_unlock` creates a single in-memory `activeLaunchArm` (`DEFAULT_LAUNCH_ARM_TTL_MS = 15000 ms`, `maxPipeIssuances = 10` per `60000 ms`, `pipeCommandWaitMs = 750 ms`). `consumeLaunchArm()` atomically clears `activeLaunchArm = null` before checking expiry or creating a session (`rateLimitMax = 10` per `60000 ms`).
3. **No Shared or Reusable Bootstrap Token:** Neither process may reuse an arm, share a bootstrap code, or pass a session cookie or CSRF token across processes, IPC, command-line arguments, environment variables, files, or logs.
4. **In-Memory Credential Storage Only:** Each process stores its `gov_session` cookie (`HttpOnly; SameSite=Strict; Path=/`) in an in-memory `System.Net.CookieContainer` and its `csrfToken` in a private in-memory field inside `Governance.Client.dll`.
5. **Dual-Process Single-Slot Serialization:** Because `activeLaunchArm` is a single in-memory slot in `auth.js`, concurrent uncoordinated `arm_launch_unlock` calls from two processes could overwrite each other's slot. Therefore:
   - At initial startup, `launch-owner-console.js` coordinates sequential handoff: `GovernanceConsole.exe` completes `arm_launch_unlock` → `POST /api/auth/launcher-exchange` before `GovernanceCompanion.exe` is launched/unlocked (or vice versa).
   - For runtime reconnects or crash recovery, `Governance.Client.dll` wraps the ~5–20 ms `arm_launch_unlock` → `POST /api/auth/launcher-exchange` critical section with a bounded CurrentUser-scoped named mutex (`Local\Governance.AuthHandshake.<serverPid>`). If `401` or `429` occurs, the client fails closed with bounded retry/recovery and never weakens session or CSRF checks.

### 4.2 Exact Bootstrap Sequence & HTTP Headers (Verified Against `auth.js` & `server.js`)

1. **Lock & Pipe Discovery:** Client reads `%LOCALAPPDATA%\Governance\owner-console\.launcher.lock` (`serverPort`, `pipePath`, e.g. `\\.\pipe\governance-console-bootstrap-<pid>-<rand>`), verifying the pipe's protected Windows DACL allows only `CurrentUser` and `SYSTEM`.
2. **Named Pipe Arm (`arm_launch_unlock`):** Client connects to `pipePath` and writes a single UTF-8 JSON line:
   - Request: `{"action":"arm_launch_unlock"}\n`
   - Response: `{"ok":true,"armed":true,"expiresAt":<epochMs>}\n` (no secret is transmitted over the pipe).
3. **Session Exchange (`POST /api/auth/launcher-exchange`):** Immediately (within the 15-second arm window), client sends an HTTP `POST` to `http://127.0.0.1:<port>/api/auth/launcher-exchange` with **no URL query string** (query strings return `400`):
   - **Required Request Headers:**
     - `Host: 127.0.0.1:<port>` (validated by `isAllowedHost()`; mismatch → `403`)
     - `Origin: http://127.0.0.1:<port>` (validated by `isAllowedOrigin(..., requireOrigin=true)`; mismatch → `403`)
     - `Content-Type: application/json` (strictly validated by `parseJsonContentType()`, optional `charset=utf-8`; mismatch → `415`)
     - `Sec-Fetch-Site: same-origin` (explicitly required by `server.js`; mismatch → `403`)
   - **Required Body:** `{}` (JSON object, max `4096` bytes; non-object/malformed → `400`, oversized → `413`).
   - **Success Response (`200 OK`):**
     - Header: `Set-Cookie: gov_session=<sessionId>.<hmac>; HttpOnly; SameSite=Strict; Path=/`
     - Body: `{"ok":true,"csrfToken":"<csrfToken>","expiresAt":<epochMs>}`
4. **Authenticated `GET /api/*` Requests:**
   - Required Headers: `Host: 127.0.0.1:<port>` and `Cookie: gov_session=<sessionId>.<hmac>`.
5. **Authenticated `POST /api/*` Mutations:**
   - Required Headers: `Host: 127.0.0.1:<port>`, `Origin: http://127.0.0.1:<port>`, `Content-Type: application/json`, `Cookie: gov_session=<sessionId>.<hmac>`, and `X-Governance-CSRF: <csrfToken>` (missing/mismatched CSRF → `403`).
6. **Per-Process Logout & Manual Fallback:**
   - On clean exit of an individual UI process, it calls `POST /api/auth/logout` with its own cookie and `X-Governance-CSRF` to revoke only its own session.
   - Manual Bootstrap fallback (`issue_bootstrap` → `POST /api/auth/bootstrap`) remains intact for recovery without weakening security.

---

## 5. Owner Console & Companion Process Separation & Ownership Boundaries

`GovernanceConsole.exe` and `GovernanceCompanion.exe` are retained as **separate WPF (`.NET 10 LTS`) processes** sharing `Governance.Client.dll`.

| Component / Process | Exclusive Ownership & Responsibility | Explicit Boundary / Fault-Isolation Rule |
|---|---|---|
| **Launcher (`GovernanceLauncher.exe` + `launch-owner-console.js`)** | Process coordination, `.launcher.coord.lock` / `.launcher.lock`, startup handshake, bounded timeout cancellation | Coordinates startup and relaunch; does not render UI or directly manage Broker credentials |
| **Owner Console BFF (`server.js`)** | Owner Console authentication (`auth.js`), Named Pipe arm/bootstrap issuance, session/CSRF checks, local operational HTTP API | Sole HTTP/Pipe BFF (`127.0.0.1:5762`); never weakens Origin/Host/CSRF/ACL checks |
| **Broker Supervisor (`broker-supervisor.js`)** | Sole Broker lifecycle owner (Start, Stop, Restart, Adopt, PID/creation-time verification) | Single-supervisor ownership; **Companion MUST NOT start another Broker or Supervisor** |
| **Native Owner Console (`GovernanceConsole.exe`)** | 5-section operational UI, `Ctrl+K` Command Palette, confirmation dialogs | **Console crash or exit MUST NOT terminate `GovernanceCompanion.exe`, BFF, or Broker** |
| **Native Desktop Companion (`GovernanceCompanion.exe`)** | Floating PET overlay, Activity Tray, Quick Command UI, System Tray `NotifyIcon`, `Win+Alt+G` hotkey | **Companion crash or exit MUST NOT terminate `GovernanceConsole.exe`, BFF, or Broker** |

- **Temporary Migration Bridge:** During Phase 3 migration, `launch-owner-console.js` prefers `GovernanceConsole.exe` when present and only falls back to Edge App Mode if explicitly invoked in legacy mode; once Phase 3 completes, Edge App Mode is no longer required at startup.

---

## 6. Multi-Browser Extension Architecture (Optional External Clients)

Browser Extensions are **strictly optional external clients**. Governance Core must never assume any browser is installed.

### 6.1 Multi-Browser Feasibility & Registry Contract

| Browser | Official Native Messaging Registry Path (HKCU) | Repo / Verification Status | Feasibility & Constraints |
|---|---|---|---|
| **Microsoft Edge** | `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` | `com.governance.broker_bridge.edge.json` in repo; verified on host | **Supported (Verified).** Official docs: `https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/developer-guide/native-messaging` |
| **Google Chrome** | `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` | `com.governance.broker_bridge.chrome.json` template already in repo | **Supported (Design Ready).** Official docs: `https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging`. Requires Chrome-specific `allowed_origins` Extension ID & runtime verification |
| **Opera / Opera GX** | No dedicated vendor registry path officially documented (`https://dev.opera.com/extensions/`); Chromium builds commonly probe `HKCU\Software\Google\Chrome\NativeMessagingHosts\` or `HKCU\Software\Opera Software\NativeMessagingHosts\` | Not yet verified on Opera GX runtime | **Experimental / `[REQUIRES EXTERNAL VERIFICATION]`.** Do not claim out-of-the-box Opera GX compatibility until verified on a real Opera GX installation |
| **Other Chromium (Brave, Vivaldi)** | Vendor-specific or Chrome fallback (`Google\Chrome` / `BraveSoftware\Brave-Browser` / `Vivaldi`) | Not verified | **Opt-in adapter only; `[REQUIRES EXTERNAL VERIFICATION]`** |

### 6.2 Multi-Browser Isolation & Honesty Guarantees
- **Per-Browser Adapters:** Each browser adapter independently reports `NOT_INSTALLED` (browser binary absent), `INSTALLED_NOT_REGISTERED` (browser present, Governance NM key not registered — normal for optional client), `VERIFIED_OK` (manifest, launcher, and browser-specific `allowed_origins` valid), or specific mismatch error.
- **Strict Isolation:** Each browser has its own manifest JSON (e.g., `com.governance.broker_bridge.edge.json`, `com.governance.broker_bridge.chrome.json`, `com.governance.broker_bridge.opera.json`) and browser-specific Extension IDs. When a browser invokes `connectNative`, Chromium spawns an independent `host.js` stdio process; closing, crashing, or uninstalling one browser never affects Governance Core, Desktop Companion, or any other browser.
- **Least-Privilege Preserved:** All browser extensions remain strictly read-only (`health`, `tasks.list`, `tasks.get`, `events.list`) via the `pet` DPAPI credential.

---

## 7. Revised Component Architecture Diagram

```mermaid
flowchart LR
  subgraph Core["Mandatory Governance Core & Native Platform (Zero Browser Dependency)"]
    Launcher["GovernanceLauncher.exe"]
    Coord["Coordinator (launch-owner-console.js)"]
    BFF["Owner Console BFF (127.0.0.1:5762)"]
    Pipe["Named Pipe (CurrentUser + SYSTEM ACL)"]
    Sup["Single Broker Supervisor"]
    Broker["Governance Broker (127.0.0.1:5761)"]
    NativeUI["Native Owner Console (WPF .NET 10 LTS)"]
    Companion["Native Desktop Companion (WPF .NET 10 LTS)"]

    Launcher --> Coord
    Coord --> BFF
    Coord --> NativeUI
    Coord --> Companion
    BFF --- Pipe
    BFF --> Sup
    Sup --> Broker
    NativeUI <-->|Governance.Client.dll: Pipe Arm + Loopback HTTP/CSRF| BFF
    Companion <-->|Governance.Client.dll: Pipe Arm + Loopback HTTP/CSRF| BFF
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

## 8. Revised Process & Window Lifecycle Diagrams

### 8.1 Browserless Startup, Window Restore & Browser Isolation

```mermaid
sequenceDiagram
  participant O as Owner
  participant L as GovernanceLauncher.exe
  participant BFF as Owner Console BFF (5762)
  participant BR as Broker (5761)
  participant NC as Native Owner Console (.NET 10 WPF)
  participant DC as Desktop Companion (.NET 10 WPF)
  participant EX as Optional Browser (Edge/Chrome/Opera)

  Note over O,EX: Scenario A: Zero browsers installed or running
  O->>L: Launch Governance Shortcut
  L->>BFF: Start Coordinator + BFF -> Auto-start Broker
  BFF->>BR: Start / Adopt Supervised Broker
  L->>NC: Launch Native Owner Console (WPF .NET 10 LTS)
  NC->>BFF: Pipe arm_launch_unlock -> launcher-exchange (Session A + CSRF A)
  L->>DC: Launch Native Desktop Companion (WPF .NET 10 LTS)
  DC->>BFF: Pipe arm_launch_unlock -> launcher-exchange (Session B + CSRF B)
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

### 8.2 Companion Visibility vs. Broker Authorization

```mermaid
flowchart TD
  A["Owner clicks Hide PET (or Tray Toggle)"] --> B["Companion updates visible=false in prefs.json & hides WPF window"]
  B --> C["Tray NotifyIcon remains; Broker petEnabled stays TRUE; pet-token.dpapi.json & browser NM untouched"]
  D["Owner clicks Show PET / Win+Alt+G"] --> E["Companion clamps saved coords to active monitor rcWork & shows overlay"]
```

---

## 9. PET Interaction Specification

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

## 10. Quick Command Integration Design

1. Companion authenticates to Owner Console BFF (`127.0.0.1:5762`) via Named Pipe (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`), keeping `gov_session` and `X-Governance-CSRF` strictly in memory.
2. Submitting a command calls `POST /api/tasks` (`{ summary, requestId, idempotencyKey }`) → Broker `POST /tasks` (Owner role), creating an `AWAITING_APPROVAL` task.
3. Quick Command shows the created task ID with an explicit `Approve & Queue` button (`POST /api/tasks/:id/approve` → Broker `POST /tasks/:id/approve`) so no task executes without explicit Owner confirmation.
4. `pet-token.dpapi.json` is **never** used for Quick Command.

---

## 11. Activity Tray & Task-State Mapping

| Companion Indicator | Governance Broker Source (`store.js` & `broker-supervisor.js`) | Visual Meaning & Notes |
|---|---|---|
| **`RUNNING`** | Tasks in `RUNNING`, `CANCELLING`, or `QUEUED` | Active or queued work (`Running` vs. `Queued` sub-label; never inferred from `/health`) |
| **`NEEDS_INPUT`** | Tasks in `AWAITING_APPROVAL` or `INTERRUPTED` | Requires Owner approval, abort, or restart recovery inspection |
| **`READY`** | Tasks in `COMPLETED` (with `CANCELLED` in archived history) and healthy Broker | Work finished cleanly; ready for next command |
| **`BLOCKED`** | Unacknowledged `FAILED` tasks OR Broker system fault (`STOPPED`, `ERROR`, `PORT_CONFLICT`, `CREDENTIAL_ERROR`, `paused: true`) | Explicitly separates **Task Failure** from **System/Broker Blocked** |

**Missing State Note:** Governance Broker does not yet have a mid-execution `WAITING_FOR_USER_INPUT` state for worker clarification; until P3 Runner adds one, `NEEDS_INPUT` maps strictly to `AWAITING_APPROVAL` and `INTERRUPTED`.

---

## 12. Security & Lifecycle Analysis

1. **Core Startup Without Any Browser:** `GovernanceLauncher.exe` + `launch-owner-console.js` start `server.js`, Broker Supervisor, Native Owner Console, and Native Desktop Companion with zero browser executables or WebView2 checks required.
2. **Core Behavior When All Browsers Are Closed:** Closing Edge, Chrome, or Opera GX closes only those browser processes (and their optional `host.js` stdio pipes); Broker, `server.js`, Native Owner Console, and Desktop Companion continue running uninterrupted.
3. **Companion Lifecycle Independent of Browsers:** `GovernanceCompanion.exe` communicates solely with `127.0.0.1:5762` and Named Pipe; hiding/showing it never modifies `petEnabled`, DPAPI credentials, or browser registries.
4. **Native Owner Console & Companion Authentication:** Both acquire independent `gov_session` (`HttpOnly`) + `X-Governance-CSRF` via the CurrentUser+SYSTEM Named Pipe (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`) held strictly in memory; zero secrets on disk, CLI args, or env vars.
5. **Extension Client Authorization & Multi-Browser Isolation:** Browser extensions use per-browser manifests/Extension IDs and independent `host.js` processes authenticated only with read-only `pet` DPAPI token. One browser client failing, disconnecting, or being uninstalled cannot affect Governance Core or sibling browsers.
6. **Explicit `Quit Governance`:** `POST /api/lifecycle/quit` (`{ confirm: true }`) cleanly shuts down `server.js`, coordinator, Native Owner Console, and Native Desktop Companion while leaving Governance Broker running independently.
7. **Recovery After Individual Client Failure:** If Native Console or Companion crashes, Broker and the surviving UI component keep running; the Launcher/Tray can restart the crashed UI process and re-authenticate via Named Pipe.

---

## 13. Approved Owner Decisions (Locked)

| Decision Area | Approved Owner Decision (Locked for Implementation) |
|---|---|
| **1. WPF Target Runtime** | **`.NET 10 LTS` (`net10.0-windows`)** for `GovernanceConsole.exe`, `GovernanceCompanion.exe`, and `Governance.Client.dll`. Targeting `.NET 8` or `.NET 9` is prohibited (both reached end of support on November 10, 2026). |
| **2. Process & Executable Separation** | **Separate executables**: `GovernanceConsole.exe` and `GovernanceCompanion.exe` sharing `Governance.Client.dll` for crash isolation and independent lifetimes. |
| **3. Default Global Shortcut** | **`Win+Alt+G`** (configurable; avoids colliding with ChatGPT Desktop's `Win+Alt+P`). |
| **4. `Quit Governance` Semantics** | **`Quit Governance` closes both `GovernanceConsole.exe` and `GovernanceCompanion.exe`** (plus BFF and Coordinator) while **preserving Governance Broker** running independently. |
| **5. Quick Command Approval Mode** | Quick Command always creates **`AWAITING_APPROVAL`** tasks (`POST /api/tasks`) and requires explicit **`Approve & Queue`** (`POST /api/tasks/:id/approve`). |

---

## 14. Phase 2 Implementation Specification (Awaiting Authorization — Do Not Auto-Start)

> **Phase Boundary:** Phase 2 implementation **MUST NOT** start automatically upon R2 finalization. Implementation begins only after explicit Phase 2 authorization.

### 14.1 Owner Console Performance Remediation
- **Batched NTFS ACL Verification (`implementation/extension-host/src/dpapi.js` & `implementation/owner-console/src/`):** Batch ACL checks for `owner`, `worker`, and `pet` credential files into a **single** `powershell.exe` invocation and cache the result with a **30-second TTL** (bypassable via `forceRefresh=1`).
- **Edge Native Messaging Cache (`implementation/owner-console/src/windows-inspect.js` / `server.js`):** Cache `inspectEdgeNativeMessaging()` results with a **30-second TTL** (bypassable via `forceRefresh=1`).
- **Broker Supervisor Coalescing (`implementation/owner-console/src/broker-supervisor.js`):** Add **2-second single-flight TTL coalescing** on `supervisor.getStatus()` so concurrent dashboard polls share one in-flight/recent result; immediately invalidate the cache on `start`, `stop`, or `restart` mutations.
- **Overview Reuse (`implementation/owner-console/src/server.js`):** Reuse cached `getCredentialsStatus()` inside `fetchOverview()` instead of re-invoking PowerShell ACL checks.
- **Instant Tab Render (`implementation/owner-console/public/app.js`):** Render tab switches immediately from `stateCache` (`< 16 ms` UI render, `< 50 ms` total) and trigger a non-blocking background delta refresh.

### 14.2 Removal of User-Facing PET Authorization Toggle
- **UI Removal (`implementation/owner-console/public/index.html`, `public/app.js`):** Remove user-facing `Enable PET` / `Disable PET` buttons, confirmation modal actions, and Command Palette policy toggle entries.
- **Backend Preservation:** Keep Broker `policy.json` (`petEnabled: true`), Broker `403 PET_DISABLED` enforcement, `pet-token.dpapi.json`, and Edge Native Messaging registration completely untouched.
- **Honest Status Display:** Display Extension Bridge / Native Messaging status accurately as read-only without misrepresenting `VERIFIED_OK` registration as an active browser attachment.

### 14.3 Collapsible Diagnostics Telemetry
- **Collapsed Disclosure (`implementation/owner-console/public/index.html`, `public/app.js`, `public/styles.css`):** Wrap `Bridge Readiness Probe Telemetry` inside a collapsed-by-default `<details>` element.
- **Bounded Scroll Container:** Render telemetry inside an independently scrollable `<pre>` constrained to `max-height: 350px; overflow: auto`.
- **Copy Action:** Provide an accessible `Copy Telemetry` button with visual confirmation feedback (sanitized telemetry only; zero secrets).

### 14.4 Companion Summary API (`GET /api/companion/summary`)
- **Authentication & Security (`implementation/owner-console/src/server.js`):** Require `isAllowedHost()` and valid `gov_session` cookie (`401` if unauthenticated). No weakened auth exception.
- **Performance Target:** **Zero `powershell.exe` spawns** on the hot path; target response latency **`< 20 ms`** (acceptance ceiling `< 50 ms`).
- **Response Contract:**
  ```json
  {
    "generatedAt": "2026-12-10T00:00:00.000Z",
    "broker": {
      "state": "RUNNING_SUPERVISED",
      "healthy": true,
      "paused": false
    },
    "counts": {
      "running": 0,
      "needsInput": 0,
      "ready": 0,
      "blocked": 0,
      "unreadAttention": 0
    },
    "tasks": [
      {
        "id": "task-123",
        "title": "...",
        "state": "AWAITING_APPROVAL",
        "companionBucket": "NEEDS_INPUT",
        "updatedAt": "..."
      }
    ],
    "warnings": []
  }
  ```
  - Maps Broker's 8 task states strictly per Section 11 (`RUNNING`/`CANCELLING`/`QUEUED` → `RUNNING`; `AWAITING_APPROVAL`/`INTERRUPTED` → `NEEDS_INPUT`; `COMPLETED` → `READY`; `FAILED` or Broker system fault → `BLOCKED`), keeping Task Failure distinct from System/Broker Fault.

### 14.5 Acceptance Tests & Deployment Requirements
- **Automated Tests:**
  - Performance/caching tests: batched ACL spawn count (`<= 1` per 30s TTL window), 2s single-flight `supervisor.getStatus()` coalescing + mutation invalidation, `forceRefresh=1` bypass.
  - PET UI cleanup tests: verify no user-facing PET authorization toggle exists in `index.html` / `app.js`, while `policy.json` `petEnabled: true` and `403 PET_DISABLED` Broker enforcement remain intact.
  - Collapsible telemetry tests: `<details>` collapsed by default, `max-height: 350px; overflow: auto` styling, `Copy Telemetry` handler.
  - `GET /api/companion/summary` tests: `401` unauthenticated rejection, authenticated `200` schema validation, 8-state → 4-bucket mapping, Broker fault → `BLOCKED` separation, zero PowerShell spawns, `< 50 ms` latency.
  - Full regression run across Owner Console, lifecycle, Broker, Host, and Extension suites.
- **Deployment Requirements:**
  - Gracefully close any running Owner Console via authenticated `POST /api/lifecycle/quit` (`{ confirm: true }`).
  - Run official `implementation/owner-console/packaging/install-governance.ps1` (preserving existing DPAPI credentials and Edge HKCU registration).
  - Verify SHA256 parity between repository files and `%LOCALAPPDATA%\Governance\App` (`public/app.js`, `public/index.html`, `public/styles.css`, `src/*`, `GovernanceLauncher.exe`).
  - Verify Desktop/Start Menu shortcuts and provide Owner manual verification checklist for instant tab switching, collapsed telemetry, and absence of PET toggle.

---

## 15. Revised Implementation Roadmap

1. **Phase 2 — Owner Console Performance Remediation, PET UI Cleanup & Companion Summary API:** *(Specified in Section 14; awaiting authorization)*
   - Batched ACL + 30s/2s TTL single-flight caching; instant cached tab rendering; collapsed `Bridge Readiness Probe Telemetry` (`max-height: 350px` + `Copy Telemetry`); remove user-facing PET Enable/Disable toggle; implement `GET /api/companion/summary`.
2. **Phase 3 — Native Owner Console Architecture & Migration:**
   - Build pure WPF (`.NET 10 LTS`, `net10.0-windows`) `GovernanceConsole.exe` + `Governance.Client.dll` (zero Edge/WebView2), wire Named Pipe + loopback HTTP/CSRF auth per Section 4, migrate all 5 views + `Ctrl+K` Command Palette + accessible confirmation dialogs, remove `EDGE_NOT_FOUND` startup gate from `launch-owner-console.js` (keeping Edge App Mode only as an optional legacy fallback during transition).
3. **Phase 4 — Native Desktop Companion:**
   - Build pure WPF (`.NET 10 LTS`, `net10.0-windows`) `GovernanceCompanion.exe` (floating transparent always-on-top PET overlay, drag, double-click activating `GovernanceConsole.exe`, right-click context menu, Show/Hide + System Tray `NotifyIcon`, Mini Mode, multi-monitor/DPI `rcWork` persistence, reduced motion, Activity Tray).
4. **Phase 5 — Multi-Browser Extension Integration & Compatibility Expansion:**
   - Add per-browser optional Native Messaging adapters (`Microsoft Edge`, `Google Chrome`, experimental `Opera GX` pending runtime verification), `GET /api/browsers/status`, isolated manifests/Extension IDs, and honest per-browser status display.
5. **Phase 6 — Quick Command, Global Hotkey & Future Capabilities:**
   - Add `POST /api/tasks` & `POST /api/tasks/:id/approve`, Quick Command UI with explicit `Approve & Queue`, configurable global hotkey (`Win+Alt+G`), and extension interfaces for future Voice capture and static custom PET artwork packs.

---

## 16. Test Strategy & Acceptance Criteria

- **Browser-Independence Tests:** Verify Core, Native Owner Console, and Desktop Companion start, authenticate, supervise Broker, and execute tasks with **no browser executable configured or running** (`EDGE_NOT_FOUND` no longer blocks).
- **Performance Benchmarks:** Tab switches render in `< 50 ms`; repeated status polls within TTL trigger `<= 1` `powershell.exe` spawn; `GET /api/companion/summary` responds in `< 50 ms` (target `< 20 ms`) with zero PowerShell spawns.
- **Multi-Browser Isolation Tests:** Verify Edge, Chrome, and experimental Opera GX manifests/registries are independent; missing/unregistered/crashed browser A never degrades Core or browser B; `pet` remains strictly read-only.
- **Security & Lifecycle Tests:** Verify Show/Hide Companion never alters `petEnabled`, `pet-token.dpapi.json`, or browser registries; Named Pipe ACL, `Host`, `Origin`, `Sec-Fetch-Site: same-origin`, and `X-Governance-CSRF` are enforced for both native processes with zero shared sessions/tokens; `Quit Governance` closes both `GovernanceConsole.exe` and `GovernanceCompanion.exe` cleanly while Broker remains alive; crashing either native UI process preserves Broker and the surviving UI process.

---

## 17. Remaining External-Verification Items & Limitations

All Phase 1 architectural and product decisions are now locked (Section 13). Only the following external-runtime / future-phase items remain open:
1. **Opera GX Native Messaging Runtime Verification (`[REQUIRES EXTERNAL VERIFICATION]`):** Opera GX Native Messaging registry resolution must be empirically verified on a real Opera GX installation before claiming full Opera GX support.
2. **Mid-Execution Worker Clarification State:** Governance Broker currently has 8 task states and no `WAITING_FOR_USER_INPUT` state; until P3 Runner adds one, `NEEDS_INPUT` in the Companion Activity Tray maps strictly to `AWAITING_APPROVAL` and `INTERRUPTED`.
