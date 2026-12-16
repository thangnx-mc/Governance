# GOV-P2-4.1 — Launcher-Mediated One-Click Owner Authentication

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Baseline:** `e07ececd3f846ae9b5a583761a7b0b16b0348e6f`  
**Scope:** Authentication & Launcher-mediated session establishment only (no Auto-start All, no MCP/Extension lifecycle controls, no `Quit Governance`).

---

## 1. Summary of Changes

### 1.1 Protected Named Pipe Unlock Arming (`implementation/owner-console/src/auth.js`)
- Added `DEFAULT_LAUNCH_ARM_TTL_MS = 15 * 1000` (15 seconds, configurable via `options.launchArmTtlMs`).
- Added `armLaunchUnlock()` (rate-limited via `maxPipeIssuances`) and `consumeLaunchArm()` (rate-limited via `rateLimitMax`, atomic single-use clearing `activeLaunchArm = null` prior to expiry check and session creation).
- Added strict pipe command validation `handlePipeCommand(rawLine)` supporting `{ action: "arm_launch_unlock" }` and `{ action: "issue_bootstrap" }`, rejecting malformed JSON (`INVALID_PIPE_COMMAND`) and unknown actions (`UNKNOWN_PIPE_ACTION`) without arming unlock.
- Updated `startWindowsHardenedPipe()` (`PipeOptions.Asynchronous` with overlapped `ReadAsync` bounded command-wait window `DEFAULT_PIPE_COMMAND_WAIT_MS = 750` ms, configurable/clamped `100..2500` ms) and the legacy/test Node pipe server so both `arm_launch_unlock` commands and legacy `readBootstrapFromPipe()` clients work over the same `CurrentUser` + `S-1-5-18` ACL-hardened Named Pipe.

### 1.2 Launcher Exchange Endpoint (`implementation/owner-console/src/server.js`)
- Added `POST /api/auth/launcher-exchange` with strict enforcement:
  - `POST` method only (`405` otherwise).
  - Query string rejection (`400`).
  - `Host` and `Origin` validation (`403`).
  - `Sec-Fetch-Site: same-origin` validation (`403` when missing or mismatched).
  - `application/json` body validation via `readJsonBody(req)` (`415`/`400`).
  - Atomic single-use arm consumption via `auth.consumeLaunchArm()`, issuing `HttpOnly; SameSite=Strict; Path=/` `gov_session` cookie + in-response `csrfToken` (`200`), or `401` when missing/expired/replayed, or `429` when rate-limited.
- Preserved `POST /api/auth/bootstrap` intact as manual recovery fallback.

### 1.3 Browser Auto-Exchange (`implementation/owner-console/public/app.js`)
- Updated `initSession()` so when `GET /api/session` returns `401`, it immediately calls `POST /api/auth/launcher-exchange` (`credentials: 'same-origin'`, `content-type: application/json`, `{}`) without displaying a red error banner.
- Stores `csrfToken` in memory only (no `localStorage`/`sessionStorage`), activates the authenticated Dashboard UI, and refreshes the active view on `200`.
- Silently keeps `#auth-panel` visible for manual `#bootstrap-form` recovery fallback if `POST /api/auth/launcher-exchange` returns non-200.

### 1.4 Launcher Coordinator (`implementation/owner-console/bin/launch-owner-console.js`)
- Added `armLaunchUnlockOnPipe(pipePath, timeoutMs)` to send `{"action":"arm_launch_unlock"}\n` over the Named Pipe.
- Updated `launchOwnerConsole()` normal startup (`manualBootstrapDialog !== true`) to arm unlock via `armLaunchUnlockOnPipe(info.pipePath)` before opening Edge App Mode (`openBrowser`), without launching the WinForms bootstrap dialog.
- When `existing.active` and `!focused`, re-arms launch unlock on `existing.lock.pipePath` before opening a new Edge App Mode window.
- Retained `manualBootstrapDialog: true` fallback path and preserved Owner Console backend/coordinator lifetime after Edge App Mode closes.

### 1.5 Future `Quit Governance` Integration Point
- Closing Edge App Mode leaves the Owner Console backend (`server.js`) and coordinator (`launch-owner-console.js`) alive and does not stop Broker or background components.
- The future `Quit Governance` operation will integrate via an explicit authenticated Owner action (e.g. `POST /api/console/quit` -> `shutdownLauncherOwnedResources`) that terminates Owner Console + UI without calling `supervisor.stopBrokerProcess()`.

