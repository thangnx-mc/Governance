# GOV-P2-4.7-C2-R1 — Persistent Browser Pairing & Multi-Browser Integration

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Phase:** P2 — Component Integration (`GOV-P2-4.7-C2-R1`)  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline:** `f042f6cea483d648acdc3ee7930656f486a0270d`  
**Runtime Target:** `.NET 10 LTS` (`net10.0-windows`, WPF) + Node.js `v24.16.0`

---

## 1. Executive Summary

GOV-P2-4.7-C2-R1 removes the Edge-only assumption and adds **multi-browser integration** (Microsoft Edge, Google Chrome, Opera GX, and Mozilla Firefox) with **one-time Owner-approved pairing**, **DPAPI-persisted trust**, and **automatic reconnection** across browser, Governance Desktop, and OS restarts, while preserving all C2 security boundaries and independent `pet`/`extension` policies.

---

## 2. Browser Compatibility Matrix

| Browser | Extension API / Manifest Compatibility | Extension ID / Origin Requirement | Native Messaging Registration (Windows HKCU) | Host Manifest Format & Path | Update / Reinstall / Limitations & Verification |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Microsoft Edge** | MV3 (`background.service_worker` + `type: "module"`, `nativeMessaging` permission) | Deterministic unpacked ID from canonical `realpathSync.native(dir)` (`chrome-extension://<32-char>/`), e.g. `oedbgdahjdbpahemcfnmjcleccdhlgpi` | `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` | `%LOCALAPPDATA%\Governance\native-messaging\com.governance.broker_bridge.edge.json` (`allowed_origins`) | **Installed & Verified on Host** (`msedge.exe`, `VERIFIED_OK`). Re-registering/repairing restores manifest without re-pairing if Extension ID matches. |
| **Opera GX** | MV3 Chromium (`service_worker`, `nativeMessaging`) | Deterministic unpacked ID (`chrome-extension://<32-char>/`) | Empirically verified in `opera_browser.dll` (`140.0.6074.73`): `HKCU\Software\Chromium\NativeMessagingHosts\com.governance.broker_bridge`, `HKCU\Software\Opera Software\Opera GX Stable\NativeMessagingHosts\com.governance.broker_bridge`, plus coordinated `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` | `%LOCALAPPDATA%\Governance\native-messaging\com.governance.broker_bridge.opera_gx.json` (`allowed_origins`), or `chromium-shared.json` when coexisting with Chrome | **Installed & Detected on Host** (`opera.exe`, ready for one-click `Connect`). Unregistering Opera GX preserves Chrome registration and vice versa. |
| **Google Chrome** | MV3 (`background.service_worker` + `type: "module"`, `nativeMessaging`) | Deterministic unpacked ID (`chrome-extension://<32-char>/`) | `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` (ref-counted coexistence with Opera GX via `chromium-shared.json`) | `%LOCALAPPDATA%\Governance\native-messaging\com.governance.broker_bridge.chrome.json` (`allowed_origins`) | **Not Installed on Host** (`installed: false`). Full adapter, shared-key coexistence, and automated tests verified. |
| **Mozilla Firefox** | MV3 cross-browser (`background.scripts` event page + `browser_specific_settings.gecko.id`, `browser.runtime`) | Explicit Gecko ID `governance-bridge@governance.local` (`allowed_extensions`) | `HKCU\Software\Mozilla\NativeMessagingHosts\com.governance.broker_bridge` | `%LOCALAPPDATA%\Governance\native-messaging\com.governance.broker_bridge.firefox.json` (`allowed_extensions` — no `allowed_origins`) | **Not Installed on Host** (`installed: false`). **Limitation**: standard Firefox release loads unsigned unpacked extensions temporarily via `about:debugging#/runtime/this-firefox`; permanent install across restarts requires a signed `.xpi` or Firefox Developer Edition/ESR. |

---

## 3. Pairing Protocol & 7-State Machine

### 3.1 Pairing States (`PAIRING_STATES`)

