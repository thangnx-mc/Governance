# GOV-P2-4.7 — Phase 3: Official Governance Desktop Application (Implementation Report)

**Phase:** 3 — Official Desktop Foundation & Native Owner Console  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline:** `75f667eeb88057e5dadf7b0bd1a417f2bd5ad286` (Phase 2 complete)  
**Architecture Specification:** [GOV-P2-4.7-DESKTOP-COMPANION-ARCHITECTURE.md](file:///C:/PROJECT/Governance/reports/agentloop/GOV-P2-4.7-DESKTOP-COMPANION-ARCHITECTURE.md)

---

## 1. Architecture & Process Ownership

The official Governance Desktop Application is implemented as a **browser-independent native Windows platform** targeting **WPF on `.NET 10 LTS` (`net10.0-windows`)** — using **zero Edge App Mode, zero WebView2, zero Electron, and zero Tauri**.

| Process / Assembly | Role & Exclusive Ownership | Lifecycle & Isolation Guarantees |
|---|---|---|
| **`GovernanceHost.exe`** (`Governance.Host`) | Official Desktop Host & process coordinator replacing legacy `GovernanceLauncher.exe` + `launch-owner-console.js` | Enforces single-instance coordination (`Local\Governance.DesktopHost.Coord.<hash>`), validates Node.js & core files (zero browser checks), spawns hidden `server.js`, records `.launcher.lock`, focuses/relaunches `GovernanceConsole.exe`, exposes `ICompanionHook` for Phase 4, and coordinates `Quit Governance`. |
| **`GovernanceConsole.exe`** (`Governance.Console`) | Native WPF Owner Console implementing the 5-section Dark-First Precision Instrument UI | Independent process; closing or crashing `GovernanceConsole.exe` revokes only its own session (`POST /api/auth/logout`) and leaves `GovernanceHost.exe`, BFF, Broker, and any Phase 4 Companion alive. |
| **`Governance.Client.dll`** (`Governance.Client`) | Shared `.NET 10` client library (auth, Named Pipe ACL inspection, Win32 process verification, typed API client, IPC channel) | Zero external NuGet dependencies; reusable by both `GovernanceConsole.exe` (Phase 3) and future `GovernanceCompanion.exe` (Phase 4). |
| **Owner Console BFF (`server.js`)** | Local loopback HTTP/1.1 (`127.0.0.1:5762`) & CurrentUser+SYSTEM Named Pipe auth server | Unchanged security boundaries (`Host`, `Origin`, `Sec-Fetch-Site`, `X-Governance-CSRF`, `gov_session`, Named Pipe ACL). |
| **Broker Supervisor (`broker-supervisor.js`)** | Sole authority responsible for Governance Broker (`127.0.0.1:5761`) lifecycle | Single supervisor; Phase 3 uncovered and fixed `detached: true` on `spawnFn()` so supervised Broker genuinely survives `server.js` exit on `Quit Governance`. |

### R2 Alignment & Implementation Delta
- **R2 Runtime & Separation:** Strictly targets `net10.0-windows` (`.NET 10 LTS`, SDK `10.0.401`, `Microsoft.WindowsDesktop.App 10.0.12`). `.NET 8` and `.NET 9` are not targeted.
- **Desktop Host Replacing Legacy Launcher:** Per Owner Phase 3 authorization, `GovernanceHost.exe` replaces `GovernanceLauncher.exe` + `launch-owner-console.js` as the official Desktop coordinator while keeping legacy `%LOCALAPPDATA%\Governance\App` intact as a temporary rollback mechanism.
- **Broker Survival Fix:** In `implementation/owner-console/src/broker-supervisor.js`, `spawnAndVerifyBroker()` now passes `detached: true` when spawning `broker.js` so Windows does not terminate a supervised Broker child when `server.js` exits during `Quit Governance`.

---

## 2. File Inventory

### Added under `implementation/desktop/`
- `implementation/desktop/.gitignore` — Excludes `bin/`, `obj/`, `packaging/dist/`, `TestResults/`, `*.user`, `*.suo`.
- `implementation/desktop/Governance.Desktop.sln` — `.NET 10` solution linking Client, Host, Console, and Tests.
- `implementation/desktop/src/Governance.Client/`:
  - `Governance.Client.csproj`
  - `GovernanceLockInfo.cs` — Runtime directory discovery & atomic `.launcher.lock` read/write (no secrets).
  - `NamedPipeAclVerifier.cs` — Win32 `GetSecurityInfo` + SDDL validation (`VerifyHandle` on the connected `SafePipeHandle` to avoid triggering phantom `WaitForConnection()` on single-instance `NamedPipeServerStream`, plus `ValidateSddl`).
  - `WindowsProcessVerifier.cs` — Pure Win32 `OpenProcess` / `QueryFullProcessImageName` / `GetProcessTimes` / `TokenUser` SID verification (zero PowerShell spawns).
  - `GovernanceAuthClient.cs` — R2 Native Auth Contract (`arm_launch_unlock` → `POST /api/auth/launcher-exchange`, `SemaphoreSlim` + dedicated-thread `Mutex` serialization, in-memory `CookieContainer` + private `csrfToken`, manual bootstrap fallback, `LogoutAsync`).
  - `GovernanceModels.cs` & `GovernanceApiClient.cs` — Strongly-typed DTOs and authenticated API client (`Host`, `Origin`, `Content-Type: application/json`, `X-Governance-CSRF`, 1-shot `401` re-auth, `GET /api/companion/summary`).
  - `ConsoleActivationChannel.cs` — CurrentUser+SYSTEM ACL-protected Named Pipe for `ACTIVATE_CONSOLE`, `QUIT_ALL`, and `PING` (zero secrets).
- `implementation/desktop/src/Governance.Host/`:
  - `Governance.Host.csproj`, `App.xaml`, `App.xaml.cs`
  - `ICompanionHook.cs` — Clean Phase 4 Companion lifecycle hook (`NoOpCompanionHook` in Phase 3).
  - `DesktopHostCoordinator.cs` — Browserless single-instance Host coordinator, BFF startup/reuse, Console launch & crash isolation, and `Quit Governance` coordination.
- `implementation/desktop/src/Governance.Console/`:
  - `Governance.Console.csproj`, `app.manifest` (`PerMonitorV2` DPI), `App.xaml`, `App.xaml.cs`
  - `Themes/DarkTheme.xaml`, `Themes/LightTheme.xaml`
  - `ViewModels/ConsoleViewModel.cs` — 5-section navigation, synchronous cached tab switching, `forceRefresh=1` on manual refresh, honest `ComputeOverallStatus()`, read-only PET policy display (zero Enable/Disable controls), collapsed-by-default Diagnostics telemetry, sanitized `CopyTelemetry()`, stale-response & duplicate-action guards, `Ctrl+K` Command Palette items.
  - `MainWindow.xaml`, `MainWindow.xaml.cs`, `Dialogs/ConfirmDialog.xaml`, `Dialogs/ConfirmDialog.xaml.cs`, `Dialogs/CommandPaletteDialog.xaml`, `Dialogs/CommandPaletteDialog.xaml.cs`.
- `implementation/desktop/packaging/`:
  - `build-desktop.ps1`, `install-desktop.ps1`, `uninstall-desktop.ps1`.
- `implementation/desktop/tests/Governance.Desktop.Tests/`:
  - `Governance.Desktop.Tests.csproj`, `TestHelpers.cs`, `AuthAndClientTests.cs`, `DesktopHostLifecycleTests.cs`, `ConsoleViewModelTests.cs`, `PackagingTests.cs`.

### Modified Outside `implementation/desktop/`
- `implementation/owner-console/src/broker-supervisor.js` — Added `detached: true` to `spawnFn()` in `spawnAndVerifyBroker()` so supervised Broker survives `server.js` exit on `Quit Governance`.
- `reports/agentloop/GOV-P2-4.7-DESKTOP-COMPANION-ARCHITECTURE.md` — Added Phase 3 completion reference.

---

## 3. Authentication & Security Verification

- **Independent Per-Process Sessions:** Verified in `AuthAndClientTests.NativeAuth_EnforcesPipeAcl_IndependentDualSessions_AndSessionIsolation`: two concurrent native clients obtain separate sessions via mutex-serialized single-use `arm_launch_unlock` → `POST /api/auth/launcher-exchange`; logging out one client revokes only that client's session while the sibling client stays authenticated.
- **No Weakened Native Exception:** `GovernanceAuthClient` enforces `VerifyHandle` (CurrentUser + SYSTEM protected DACL) on the connected Named Pipe stream before sending `arm_launch_unlock`, and sends exact `Host`, `Origin`, `Content-Type: application/json`, `Sec-Fetch-Site: same-origin`, `Cookie`, and `X-Governance-CSRF` headers. Missing `Sec-Fetch-Site` returns `403`; unauthenticated `/api/companion/summary` returns `401`.
- **Zero Secrets in CLI/Env/Disk/Logs:** Neither `GovernanceHost.exe` nor `GovernanceConsole.exe` passes tokens on CLI, in environment variables, in `.launcher.lock`, or in telemetry/logs.

---

## 4. Native WPF Owner Console & Phase 2 Parity

- **5-Section IA Preserved:** `Overview`, `Services & Integrations`, `Activity` (Tasks + Events), `Security & Credentials`, and `Diagnostics & Recovery`.
- **Dark-First Precision Instrument Theme:** `DarkTheme.xaml` (`#0B0F17` canvas, `#111827` sidebar, `#161E2E` surface, `#3B82F6` accent) with runtime `LightTheme.xaml` toggle.
- **Phase 2 Improvements Preserved:**
  - Instant synchronous view switching from cached ViewModel state followed by background refresh (`forceRefresh=false`), with manual `Refresh` sending `forceRefresh=true`.
  - Read-only PET policy display (`ENABLED` / `DISABLED_BY_OWNER` / `UNKNOWN`) with **zero** user-facing `Enable PET` or `Disable PET` buttons or Command Palette entries.
  - Honest `UNKNOWN` distinction for external Antigravity Desktop and Edge Extension Attachment.
  - Section 3 `Bridge Readiness Probe Telemetry` inside a collapsed-by-default `<Expander>` with `MaxHeight="350"` scrollable `TextBox` and `Copy Telemetry` button.

---

## 5. Automated Test Results

All suites were executed after the final source edits:

| Suite | Command | Result (Pass / Fail / Skip) | Duration |
|---|---|---|---|
| **Desktop .NET 10 xUnit** | `dotnet test implementation/desktop/Governance.Desktop.sln -c Release` | **PASS (`8 / 0 / 0`)** | `31 s` (test run) / `39 s` total |
| **Owner Console Phase 2 + Dashboard + Broker** | `node --test implementation/owner-console/test/phase2.test.js implementation/owner-console/test/dashboard.test.js implementation/broker/test/ef51.test.js implementation/broker/test/pet-policy.test.js` | **PASS (`18 / 0 / 0`)** | `23.70 s` |
| **Owner Console + Lifecycle + Autostart** | `node --test implementation/owner-console/test/owner-console.test.js implementation/owner-console/test/lifecycle.test.js implementation/owner-console/test/autostart.test.js` | **PASS (`15 / 0 / 0`)** | `113.35 s` |
| **Probes + Legacy Launcher** | `node --test implementation/owner-console/test/probes.test.js implementation/owner-console/test/launcher.test.js` | **PASS (`22 / 0 / 0`)** | `146.74 s` |
| **Extension Host DPAPI & Bridge** | `node --test implementation/extension-host/test/host.test.js` | **PASS (`20 / 0 / 0`)** | `85.22 s` |

- *Orphaned Process Check:* Post-test `Win32_Process` inspection confirmed zero orphaned test `server.js`, `broker.js`, `broker-mcp.js`, or `host.js` processes. *(One transient Windows `EPERM` race on `.credentials.lock` occurred in an initial `host.test.js` run; re-running `host.test.js` passed `20/20`.)*

---

## 6. Deployment, SHA256 Parity & Preservation Evidence

- **Build Script:** `implementation/desktop/packaging/build-desktop.ps1` published `GovernanceHost.exe`, `GovernanceConsole.exe`, and `Governance.Client.dll` (`Release`, `win-x64`, `--no-self-contained`).
- **Installer Script:** `implementation/desktop/packaging/install-desktop.ps1` installed Governance Desktop to `C:\Users\nguye\AppData\Local\Governance\Desktop`.
- **SHA256 Parity (`dist`/repo vs. `%LOCALAPPDATA%\Governance\Desktop`):**
  - `GovernanceHost.exe`: `match=True` (`5173B3AEF32898C1305D33158D3A7D0BC1287DE0950EE82AFA1B510247E899BB`)
  - `GovernanceConsole.exe`: `match=True` (`893764057932B21251E8ED67846283B1CCF56E870311CC4456EAB9610234259F`)
  - `Governance.Client.dll`: `match=True` (`1B68B40020F0ACD4A695620BAFFC6B066357979F2E110F035B0BEBBFDAF00F5F`)
  - `implementation\owner-console\src\server.js`: `match=True` (`7185C6FE308B4DF9CE5B35F720BF201C7B3BE5047C25C0698C245779A2E8E9CD`)
  - `implementation\owner-console\src\broker-supervisor.js`: `match=True` (`5E8CA26E41A7A71852A7D7DAD28FB6951554D6CE30ECF8C1A9E2C148D74E3AAA`)
  - `implementation\extension-host\src\dpapi.js`: `match=True` (`73F306A4D04EA5D679F6277AB86EDEB81E77C2960F6E08AE1DE587435F0CDF1D`)
- **Shortcuts Verified:**
  - Desktop `Governance.lnk` → `C:\Users\nguye\AppData\Local\Governance\Desktop\GovernanceHost.exe`
  - Start Menu `Programs\Governance\Governance.lnk` → `C:\Users\nguye\AppData\Local\Governance\Desktop\GovernanceHost.exe`
- **Production Safety (Pre == Post Unchanged):**
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - Edge HKCU Native Messaging: `C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json`
  - Legacy rollback `%LOCALAPPDATA%\Governance\App\GovernanceLauncher.exe`: preserved (`True`).

---

## 7. Known Limitations

1. **Interactive Windows GUI Visual & Input Verification (`[REQUIRES EXTERNAL VERIFICATION]`):** Automated xUnit tests verified `ConsoleViewModel`, `.NET 10` WPF compilation, Named Pipe auth, and `DesktopHostCoordinator` lifecycle in `--headless-no-ui` mode, but live interactive WPF window rendering, high-DPI scaling, keyboard `Ctrl+K` focus, and button click flows require manual Owner verification on the Windows desktop.
2. **Phase 4 Companion Not Yet Implemented:** `ICompanionHook` is wired to `NoOpCompanionHook` in Phase 3; `GovernanceCompanion.exe` will be added in Phase 4.

---

## 8. Rollback & Eventual Legacy Retirement Procedure

- **Immediate Rollback (if needed before retirement):** Run `powershell -ExecutionPolicy Bypass -File implementation\owner-console\packaging\install-governance.ps1` (or launch `%LOCALAPPDATA%\Governance\App\GovernanceLauncher.exe` directly) to repoint shortcuts back to the legacy Edge App Mode launcher.
- **Eventual Legacy Retirement (ONLY after Owner acceptance of Phase 3/4):**
  1. Quit any running legacy Owner Console via `Quit Governance` (`Broker` stays alive).
  2. Run `powershell -ExecutionPolicy Bypass -File implementation\owner-console\packaging\uninstall-governance.ps1` (removes `%LOCALAPPDATA%\Governance\App` while preserving DPAPI credentials, Broker state, and Edge Native Messaging).
  3. Re-run `powershell -ExecutionPolicy Bypass -File implementation\desktop\packaging\install-desktop.ps1` to ensure Desktop and Start Menu `Governance.lnk` shortcuts point to `%LOCALAPPDATA%\Governance\Desktop\GovernanceHost.exe`.

---

## 9. Owner Manual Verification Checklist

1. Close any running legacy Edge App Mode Owner Console window (if open).
2. Double-click the Desktop `Governance` shortcut (`GovernanceHost.exe`).
3. **Expected:** Native WPF window `Governance — Owner Control` opens directly with **zero Edge/browser window**, unlocks automatically (no manual Bootstrap code prompt), and displays `System Verdict: READY` (or `RUNNING_SUPERVISED` / `ATTACHED_EXTERNAL` Broker).
4. Click through all 5 sidebar tabs (`Overview`, `Services & Integrations`, `Activity`, `Security & Credentials`, `Diagnostics & Recovery`) and verify instant switching, dark/light theme toggle, and `Ctrl+K` Command Palette.
5. Verify `Services & Integrations` displays PET policy as `ENABLED` with **no** `Enable PET` or `Disable PET` buttons.
6. Verify `Diagnostics & Recovery` → `3. Bridge Readiness Probe Telemetry` is collapsed by default, expands into a bounded scrollable box, and `Copy Telemetry` copies sanitized JSON.
7. Close the WPF window (`X`), then double-click `Governance` shortcut again — verify Governance reopens/focuses without creating a duplicate Broker.
8. Click `Quit Governance` and confirm — verify the Desktop window closes cleanly while Broker remains running.
