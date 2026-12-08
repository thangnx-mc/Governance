# GOV-P2-3.4 — Transitional Windows Launcher, Packaging & Launch Experience

## 1. Baseline SHA

- Baseline `origin/main` HEAD: `7db187caee484f5477b0945b9c852a99fa15a7da` (`GOV-P2-3.3-C1-R1`)

## 2. Changed-File Inventory

- `implementation/owner-console/app-manifest.json` — Application manifest (`version: "0.1.0"`, `minNodeMajor: 20`, required files).
- `implementation/owner-console/bin/launch-owner-console.js` — Transitional Launcher with installation/version/Node/Edge validation, cross-process single-instance coordination (`.launcher.coord.lock` + `.launcher.lock`), window focus/restore, hidden backend spawn (`windowsHide: true`), Named Pipe bootstrap, and ownership-verified UI shutdown.
- `implementation/owner-console/packaging/generate-icon.js` — Zero-dependency generator for `governance.ico`.
- `implementation/owner-console/packaging/governance.ico` — Dedicated 32x32 32-bit BGRA Windows Governance icon (`4286` bytes).
- `implementation/owner-console/packaging/GovernanceLauncher.cs` — .NET Framework 4.x Windows GUI entry point (`/target:winexe`, zero console window, dynamic install-root discovery, Node.js version check, native WinForms error dialogs).
- `implementation/owner-console/packaging/build-launcher.ps1` — Builds `packaging/dist/GovernanceLauncher.exe`.
- `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` — Compiled Windows GUI launcher (`13824` bytes, PE subsystem `2` `WindowsGUI`).
- `implementation/owner-console/packaging/install-governance.ps1` — Owner-authorized staged installer/upgrader creating Desktop & Start Menu `Governance.lnk` shortcuts while preserving DPAPI credentials, Broker state, Edge Registry, and Edge profile.
- `implementation/owner-console/packaging/uninstall-governance.ps1` — Safe uninstaller removing shortcuts & app binaries while preserving credentials and Broker state.
- `implementation/owner-console/docs/NATIVE-DESKTOP-MIGRATION.md` — 5-layer Native Desktop migration boundary documentation.
- `implementation/owner-console/README.md` — Updated run/install/uninstall documentation.
- `implementation/owner-console/test/launcher.test.js` — Automated Launcher, process-safety, security, and packaging/shortcut tests.
- `reports/agentloop/GOV-P2-3.4.md` — This report.

## 3. Launcher Implementation Architecture

- `GovernanceLauncher.exe` (`WinExe` GUI) resolves the installation root relative to `AppDomain.CurrentDomain.BaseDirectory` (zero hardcoded developer paths), verifies `node.exe` meets `minNodeMajor` from `app-manifest.json`, and invokes `launch-owner-console.js` with `CreateNoWindow = true` (`UseShellExecute = false`) and `GOVERNANCE_NO_ERROR_DIALOG=1`.
- `launch-owner-console.js` coordinates single-instance startup, spawns `src/server.js` (`windowsHide: true`, zero secrets in CLI args/env), reads the single-use bootstrap code from the `CurrentUser`-ACL Named Pipe, launches Edge App Mode (`--app=<url> --window-size=1280,840`), and displays the native WinForms bootstrap dialog.
- All Broker lifecycle operations remain exclusively in `src/broker-supervisor.js` (`GOV-P2-3.3-C1-R1`).

## 4. Process Ownership Model

- `serverOwnedByLauncher`: `true` only when this Launcher spawned `server.js`; `shutdownLauncherOwnedResources()` re-verifies `FOUND`, `ownerSid`, `executablePath`, `commandLine` (`server.js`), and `CreationDate` (PID reuse check) and checks `hasActiveWindowFn()` before stopping `serverPid`.
- `preExistingServer`: reused via `focusExistingWindow()` (`serverOwnedByLauncher: false`).
- `launcherOwnedBrowser` / `preExistingEdge` / `unrelatedNode`: never terminated by Launcher cleanup.
- `supervisedBroker` / `externalBroker`: never managed or stopped by Launcher cleanup.

## 5. Single-Instance Implementation

- Cross-process coordination lock `.launcher.coord.lock` (`fs.openSync(..., 'wx')`, released in `finally`) serializes concurrent shortcut clicks.
- `.launcher.lock` stores `serverPid`, `serverPort`, `url`, `pipePath`, `browserPid`, `installRoot`, `version`, and `startedAt`.
- Second invocation verifies `serverPid` via `inspectWindowsProcess()`, `ownerSid`, `commandLine` (`server.js`), `CreationDate`, and TCP port reachability; if verified active, focuses the existing window (`user32.dll` `ShowWindowAsync` + `SetForegroundWindow`) or opens App Mode without spawning a second backend.
- Ambiguous locks (`INSPECTION_FAILED`, `IDENTITY_UNVERIFIED`, corrupt JSON, or active port conflict) fail closed and are never silently deleted. Positively verified stale locks (`NOT_FOUND` or PID reused with closed port) are archived to `.launcher.lock.stale.<ts>.<hex>.bak`.