- `UNPAIRED`: Browser has no trusted pairing record and no pending challenge.
- `PAIRING_PENDING`: Owner clicked **Connect** in Governance Desktop; a short-lived (60s), single-use, browser-bound challenge is active.
- `PAIRED_OFFLINE`: Browser has a valid persisted pairing record and valid Native Messaging registration, but no live Host process presence is currently active (e.g., browser closed).
- `PAIRED_CONNECTING`: Extension is actively reconnecting with bounded exponential backoff.
- `PAIRED_CONNECTED`: Browser is paired, Native Messaging registration matches, OS caller process is verified, and live Host presence lease is active.
- `PAIRING_INVALID`: Persisted pairing store failed DPAPI decryption, NTFS ACL verification, or SHA-256 integrity check (fail-closed; requires explicit **Reconnect** reset or **Forget Browser**).
- `REPAIR_REQUIRED`: Pairing record exists, but Native Messaging registration is missing/invalid or Extension ID changed (e.g. profile reset / new unpacked path).

### 3.2 One-Time Owner-Approved Handshake

1. Owner opens **Governance Desktop → Browser Extensions** and clicks **Connect** on an installed `UNPAIRED` browser.
2. BFF (`POST /api/browser-extensions/browsers/:browserId/pair/start`) registers/repairs that browser's HKCU Native Messaging host and writes a 60s single-use challenge (`challengeId`, 32-byte `nonce`, `expectedExtensionIds`) into DPAPI + NTFS-ACL protected `challenges.dpapi.json`.
3. The Browser Extension's background controller (`syncPairingAndHealth()`) polls `pairing.status` over Native Messaging (`com.governance.broker_bridge`).
4. `host.js` verifies the OS ancestor browser executable (`msedge.exe`, `chrome.exe`, `opera.exe`, or `firefox.exe`) and browser family match the claimed origin/extension ID, discovers the pending challenge, and returns `{ challengeId, nonce, expiresAt }` over stdio.
5. Extension immediately submits `pairing.complete` (`{ challengeId, nonce }`) in memory without persisting `nonce` or `challengeId`.
6. `host.js` validates `challengeId`, constant-time `nonce`, browser ID, extension ID, expiry, and single-use flag under `.pairings.lock`. Any mismatch or replay immediately invalidates the challenge fail-closed. On success, the challenge is deleted and the trusted pairing record is persisted in `browser-pairings.dpapi.json`.

---

## 4. Persistent Storage, Security & Reconnection Behavior

- **Storage & ACLs**: Trusted pairings (`%LOCALAPPDATA%\Governance\pairings\browser-pairings.dpapi.json`) and short-lived challenges (`challenges.dpapi.json`) are encrypted with Windows DPAPI (`CurrentUser`, dedicated entropy tags `Governance.BrowserPairings.v1` / `Governance.BrowserPairingChallenges.v1`), protected with SHA-256 payload digests and restrictive NTFS ACLs, and serialized via `.pairings.lock` (handling Windows NTFS `DeletePending` `EPERM` safely).
- **C2 → C2-R1 Seamless Edge Migration**: On first initialization when `browser-pairings.dpapi.json` does not yet exist and Edge HKCU registration is already `VERIFIED_OK`, Edge is automatically migrated into `browser-pairings.dpapi.json` (`pairedBy: owner-c2-migration`) without disrupting existing Edge usage.
- **No Browser-Side Pairing Secrets**: Pairings live strictly on Governance Desktop/Host; cookies, `localStorage`, `sessionStorage`, and `chrome.storage` are never used.
- **Automatic Reconnection**: `background.js` hooks `runtime.onStartup`, `runtime.onInstalled`, and initial worker load with single-port guard (never spawning duplicate Host processes) and bounded exponential backoff (`[1000, 2000, 5000, 10000, 30000]` ms) plus heartbeat leases (`10s` paired / `2.5s` unpaired). Closing/reopening a browser transitions `PAIRED_CONNECTED → PAIRED_OFFLINE → PAIRED_CONNECTED` without re-pairing.
- **Policy Isolation**: Turning **Browser Extensions** policy OFF preserves all browser pairing records (`403 EXTENSION_DISABLED` enforced on Broker); turning it ON restores active use immediately. Turning **PET** policy OFF has zero effect on browser pairings or `extension` requests.

---

## 5. Automated Test Results

All suites were executed sequentially after final code edits:

