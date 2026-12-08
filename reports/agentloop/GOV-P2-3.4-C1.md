# GOV-P2-3.4-C1 — Windows GUI Launcher Startup Handshake & Runtime Verification

## 1. Root Cause

- `GovernanceLauncher.cs` previously called `proc.StandardError.ReadToEnd()`, `proc.StandardOutput.ReadToEnd()`, and `proc.WaitForExit(30000)` synchronously. Because the Node.js coordinator (`launch-owner-console.js`) retains a `ChildProcess` handle to `server.js` while running, `ReadToEnd()` and `WaitForExit()` blocked indefinitely until the 30s timeout or forced coordinator exit.

## 2. Startup Handshake Protocol

- `launch-owner-console.js` emits **exactly once** to `stdout` after backend readiness, Named Pipe bootstrap retrieval, Edge App Mode launch, bootstrap dialog launch, and `.launcher.lock` recording all succeed:
  `GOVERNANCE_LAUNCHER_READY {"ok":true,"pid":<coordinatorPid>,"mode":"launched_new|focused_existing","url":"http://127.0.0.1:<port>","browserMode":"...","serverPid":<serverPid>}`
- Zero credentials or bootstrap codes are included in the signal.
- Ordinary diagnostic output is ignored; `GovernanceLauncher.cs` validates `GOVERNANCE_LAUNCHER_READY ` prefix, JSON object braces, `"ok":true`, and integer `"pid" > 0`.

## 3. Before / After C# Process Behavior

- **Before:** Synchronous `ReadToEnd()` + `WaitForExit(30000)` blocked on the long-running coordinator.
- **After:** `GovernanceLauncher.cs` uses asynchronous `OutputDataReceived` / `ErrorDataReceived` (`BeginOutputReadLine()` / `BeginErrorReadLine()` with `MaxStderrChars = 4096` and closed `StandardInput`), waits on `ManualResetEvent` up to `GOVERNANCE_LAUNCHER_STARTUP_TIMEOUT_MS` (default `30000` ms) for `GOVERNANCE_LAUNCHER_READY`, detaches async readers on success, and exits `0` immediately while the Node.js coordinator and `server.js` backend stay alive. Early exits and timeouts report sanitized actionable errors.

## 4. Process Ownership Verification (`C1-03`)

- `isVerifiedServerProcess()` in `implementation/owner-console/bin/launch-owner-console.js` now requires:
  1. `FOUND` inspection status.
  2. Exact `serverPid` match.
  3. Expected Node executable `name` (`node.exe`).
  4. Expected Node `executablePath` (`serverExecutablePath` stored in `.launcher.lock` / `ownership.nodeExecutable`).
  5. Exact `server.js` script path in `commandLine`.
  6. `CurrentUser` SID match.
  7. Valid `CreationDate` and PID-reuse check (`CreationDate <= startedAt + 5000`).

## 5. Actual EXE Runtime & Windows Process Inspection Evidence (`C1-04`)

- Executed the compiled `GovernanceLauncher.exe` in an isolated temporary installation directory (`%TEMP%\gov-p2-3-4-c1-*`) with isolated ports and runtime directory (`GOVERNANCE_TEST_INSTRUMENT_PATH` instrumenting Edge launch & dialog calls without popping modal windows or touching real Edge):
  - `GovernanceLauncher.exe` exited `0` well within startup timeout.
  - `inspectWindowsProcess()` confirmed both `launcherPid` (`node.exe` coordinator) and `serverPid` (`node.exe` `server.js`) remained `FOUND` and alive after `GovernanceLauncher.exe` exited.
  - Edge App Mode launch was attempted with clean `http://127.0.0.1:<port>` and bootstrap dialog was launched.
  - Owner Console `/` returned `200`, `/api/broker/status` returned `401` (unauthenticated), and isolated Broker `/health` remained `200`.
  - Note: Edge UI launch was instrumented in `C1-04` rather than opening a live Edge window; live Edge UI rendering was separately verified in `GOV-P2-3.3` (`final_step_8.png`).
  - Also verified `GovernanceLauncher.exe` rejects malformed `GOVERNANCE_LAUNCHER_READY {"ok":false}`, enforces startup timeout (`300 ms`), and handles 200x512B stdout/stderr flood without deadlocking.

## 6. Changed-File Inventory

- `implementation/owner-console/packaging/GovernanceLauncher.cs`
- `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (rebuilt)
- `implementation/owner-console/bin/launch-owner-console.js`
- `implementation/owner-console/test/launcher.test.js`
- `reports/agentloop/GOV-P2-3.4-C1.md`

## 7. Exact Test Commands & Exit Codes

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js` -> **Exit `0`**, **14/14 PASS** (`0` fail, `0` skipped, `91254.4002 ms`)
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> **Exit `0`**, **10/10 PASS** (`0` fail, `0` skipped, `169.607 ms`)
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> **Exit `0`**, **7/7 PASS** (`0` fail, `0` skipped, `1851.3998 ms`)
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> **Exit `0`**, **31/31 PASS** (`0` fail, `0` skipped)
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> **Exit `0`**, **19/19 PASS** (`0` fail, `0` skipped, `78653.9221 ms`)

## 8. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified.

## 9. Known Limitations

- `GovernanceLauncher.exe` requires Node.js `v20+` and Microsoft Edge Stable installed on the host.
- Automated `C1-04` EXE test uses `GOVERNANCE_TEST_INSTRUMENT_PATH` to record Edge App Mode & WinForms dialog launches without opening modal desktop windows during CI execution.
