# GOV-P2-4.7-C2-R1-C1 — Browser Runtime Compatibility & Rollback Correction

- **Task ID:** GOV-P2-4.7-C2-R1-C1
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `17b13a7f894f2dc508995c58c7ebff64d60f6408`
- **Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

---

## 1. Summary

This corrective task eliminates the hybrid Chromium/Firefox MV3 manifest, delivers clean browser-specific extension build targets (`packages/chromium` and `packages/firefox`), fixes cross-browser runtime messaging and cold-start Native Messaging timeout/stall defects discovered during real browser testing, hardens Chrome/Opera GX shared-key reference counting with a rollback ledger (`registration-state.json` + `rollbackC2R1Registrations()`), recovers stale orphaned `.pairings.lock` files safely, and verifies real runtime behavior on the two installed browsers on this Windows host (**Microsoft Edge** and **Opera GX**).

No fabricated runtime evidence is claimed for browsers not installed on this machine (**Google Chrome** and **Mozilla Firefox** are explicitly `installed: false` and covered by automated compatibility tests only).

---

## 2. Browser Compatibility Matrix

| Browser | Adapter implemented | Manifest validated | Automated tests | Native Messaging registered | Browser installed | Pairing verified | Reconnect verified | Production-ready status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Microsoft Edge** (`msedge.exe 158.0.4370.61`) | Yes | Yes (`packages/chromium`, root `manifest.json` pure Chromium MV3) | Yes (`extension`, `browser-pairing`, `live-browser-runtime`) | Yes (`VERIFIED_OK`, `oedbgdahjdbpahemcfnmjcleccdhlgpi`) | Yes | Yes (live isolated runtime) | Yes (browser restart, extension reload, temporary host failure recovery) | **VERIFIED — Installed Runtime** |
| **Opera GX** (`opera.exe 140.0.6074.73`) | Yes | Yes (`packages/chromium` pure Chromium MV3) | Yes (`extension`, `browser-pairing`, `live-browser-runtime`) | No (`NOT_REGISTERED` in production; tested in isolated live run and restored) | Yes | Yes (live isolated runtime) | Yes (browser restart, extension reload, temporary host failure recovery) | **EXPERIMENTAL / READY FOR OPT-IN** (verified in isolated live runtime; not registered in production) |
| **Google Chrome** | Yes | Yes (`packages/chromium` pure Chromium MV3) | Yes (`extension`, `browser-pairing` incl. shared-key isolation) | No (`NOT_REGISTERED`) | No (`installed: false`) | Automated only (not live-verified) | Automated only (not live-verified) | **PENDING INSTALLED RUNTIME VERIFICATION** |
| **Mozilla Firefox** | Yes | Yes (`packages/firefox` pure Firefox MV3) | Yes (`extension`, `browser-pairing` incl. argv/metadata) | No (`NOT_REGISTERED`) | No (`installed: false`) | Automated only (not live-verified) | Automated only (not live-verified) | **PENDING INSTALLED RUNTIME VERIFICATION + SIGNED `.xpi` FOR RELEASE PERSISTENCE** |

---

## 3. Browser-Specific MV3 Builds

Eliminated the previous hybrid `manifest.json` that declared both `background.service_worker` and `background.scripts`.

- **`implementation/browser-extension/manifests/manifest.chromium.json`** (Edge, Chrome, Opera GX):
  - `background.service_worker: "src/background.js"`, `background.type: "module"`.
  - No `background.scripts`, no `browser_specific_settings`.
- **`implementation/browser-extension/manifests/manifest.firefox.json`** (Firefox):
  - `background.scripts: ["src/background.js"]`, `background.type: "module"`.
  - `browser_specific_settings.gecko.id: "governance-bridge@governance.local"`, `strict_min_version: "121.0"`.
  - No `background.service_worker`.