| Suite | Scope | Passed | Failed | Skipped |
| :--- | :--- | :---: | :---: | :---: |
| `implementation/browser-extension/test/extension.test.js` | Cross-browser MV3 `manifest.json`, 6-op protocol, auto-pairing handshake, bounded backoff reconnect, `PAIRED_OFFLINE` preservation, popup pairing states, XSS-safe `textContent`, zero secrets | **11** | 0 | 0 |
| `implementation/extension-host/test/browser-pairing.test.js` | Owner-approved pairing, expiry, single-use/replay, wrong browser/extension, OS caller verification, corruption (`PAIRING_INVALID`), Chrome+Opera GX coexistence, Firefox manifest, Broker/Desktop restarts, policy isolation | **4** | 0 | 0 |
| `implementation/extension-host/test/host.test.js` | Native framing, `extension` DPAPI lifecycle, `host.js` `EXTENSION_DISABLED` & `PET_DISABLED` propagation | **21** | 0 | 0 |
| `implementation/broker/test/pet-policy.test.js` & `ef51.test.js` | EF-5.1 + 4-combo PET × Extension policy matrix, cross-role isolation, persistence | **10** | 0 | 0 |
| `implementation/owner-console/test/probes.test.js` | Win32 probes, `/api/pet/*` & `/api/browser-extensions/*`, multi-browser `/browsers/:id/*` auth/CSRF/`confirm:true` | **11** | 0 | 0 |
| `implementation/owner-console/test/` (`autostart`, `phase2`, `owner-console`, `dashboard`) | Autostart coordinator, credential caching, BFF security, UI regression | **19** | 0 | 0 |
| `implementation/desktop/tests/Governance.Desktop.Tests` (`dotnet test`) | Auth/Client, Packaging, Live `DesktopHostLifecycleTests`, `ConsoleViewModelTests` (multi-browser cards, Connect/Cancel/Reconnect/Forget, STA `CollectionView` safety) | **10** | 0 | 0 |

---

## 6. Deployment, Parity & Production-Safety Verification

- **Build & Install**: Executed `build-desktop.ps1` and `install-desktop.ps1` cleanly; `%LOCALAPPDATA%\Governance\Desktop` now also bundles `implementation\browser-extension`.
- **SHA256 Parity**:
  - `GovernanceHost.exe` (`dist` == `installed`): `D8B513A71045A76EDFAF6727AD2800ACC97E24B32E476C3B7B528ABEC0FFE3EE`
  - `GovernanceConsole.exe` (`dist` == `installed`): `E21D328B57B328BC35AE2A6AC0EB8B52188B681C7CC6DFDB550C63AEFF17F5DB`
  - `browser-extension\manifest.json` (`repo` == `installed`): `2520F1CB116B2A85925442F52C92A18855CCE00E794C405618D7097FCDF8C9FA`
- **DPAPI Credentials (100% Unchanged)**:
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
- **Legacy Rollback**: `%LOCALAPPDATA%\Governance\App\GovernanceLauncher.exe` untouched (`8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`).
- **Live Host Launch**: Installed `GovernanceHost.exe` (PID `26864`) and `GovernanceConsole.exe` (PID `4732`) launched cleanly; `register-browser-host.js all status` verified `edge` (`installed: true`, `VERIFIED_OK`), `opera_gx` (`installed: true`, `NOT_REGISTERED`), `chrome` (`installed: false`), and `firefox` (`installed: false`).
- **Rollback**: Remove `%LOCALAPPDATA%\Governance\pairings` and re-run `install-desktop.ps1` from commit `f042f6c` if ever needed; existing Edge HKCU registration and all 4 DPAPI credentials remain unaffected.

---

## 7. Limitations & Owner Manual Verification Checklist

1. **Firefox Signed XPI**: Standard release Mozilla Firefox only allows temporary unpacked add-ons across restarts (`about:debugging#/runtime/this-firefox`); permanent unattended Firefox persistence requires signing the extension or using Firefox Developer Edition/ESR.
2. **Owner Verification**:
   - Open **Governance Desktop → Browser Extensions**: verify **Microsoft Edge** appears as `Paired` (migrated automatically) and **Opera GX** appears as `Installed · Not Paired` with a **Connect** button.
   - Load `%LOCALAPPDATA%\Governance\Desktop\implementation\browser-extension` (or repo `implementation\browser-extension`) in **Opera GX** (`opera://extensions` → Developer Mode → Load unpacked), click **Connect** in Governance Desktop, and verify **Opera GX** transitions automatically to `Connected` and survives browser close/reopen (`Paired · Offline` → `Connected`).