---

## 2. Verification Results

All 7 repository regression suites passed on Windows (`0` failures, `0` skipped):
- `implementation/owner-console/test/owner-console.test.js` + `implementation/owner-console/test/launcher.test.js`: **18/18 PASS** (`--test-concurrency=1`, including compiled `GovernanceLauncher.exe` handshake + `POST /api/auth/launcher-exchange`, delayed `250ms` Named Pipe command recognition, `arm_launch_unlock` failure -> `readBootstrapFromPipe` fallback, existing-instance re-launch fallback, post-launch `POST /api/auth/request-bootstrap-dialog` recovery, `GOV-P2-4.1-C1-R1` early request before `openBrowser()` returns, fail-closed dual failure cleanup `NOT_FOUND`, and `GOV-P2-4.1-CLEANUP`).
- `implementation/owner-console/test/lifecycle.test.js`: **PASS**
- `implementation/edge-host/test/host.test.js`: **PASS**
- `implementation/edge-extension/test/extension.test.js`: **PASS**
- `implementation/broker/test/ef51.test.js`: **PASS**
- `implementation/broker/test/phase1.test.js`: **PASS** (31/31 P1 & EF assertions PASS).
  *(Sequential batch of `lifecycle.test.js` + `host.test.js` + `extension.test.js` + `ef51.test.js` + `phase1.test.js`: **13/13 PASS**, `0` failed, `0` skipped.)*

### Production Safety Verification
- `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` untouched (`556` bytes, `12/8/2026 2:51:28 PM`).
- `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` untouched.
- Zero processes listening on port `5762` after test completion.

---

## 3. GOV-P2-4.1-C1 Corrective Summary (Baseline `a1ffe77fdc31e56710fe2c72e26010a0601507e8`)

1. **Operational Manual Bootstrap Fallback (`launch-owner-console.js`, `server.js`, `index.html`, `app.js`):**
   - If `armLaunchUnlockOnPipe()` fails on `launched_new` or `existing.active && !focused`, the launcher falls back to `readBootstrapFromPipe()`, opens Edge App Mode, and launches `showDialog(boot.code, url)` without killing a usable backend. If both fail on `launched_new`, it fails closed and cleans up (`NOT_FOUND`).
   - Added `POST /api/auth/request-bootstrap-dialog` (exact `Host`, `Origin`, `Sec-Fetch-Site: same-origin`, `application/json`, `2000ms` rate limit, zero secrets in HTTP response) wired to `#request-bootstrap-btn` in `#auth-panel` and `serverProc.stdout` in `launch-owner-console.js` so post-launch exchange failures still let the Owner obtain a local Bootstrap code dialog.
2. **Named Pipe Command Reliability (`auth.js`):**
   - Replaced the earlier `80ms` command-peek heuristic with `DEFAULT_PIPE_COMMAND_WAIT_MS = 750` ms (clamped `100..2500` ms) in `startWindowsHardenedPipe()` and `startBootstrapPipe()`, preserving `CurrentUser` + `S-1-5-18` ACL, strict `handlePipeCommand()` validation, and legacy `readBootstrapFromPipe()` compatibility.

---

## 4. GOV-P2-4.1-C1-R1 Corrective Summary (Baseline `41a65ffa72468bc6a9fa60b7d90b0ffb985b2336`)

1. **Pre-Edge `serverProc.stdout` Listener Registration (`launch-owner-console.js`):**
   - Registered the `GOVERNANCE_REQUEST_BOOTSTRAP_DIALOG` `serverProc.stdout` listener immediately after backend readiness (`info` resolved) and before `armLaunchUnlockOnPipe()`, `readBootstrapFromPipe()`, or `openBrowser()` is invoked, retaining the `dialogRequestInFlight` single-flight guard and delivering codes exclusively over the Named Pipe.
2. **Race Regression Test (`launcher.test.js`):**
   - Added `GOV-P2-4.1-C1-R1`, issuing `POST /api/auth/request-bootstrap-dialog` inside `openBrowser()` before `openBrowser()` returns and verifying `readBootstrapFromPipe()` and `showDialog()` execute once, `/api/auth/bootstrap` succeeds with the issued code, no duplicate dialog launches, and unrelated processes remain `FOUND`.