- **`implementation/browser-extension/bin/build-extension.mjs`**:
  - Builds synchronized `packages/chromium/` and `packages/firefox/` packages sharing `src/` application logic (`SHARED_SOURCE_FILES`).
  - Syncs root `implementation/browser-extension/manifest.json` to pure Chromium MV3 so the existing unpacked Edge installation retains its deterministic ID (`oedbgdahjdbpahemcfnmjcleccdhlgpi`) with zero manifest warnings.
  - Exports `validateManifestObject`, `validateBrowserExtensionPackage`, and `buildBrowserExtensionPackages`.

### Cross-Browser Runtime Fixes (`src/background.js` & `src/popup.js`)

1. Increased `DEFAULT_REQUEST_TIMEOUT_MS` from `5000` to `15000` to accommodate cold-start Windows PowerShell CIM + DPAPI initialization (observed ~5.6s on first spawn).
2. Moved `scheduleHeartbeat()` into `finally {}` inside `runSyncPairingAndHealth()` to eliminate a permanent polling/reconnect stall after a single `REQUEST_TIMEOUT` while `port !== null`.
3. Updated `handlePortDisconnect()` to inspect `runtimeApi?.lastError?.message || getRuntimeApi()?.lastError?.message || disconnectedPort?.error?.message || null` (supporting both Chromium `chrome.runtime.lastError` and Firefox `port.error`).
4. Extracted and exported `attachRuntimeListeners(controller, env)` supporting both Firefox Promise-returning `browser.runtime.onMessage` and Chromium callback `chrome.runtime.onMessage` (`sendResponse` + `return true`).
5. Updated `src/popup.js` with `createDefaultSendMessage(env)` for dual Chromium/Firefox messaging.

---

## 4. Firefox Release Requirements

Documented in `BROWSER_ADAPTERS.firefox` metadata and enforced by manifest validation:

