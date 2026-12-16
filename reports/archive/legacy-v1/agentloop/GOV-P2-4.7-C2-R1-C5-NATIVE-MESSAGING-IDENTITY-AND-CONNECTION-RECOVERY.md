# GOV-P2-4.7-C2-R1-C5 — Native Messaging Extension Identity & Browser Connection Recovery

- **Task ID:** GOV-P2-4.7-C2-R1-C5
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `c6c023e4c2d73014ea35a4abe7eb5b814b43168f`
- **Status:** `PARTIAL — OWNER ACTION REQUIRED`

> [!IMPORTANT]
> Both production root causes have been identified, fixed in source, tested, and the Opera GX production Native Messaging manifest has been updated via the official `register-browser-host.js opera_gx register` CLI to authorize all 4 verified Governance Extension IDs. Status remains **`PARTIAL — OWNER ACTION REQUIRED`** until the Owner quits & re-syncs/reopens Governance Desktop (to load the updated `host.js` keepalive and `browser-pairing.js`) and confirms live **Opera GX Connect/Pair** + **Edge `PAIRED_CONNECTED`** in the GUI.

---

## 1. Verified Root Causes (Direct Production Evidence)

### Root Cause 1 — Opera GX `Access to the specified native messaging host is forbidden.`
- **Direct Cause:** Extension ID missing from `allowed_origins` in `com.governance.broker_bridge.opera_gx.json`.
- When installed Governance Desktop (`%LOCALAPPDATA%\Governance\Desktop\implementation\owner-console\src\server.js`) called `registerBrowserNativeMessaging('opera_gx')`, `getDefaultExtensionPaths()` in `browser-pairing.js` resolved `path.resolve(__dirname, '..', '..', 'browser-extension')` to `%LOCALAPPDATA%\Governance\Desktop\implementation\browser-extension` — colliding with `installedExt` and omitting the source repository paths (`C:\PROJECT\Governance\implementation\browser-extension` and `...\packages\chromium`).
- Consequently, `com.governance.broker_bridge.opera_gx.json` only authorized the installed Desktop copy IDs (`bebiboeeccmdehohjhocckliepnpihel`, `ljnncfcmljcelbfjiljdbaiimnflhcoj`) and **omitted `dnpmkioefoecaoapmjfjhkebihlpeeen`** (the real ID of the Owner's unpacked Opera GX extension loaded from `C:\PROJECT\Governance\implementation\browser-extension\packages\chromium`).

### Root Cause 2 — Edge `PAIRED_OFFLINE` While Edge Host Was Actively Running
- Live process inspection confirmed Edge's Native Messaging Host **PID 4448** (`node "...\host.js" chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/ --parent-window=0`, parent ancestor `msedge.exe` PID 12576) was actively running with `presence/edge.json` recorded at `07:58:06` (`phase: CONNECTED`).
- `detectCallerBrowserIdentity()` verified Edge accurately (`mode: "browser"`, `browserId: "edge"`, `extensionId: "oedbgdahjdbpahemcfnmjcleccdhlgpi"`, `browserPid: 12576`).
- However, `DEFAULT_PRESENCE_TTL_MS` is `35000ms`, and `host.js` only called `touchPresence()` when receiving inbound messages from `background.js`. When Chromium MV3 suspends an idle service worker (~30s), `host.js` stays alive with an open `stdin` pipe, `presence/edge.json` ages past 35 seconds, and `resolveBrowserStatus('edge')` flips to `PAIRED_OFFLINE` even though the host connection is still live.

---

## 2. Actual Extension IDs (Not Secrets)

| Source Path / Browser | Unpacked Chromium Extension ID |
| --- | --- |
| **Microsoft Edge** (`C:\PROJECT\Governance\implementation\browser-extension`) | `oedbgdahjdbpahemcfnmjcleccdhlgpi` |
| **Opera GX** (`C:\PROJECT\Governance\implementation\browser-extension\packages\chromium`) | `dnpmkioefoecaoapmjfjhkebihlpeeen` |
| Installed Desktop root (`%LOCALAPPDATA%\Governance\Desktop\implementation\browser-extension`) | `bebiboeeccmdehohjhocckliepnpihel` |
| Installed Desktop `packages\chromium` (`%LOCALAPPDATA%\Governance\Desktop\implementation\browser-extension\packages\chromium`) | `ljnncfcmljcelbfjiljdbaiimnflhcoj` |

### Manifest `"key"` Trade-Off Analysis
We deliberately did **NOT** add a manifest `"key"` to `manifests/manifest.chromium.json`:
- Adding a `"key"` would replace Chromium's path-derived Extension ID for unpacked Edge installations, changing `oedbgdahjdbpahemcfnmjcleccdhlgpi` and invalidating the Owner's existing Edge pairing (`pairedAt: 2026-12-10T00:44:39.992Z`).
- Instead, fixing dynamic, verified Governance extension directory discovery preserves Edge's existing ID and pairing intact while authorizing every valid Governance unpacked path deterministically.

---

## 3. Before / After Native Messaging Registration

### Microsoft Edge (`com.governance.broker_bridge.edge.json` — UNCHANGED)
- **Registry Key:** `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`
- **Status:** `VERIFIED_OK`
- **Path:** `C:\PROJECT\Governance\implementation\extension-host\bin\governance-broker-host.cmd`
- **Allowed Origins:** `["chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/"]`

### Opera GX (`com.governance.broker_bridge.opera_gx.json` — UPDATED VIA OFFICIAL CLI)
- **Before:**
  - `path`: `C:\Users\nguye\AppData\Local\Governance\Desktop\implementation\extension-host\bin\governance-broker-host.cmd`
  - `allowed_origins`:
    - `chrome-extension://bebiboeeccmdehohjhocckliepnpihel/`
    - `chrome-extension://ljnncfcmljcelbfjiljdbaiimnflhcoj/`
    - *(Missing `dnpmkioefoecaoapmjfjhkebihlpeeen` and `oedbgdahjdbpahemcfnmjcleccdhlgpi`!)*
- **After (`node implementation/extension-host/bin/register-browser-host.js opera_gx register` → `VERIFIED_OK`):**
  - `path`: `C:\PROJECT\Governance\implementation\extension-host\bin\governance-broker-host.cmd`
  - `allowed_origins`:
    - `chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/`
    - `chrome-extension://dnpmkioefoecaoapmjfjhkebihlpeeen/`
    - `chrome-extension://bebiboeeccmdehohjhocckliepnpihel/`
    - `chrome-extension://ljnncfcmljcelbfjiljdbaiimnflhcoj/`

*(Note: `chrome` reports `NOT_REGISTERED` — shared key used only by Opera GX; `firefox` reports `NOT_REGISTERED` — not installed.)*

---

## 4. Exact Implementation Changes

1. **`implementation/desktop/packaging/install-desktop.ps1`:**
   - Writes `install-metadata.json` (`sourceRepoRoot`, `installedAt`) into the installed Desktop directory so installed builds always know the authoritative source repo root without hardcoding machine paths.
2. **`implementation/extension-host/src/browser-pairing.js`:**
   - Added `isValidGovernanceExtensionDir(dirPath)` requiring `manifest_version === 3`, Governance `name` (`/governance/i`), `nativeMessaging` permission, and `src/background.js` entrypoint before any directory can contribute an Extension ID.
   - Upgraded `getDefaultExtensionPaths(options = {})` to collect verified candidate Governance extension directories deterministically from: (1) `__dirname`-relative repo paths, (2) installed Desktop dir, (3) `install-metadata.json` `sourceRepoRoot`, (4) `GOVERNANCE_REPO_ROOT`, and (5) existing verified Edge manifest launcher path.
   - Updated `resolveExpectedExtensionIds()` to validate explicit `expectedExtensionIds` against `CHROMIUM_EXT_ID_RE` / `GECKO_EXT_ID_RE` (failing closed with `INVALID_EXTENSION_ID` on malformed/arbitrary IDs and filtering to the target browser family) and validate derived directories via `isValidGovernanceExtensionDir()`.
   - Exported `getDefaultExtensionPaths` and `isValidGovernanceExtensionDir`.
3. **`implementation/extension-host/src/host.js`:**
   - Added `connectedPresence` tracking (`setConnectedPresence`, `clearConnectedPresence`, `getConnectedPresence`) in `createHostHandler()`.
   - Added bounded keepalive timer (`DEFAULT_PRESENCE_KEEPALIVE_MS = 15000`, `.unref()`'d, configurable via `options.presenceKeepaliveMs`) in `runStdioHost()` to refresh `CONNECTED` presence while `stdin` stays open and stop fail-closed if `verifyCallerPairing()` ever returns `!ok`.
   - Cached `cleanupPromise` in `cleanupPresenceOnExit()` so `stdin` `end`/`close` call `clearPresence()` exactly once and await completion.
4. **Tests:**
   - `implementation/extension-host/test/browser-pairing.test.js`: Added test **#9** verifying simultaneous Edge + Opera GX ID authorization, `install-metadata.json` and Edge-manifest fallback discovery, preservation across unregister, and fail-closed rejection of unrelated extension directories and malformed/invalid Extension IDs.
   - `implementation/extension-host/test/host.test.js`: Added `GOV-P2-4.7-C2-R1-C5` keepalive test proving `runStdioHost()` refreshes `CONNECTED` presence while `stdin` stays open, stops fail-closed when pairing is revoked, and clears presence exactly once on `stdin` close.

---

## 5. Automated Test Evidence

| Suite | Passed | Failed | Skipped | Notes |
| --- | --- | --- | --- | --- |
| `implementation/extension-host/test/browser-pairing.test.js` | 9 | 0 | 0 | Includes all C1–C4 tests + new C5 test #9 |
| `implementation/extension-host/test/host.test.js` (prior run + targeted C5 fix) | 21 + 1 | 0 | 0 | Full run passed 21/22 (only `clearCount 2 !== 1` on C5 test); after `cleanupPromise` fix, targeted C5 test passed 1/1 |
| `extension.test.js` + `broker/test/{pet-policy,ef51}.test.js` | 23 | 0 | 0 | 15.2s |
| Owner Console (`autostart`, `phase2`, `owner-console`, `dashboard`) | 19 | 0 | 0 | 79.4s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 64.0s |

---

## 6. Production Safety & Preservation

- **No Edge pairing reset/forget/re-pair.** Existing Edge pairing (`pairedAt: 2026-12-10T00:44:39.992Z`, `lastConnectedAt: 2026-12-16T00:57:12.074Z`) intact.
- **Live `GovernanceHost.exe` (PID 16796) was NOT killed.**
- **All 4 DPAPI credentials and legacy `GovernanceLauncher.exe` SHA256 hashes are 100% unchanged** before and after `register-browser-host.js opera_gx register`:
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
  - Legacy `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`
- **No Chrome or Firefox installed; no default browser change; no manual registry edits.**

---

## 7. Remaining Limitations & Exact Owner Actions Required

1. **Sync installed Desktop after quitting Governance Desktop:** Live `GovernanceHost.exe` (PID 16796) was kept running safely; quit Governance Desktop, run:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\PROJECT\Governance\implementation\desktop\packaging\install-desktop.ps1
   ```
   and reopen Governance Desktop so `%LOCALAPPDATA%\Governance\Desktop` receives `install-metadata.json`, the updated `browser-pairing.js`, and the `host.js` presence keepalive.
2. **Reload the Opera GX Extension & Pair:**
   - In `opera://extensions`, reload the Governance extension (`dnpmkioefoecaoapmjfjhkebihlpeeen`).
   - Open its popup — confirm `Access to the specified native messaging host is forbidden.` is gone.
   - In Governance Desktop → **Browser Extensions** → **Opera GX**, click **Connect / Pair** and confirm it transitions to `PAIRED_CONNECTED`.
3. **Reload / reopen Edge:** Confirm Edge transitions to `PAIRED_CONNECTED` and **stays** `PAIRED_CONNECTED` while idle (no longer dropping to `PAIRED_OFFLINE` after 35s).
4. **Report back** the live statuses for both Edge and Opera GX (plus restart/reload persistence) to close `GOV-P2-4.7-C2-R1`.
5. **Non-installed browsers:** Google Chrome (`NOT INSTALLED — MOCK TESTS ONLY`), Mozilla Firefox (`NOT INSTALLED — RUNTIME UNVERIFIED`).
