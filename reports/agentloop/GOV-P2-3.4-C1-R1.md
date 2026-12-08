# GOV-P2-3.4-C1-R1 — Startup Timeout Cancellation & Handshake Identity Verification

## 1. Task Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline Commit SHA

- Baseline `origin/main` HEAD: `588fe6a6eb0cc32db1c4b325cf1f9f4dd6dd5b0e` (`GOV-P2-3.4-C1`)

## 3. Defects Corrected

1. **`C1-R1-01` — Controlled Bounded Startup Timeout Cancellation:**
   - **Before:** When `GovernanceLauncher.cs` timed out waiting for `GOVERNANCE_LAUNCHER_READY`, it returned an error while leaving the spawned Node.js coordinator running uncontrolled.
   - **After:**
     - On startup timeout, `GovernanceLauncher.cs` writes `GOVERNANCE_LAUNCHER_CANCEL\n` to `proc.StandardInput` (flush + close) and waits up to `GOVERNANCE_LAUNCHER_CANCEL_TIMEOUT_MS` (default `5000` ms) for the exact coordinator `proc` to exit (falling back to `proc.Kill()` on `proc.Id` only if unresponsive, and failing closed reporting the remaining `PID` if exit cannot be verified — never using `taskkill /IM node.exe`).
     - `launch-owner-console.js` listens for `GOVERNANCE_LAUNCHER_CANCEL` on `process.stdin` during startup (using `AbortController`), aborts pending startup stages, terminates ONLY the `serverProc` spawned by this attempt (`cleanupSpawnedServerOnAbort`), removes `.launcher.lock` ONLY if `lock.serverPid === serverProc.pid && lock.launcherPid === process.pid`, and exits non-zero.
     - Normal success (`readyReceived == true`) closes `StandardInput` (EOF without cancel) and exits `0` immediately while coordinator and `server.js` stay alive.
2. **`C1-R1-02` — Strict Handshake Identity:**
   - **Before:** `IsValidReadyJson` used regex checks and did not verify `pid === proc.Id` or reject duplicate keys / trailing garbage.
   - **After:** Added `StrictJsonParser` in `GovernanceLauncher.cs` enforcing a single JSON object with zero trailing characters, rejecting duplicate keys, requiring `ok` to be boolean `true`, requiring `pid` to be an exact integer `long > 0` equal to `proc.Id`, and rejecting any signal arriving after `exitedEarly` or `proc.HasExited`.

## 4. Changed-File Inventory

- `implementation/owner-console/packaging/GovernanceLauncher.cs`
- `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (rebuilt)
- `implementation/owner-console/bin/launch-owner-console.js`
- `implementation/owner-console/test/launcher.test.js`
- `reports/agentloop/GOV-P2-3.4-C1-R1.md`

## 5. Runtime, Process Identity & Cleanup Evidence

- Executed the actual compiled `GovernanceLauncher.exe` on Windows (`GOV-P2-3.4-C1-R1`):
  - **Strict Handshake Identity (`C1-R1-02`):** Rejected wrong PID (`9999999`), duplicate `pid` keys, string `"ok":"true"`, string `"pid":"123"`, fractional `"pid":12.5`, trailing content, and malformed JSON.
  - **Pre-Spawn Timeout Cancellation (`C1-R1-03` Stage 1):** Coordinator hanging 60s before backend spawn was cancelled within timeout + bounded cleanup; `inspectWindowsProcess(prePid)` confirmed `NOT_FOUND`.
  - **Post-Spawn Timeout Cancellation (`C1-R1-03` Stage 2):** Real `launchOwnerConsole` spawned real `server.js` and hung in `openBrowser`; `GovernanceLauncher.exe` timed out and cancelled coordinator; `inspectWindowsProcess()` confirmed BOTH `coordPid` and `serverPid` were `NOT_FOUND`; `.launcher.lock` did not remain; no delayed Owner Console started on `consolePort`; while an **unrelated Node.js process** (`FOUND`), an **existing Owner Console** (`FOUND`, HTTP `200`), and the **isolated Broker** (`/health` HTTP `200`) all remained alive and untouched.

## 6. Exact Test Commands & Exit Codes

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js` -> **Exit `0`**, **15/15 PASS** (`0` fail, `0` skipped, `102922.9135 ms`)
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> **Exit `0`**, **19/19 PASS** (`0` fail, `0` skipped)
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> **Exit `0`**, **10/10 PASS** (`0` fail, `0` skipped)
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> **Exit `0`**, **7/7 PASS** (`0` fail, `0` skipped, `2391.4834 ms`)
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> **Exit `0`**, **31/31 PASS** (`0` fail, `0` skipped)

## 7. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified.