- **MV3 Manifest:** Uses `background.scripts: ["src/background.js"]` with `type: "module"` (ES module background event page, supported in Firefox 112+; pinned `strict_min_version: "121.0"`).
- **Native Messaging Registration:** `HKCU\Software\Mozilla\NativeMessagingHosts\com.governance.broker_bridge`, manifest `allowed_extensions: ["governance-bridge@governance.local"]`.
- **Argv Parsing:** Firefox invokes native hosts with `[manifestJsonPath, geckoId]`. `parseCallerOriginArg()` in `browser-pairing.js` now skips file paths (containing `\`, `/`, or `.json`).
- **Release Persistence Limitation:** Standard Firefox Release requires a **signed `.xpi`** for permanent extension installation across restarts (`requiresSignedPackageForReleasePersistence: true`, `temporaryUnpackedSurvivesRestart: false`). Unpacked add-ons loaded via `about:debugging#/runtime/this-firefox` are temporary and do not survive browser restarts.

---

## 5. Registration, Shared-Key Coexistence, Stale Lock Recovery & C2-R1 → C2 Rollback

Updated `implementation/extension-host/src/browser-pairing.js` and `implementation/extension-host/bin/register-browser-host.js`:

- Added `GOVERNANCE_MANIFEST_DIR` and `GOVERNANCE_PAIRING_DIR` environment overrides for isolated testing.
- Expanded `getDefaultExtensionPaths()` to include root `browser-extension`, `browser-extension/packages/chromium`, and their `%LOCALAPPDATA%\Governance\Desktop\...` equivalents.
- Fixed `inspectBrowserNativeMessaging('chrome')` so an Opera-GX-only shared key (`com.governance.broker_bridge.opera_gx.json`) reports `NOT_REGISTERED` for Chrome instead of falsely reporting `VERIFIED_OK`; hardened `inspectBrowserNativeMessaging('opera_gx')` to verify secondary/shared keys.
- Added `<manifestDir>/registration-state.json` ledger tracking `preExisting` keys prior to C2-R1 modification and `c2r1Registrations`; `syncChromiumSharedChromeKey()` restores a pre-existing non-C2-R1 value when both Chrome and Opera GX are unregistered.
- Added `rollbackC2R1Registrations(options)` and CLI command `node register-browser-host.js c2r1 rollback` removing only C2-R1 `chrome`/`opera_gx`/`firefox` registrations, manifests, and non-Edge pairings while preserving existing Edge registration, Edge pairing, and unrelated `NativeMessagingHosts\*` keys.
- Increased `detectCallerBrowserIdentity` ancestor `maxHops` from `5` to `8`.
- Hardened `acquirePairingLock()` to write `{ pid, createdAtMs }` and auto-recover stale dead-PID or 0-byte orphaned locks (recovered the orphaned 0-byte `%LOCALAPPDATA%\Governance\pairings\.pairings.lock` from an earlier terminated session).

---

## 6. Live Runtime Verification Evidence (`live-browser-runtime.test.js`)

Executed against real installed **Microsoft Edge (`158.0.4370.61`)** and **Opera GX (`140.0.6074.73`)** using isolated temp profiles, isolated DPAPI credentials (`LOCALAPPDATA=<tmp>`), isolated Broker, isolated pairing/manifest directories, and snapshotted/restored HKCU registry keys.

### Issues Identified & Resolved in Test Harness

1. `host-wrapper.cmd` previously appended stderr with `2>> "${hostErrLog}"`, causing Windows `cmd.exe` exclusive-lock failures on the second concurrent Native Host process (`Error when communicating with the native messaging host.`). Removed `2>>` lock contention and added `2>nul` on invocation log append.
2. `host-wrapper.cmd` previously set `BROKER_CREDENTIAL_DIR`, which `dpapi.js` ignores (it reads `%LOCALAPPDATA%\Governance\credentials`), causing the isolated Broker to reject production credentials with `401 UNAUTHORIZED`. Switched `createIsolatedCredentials()` to call `provisionRoleCredential()` + `readAndDecryptRoleFile()` under `<tmp>\Governance\credentials` and set `LOCALAPPDATA=<tmp>` inside `host-wrapper.cmd`.
3. Raised CDP `send()` timeout from `10000ms` to `20000ms` (matching the `15000ms` cold-start Native Host timeout), raised `auto-pairing completion` poll window to `30000ms / 500ms`, wrapped `fs.rmSync` in `try/catch` with `maxRetries: 5, retryDelay: 300` so Windows browser file-handle release timing cannot mask test errors, and checked `statusRestored.data.pairingState === PAIRED_CONNECTED` directly from the live host response before the short-lived query port disconnects.

### Observed Results

Both **Microsoft Edge** and **Opera GX** passed all steps end-to-end:

1. Extension package loaded via CDP `Extensions.loadUnpacked` with zero manifest errors and MV3 service worker started.
2. First-time Owner-approved pairing completed with real OS ancestor browser verification (`UNPAIRED -> PAIRING_PENDING -> PAIRED_CONNECTED`) and DPAPI persistence.
3. Browser close transitioned to `PAIRED_OFFLINE`; browser restart automatically reconnected to `PAIRED_CONNECTED` without re-pairing.
4. Extension reload (`Extensions.uninstall` + `Extensions.loadUnpacked`) automatically reconnected to `PAIRED_CONNECTED`.
5. Temporary Host failure (`fail-once.flag`) recovered automatically via backoff to `PAIRED_CONNECTED`.
6. Tab-opened `popup.html` sender rejected (`External or tab senders are forbidden`).
7. PET OFF (`setPetPolicy(false)`) left Extension `tasks.list` succeeding and pairing `PAIRED_CONNECTED`.
8. Extension OFF (`setExtensionPolicy(false)`) enforced `EXTENSION_DISABLED` on `tasks.list` while pairing remained `PAIRED_CONNECTED`.
9. Re-enabling Extension restored `tasks.list` immediately without re-pairing (`pairingState: PAIRED_CONNECTED`).

*(Note: A non-fatal Windows `rmSync` EPERM cleanup warning was logged for the temp profile directory after browser close; `Get-CimInstance Win32_Process` verified zero stray `msedge.exe`/`opera.exe` processes referencing `gov-live-browser-` remain.)*

---

## 7. Automated Test Results

All suites passed with **0 failed, 0 skipped**:

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/browser-extension/test/extension.test.js` | 13 | 0 | 0 | 15.2s |
| `implementation/extension-host/test/browser-pairing.test.js` | 5 | 0 | 0 | 1.8s |
| `implementation/extension-host/test/host.test.js` | 21 | 0 | 0 | 155.1s |
| `implementation/extension-host/test/live-browser-runtime.test.js` (Edge + Opera GX) | 1 | 0 | 0 | 304.9s |
| `implementation/broker/test/pet-policy.test.js` + `ef51.test.js` | 10 | 0 | 0 | 4.3s |
| `implementation/owner-console/test/probes.test.js` | 11 | 0 | 0 | 190.1s |
| `implementation/owner-console/test/{autostart,phase2,owner-console,dashboard}.test.js` | 19 | 0 | 0 | 74.7s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 62.0s |
| **Total** | **90** | **0** | **0** | — |

---

## 8. Deployment & Production-Safety Verification

- Ran `implementation/desktop/packaging/install-desktop.ps1` → `Installed Governance Desktop to C:\Users\nguye\AppData\Local\Governance\Desktop`.
- Recovered stale orphaned `.pairings.lock` in `%LOCALAPPDATA%\Governance\pairings` via `createBrowserPairingStore().listBrowsersStatus()`.
- `node implementation/extension-host/bin/register-browser-host.js all status`:
  - `edge`: `installed: true`, `VERIFIED_OK`, `PAIRED_OFFLINE` (`pairedAt: 2026-12-10T00:44:39.992Z`).
  - `opera_gx`: `installed: true`, `NOT_REGISTERED`, `UNPAIRED`.
  - `chrome`: `installed: false`, `NOT_REGISTERED`, `UNPAIRED`.
  - `firefox`: `installed: false`, `NOT_REGISTERED`, `UNPAIRED`.

### SHA256 Parity (Installed vs Repository Build Artifacts)

- `packages/chromium/manifest.json`: **MATCH** (`D732F1203777E45A2573125473DAA15FCCA4A5E111F304BB659AD166387195ED`)
- `packages/firefox/manifest.json`: **MATCH** (`41259231DC525B1969C0069EFC67AA6718060857C266224576DE3807E8FB1990`)
- `GovernanceHost.exe`: **MATCH** (`D8B513A71045A76EDFAF6727AD2800ACC97E24B32E476C3B7B528ABEC0FFE3EE`)
- `GovernanceConsole.exe`: **MATCH** (`E21D328B57B328BC35AE2A6AC0EB8B52188B681C7CC6DFDB550C63AEFF17F5DB`)

### Production Credentials & Legacy Launcher (Unchanged Before/After Install)

- `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF` (**UNCHANGED**)
- `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0` (**UNCHANGED**)
- `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321` (**UNCHANGED**)
- `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45` (**UNCHANGED**)
- Legacy `%LOCALAPPDATA%\Governance\App\GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04` (**UNCHANGED**)
- Stray test browser processes (`msedge.exe` / `opera.exe` matching `gov-live-browser-`): **NONE**

---

## 9. Limitations & Next Steps

1. **Google Chrome** and **Mozilla Firefox** are not installed on this Windows host; live runtime verification remains pending on a host where they are installed.
2. **Mozilla Firefox Release** requires a signed `.xpi` package for permanent installation across restarts; temporary add-ons loaded via `about:debugging` are non-persistent.
3. **Opera GX** passed full isolated live runtime verification here, and remains unregistered (`NOT_REGISTERED`) in production until the Owner opts in.
4. This report is submitted as `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`. Do not self-approve.