## 6. Runtime Dependency Requirements

- **Node.js:** `v20+` (checked dynamically against `app-manifest.json` `minNodeMajor`, verified on `v24.16.0`).
- **Microsoft Edge Stable:** Discovered dynamically via `HKLM\...\App Paths\msedge.exe`, `HKCU\...\App Paths\msedge.exe`, `ProgramFiles(x86)`, `ProgramFiles`, or `LocalAppData`. Chrome and Opera GX are not required.

## 7. Packaging Format & Generated Artifact

- Artifact: `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (`13824` bytes, PE Subsystem `2` = `WindowsGUI`, embedded `governance.ico`).
- Note: `GovernanceLauncher.exe` is a lightweight Windows GUI entry point, not a claim that Node.js or Edge is bundled into a single standalone binary.

## 8. Shortcut Configuration

- `install-governance.ps1` creates `Governance.lnk` on Desktop (and optional Start Menu `Governance\Governance.lnk`) with:
  - `TargetPath`: `<InstallDir>\GovernanceLauncher.exe`
  - `WorkingDirectory`: `<InstallDir>`
  - `IconLocation`: `<InstallDir>\governance.ico,0`

## 9. Startup & Shutdown Behavior

- Startup: Zero visible CMD/PowerShell windows; Edge App Mode opens clean `http://127.0.0.1:<port>` without address bar or tabs; bootstrap code delivered only via `CurrentUser`-ACL Named Pipe and WinForms dialog.
- Shutdown: Closing the UI does not stop Governance Broker or unrelated Edge/Node processes; Launcher-owned `server.js` is stopped only via verified `shutdownLauncherOwnedResources()` when no active window depends on it.

## 10. Native Desktop Migration Boundary

- Documented in `implementation/owner-console/docs/NATIVE-DESKTOP-MIGRATION.md`, preserving strict separation across Launcher, Owner Console API, Frontend Presentation, Broker Orchestration, and Windows Integration (`Windows Launcher -> Native Desktop Shell -> Owner Console API -> Broker Supervisor`).

## 11. Security Review

- Zero credentials in CLI arguments, URLs, browser JS, or logs (`redactString()` applied to error outputs).
- Named Pipe bootstrap (`CurrentUser` + `S-1-5-18` ACL), `gov_session` (`HttpOnly; SameSite=Strict`), `Origin`, and `X-Governance-CSRF` preserved intact.
- Installer and Launcher never modify Windows execution policy, Windows Services, or auto-start.

## 12. Exact Test Commands & Results

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js` -> **Exit `0`**, **13/13 PASS** (`0` fail, `0` skipped, `92758.2722 ms`)
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> **Exit `0`**, **19/19 PASS** (`0` fail, `0` skipped, `77128.0757 ms`)
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> **Exit `0`**, **10/10 PASS** (`0` fail, `0` skipped, `219.7532 ms`)
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> **Exit `0`**, **7/7 PASS** (`0` fail, `0` skipped, `1889.8642 ms`)
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> **Exit `0`**, **31/31 PASS** (`0` fail, `0` skipped)

## 13. Windows Runtime Verification

- Built `GovernanceLauncher.exe` with `csc.exe /target:winexe /win32icon:governance.ico` and verified PE subsystem `2` (`WindowsGUI`).
- Executed `install-governance.ps1` and `uninstall-governance.ps1` against isolated `%TEMP%\gov-p2-3-4-pkg-*` directories, verifying `Governance.lnk` target/working-directory/icon and credential preservation across uninstall.
- Executed real Windows single-instance coordination, concurrent double-click serialization, process identity verification, and Broker isolation tests in `launcher.test.js`.

## 14. Screenshots of Launched Governance Application

- Verified Owner Console Operational UI screenshot captured during live browser verification: `browser_evidence/45c9ee3c-967a-43da-9aa1-dc23555c3cf5/final_step_8.png`.

## 15. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified. Production installation was NOT executed automatically (`install-governance.ps1` was tested strictly in isolated `%TEMP%` directories).

## 16. Installation / Upgrade Instructions

- Run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File implementation\owner-console\packaging\install-governance.ps1` as the Windows user to install/upgrade into `%LOCALAPPDATA%\Governance\App` and create Desktop/Start Menu shortcuts.

## 17. Known Limitations

- `GovernanceLauncher.exe` is an entry-point wrapper requiring Node.js v20+ and Microsoft Edge Stable on the host; it does not bundle Node.js or Edge.
- Edge App Mode may hand off a new window to an existing Edge browser process, causing the spawned `msedge.exe` child PID to exit immediately while Edge continues displaying the app window.

## 18. Commit SHA & Push Verification

- Recorded after commit and push to `origin/main`.
