# GOV-P2-4.7-C2-R1-C4 — Shared Registry Transition External Mutation Protection

- **Task ID:** GOV-P2-4.7-C2-R1-C4
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `20b22e65510a5f577b8cc6ecb162f0c5958d0c6e`
- **Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

---

## 1. Source-Level Verification (`C4-01`)

### Root Cause
In `GOV-P2-4.7-C2-R1-C3`, `restoreOrDeleteRegistryKey()` was hardened against external mutations, but `syncChromiumSharedChromeKey()` still wrote `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` directly during `chromeActive || operaActive` transitions (`SHARED_UNION`, `CHROME_ONLY`, `OPERA_ONLY`) without first inspecting the current shared key value or validating ledger ownership. In addition, `registerBrowserNativeMessaging('chrome')` wrote `adapter.registryKey` directly before calling `syncChromiumSharedChromeKey()`, bypassing the shared-key guard.

### Before vs After Transition Logic (`implementation/extension-host/src/browser-pairing.js`)

| Aspect | Before (C2-R1-C3) | After (C2-R1-C4) |
| --- | --- | --- |
| Ledger check in `syncChromiumSharedChromeKey()` | Checked only on `!chromeActive && !operaActive` branch | Checked upfront for **all** branches; missing/malformed ledger or missing `preExistingKeys[sharedKey]` returns `SKIPPED_UNVERIFIED` |
| Opera GX active lookup | Did not check `operaReg.status === 'UNKNOWN'` | Fails closed with `SKIPPED_UNVERIFIED` if `operaReg.status === 'UNKNOWN'` |
| Shared key read before transition | Not read on `chromeActive || operaActive` branches | Always reads `cur = await readRegFn(sharedKey)`; `UNKNOWN` returns `SKIPPED_UNVERIFIED` |
| External mutation guard | Missing on `SHARED_UNION` / `CHROME_ONLY` / `OPERA_ONLY` writes | Requires `isC2R1Managed` OR valid `isInitialRegisterFromSnapshot` (`mode === 'register'` matching recorded pre-existing snapshot); otherwise returns `SKIPPED_EXTERNAL_MODIFICATION` with zero writes/deletes |
| Chrome direct write in `registerBrowserNativeMessaging()` | Wrote `adapter.registryKey` before `syncChromiumSharedChromeKey()` | Skips direct write for `browserId === 'chrome'` so all shared-key writes pass through `syncChromiumSharedChromeKey()` |
| Structured outcomes | `SHARED_UNION`, `CHROME_ONLY`, `OPERA_ONLY` | `UPDATED` (with `transition` metadata), `RESTORED`, `ALREADY_RESTORED`, `DELETED`, `ALREADY_ABSENT`, `SKIPPED_EXTERNAL_MODIFICATION`, `SKIPPED_UNVERIFIED` |
| Outcome tracking | `restoredKeys`, `alreadyRestoredKeys`, `deletedKeys`, `skippedKeys`, `skippedExternalKeys`, `skippedUnverifiedKeys` | Adds `updatedKeys` alongside all existing outcome arrays on both `unregisterBrowserNativeMessaging()` and `rollbackC2R1Registrations()` |

### Shared-Key Ownership Rules
- Ledger ownership alone is **not** treated as proof that the current registry value remains C2-R1-owned.
- A shared manifest (`com.governance.broker_bridge.chromium-shared.json`) is never unlinked if it is referenced as a restored `previousValue` in `collectRestoredManifestPaths(ledger)`.
- Edge registration and pairing are never modified by Chrome/Opera GX shared-key transitions.

---

## 2. Automated Test Verification (`C4-02` & Regression Suites)

### New C4-02 Regression Scenarios (`implementation/extension-host/test/browser-pairing.test.js`, Test #8)
All 11 scenarios use isolated temporary directories and injected mock registries (`createMockRegistry()`; zero production HKCU mutations):

1. Chrome + Opera GX active; third party replaces shared key; unregister Chrome preserves third-party value (`SKIPPED_EXTERNAL_MODIFICATION`).
2. Chrome + Opera GX active; third party replaces shared key; unregister Opera GX preserves third-party value (`SKIPPED_EXTERNAL_MODIFICATION`).
3. Chrome + Opera GX active; third party replaces shared key; full rollback preserves third-party value (`SKIPPED_EXTERNAL_MODIFICATION`).
4. Normal Chrome unregister while Opera GX remains active (`UPDATED` → `com.governance.broker_bridge.opera_gx.json`).
5. Normal Opera GX unregister while Chrome remains active (`UPDATED` → `com.governance.broker_bridge.chrome.json`).
6. Both browsers unregister normally; exact original shared key value restored (`RESTORED`).
7. `UNKNOWN` registry inspection on shared key; zero writes or deletes (`SKIPPED_UNVERIFIED`).
8. Repeated unregister/rollback remains idempotent (`ALREADY_RESTORED`, `removedBrowsers: []`, then `idempotentNoOp: true`, zero writes).
9. Edge registration and pairing remain unchanged (`PAIRED_CONNECTED`).
10. Third-party modification between registration and unregister is never overwritten.
11. Missing (`LEDGER_MISSING`) or malformed (`LEDGER_MALFORMED`) ownership ledger fails closed with zero writes or deletes.

### Complete Regression Suite Results

All suites passed with **0 failed, 0 skipped**:

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/extension-host/test/browser-pairing.test.js` | 8 | 0 | 0 | 2.4s |
| `implementation/browser-extension/test/extension.test.js` + `broker/test/{pet-policy,ef51}.test.js` | 23 | 0 | 0 | 15.2s |
| `implementation/extension-host/test/host.test.js` | 21 | 0 | 0 | 149.5s |
| `implementation/owner-console/test/{autostart,phase2,owner-console,dashboard}.test.js` | 19 | 0 | 0 | 75.0s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 60.0s |
| `implementation/extension-host/test/live-browser-runtime.test.js` (Edge + Opera GX) | 1 | 0 | 0 | 340.2s |
| **Total** | **82** | **0** | **0** | — |

*(Note: The first invocation of `live-browser-runtime.test.js` hit a transient 15s cold-start `Native port timeout` on `edge pairing.status`; the immediate rerun passed both Edge and Opera GX completely with 0 failures and 0 cleanup warnings.)*

---

## 3. Actual Browser Runtime Verification (`C4-03`)

| Browser | Runtime Status | Evidence |
| --- | --- | --- |
| **Microsoft Edge** (`msedge.exe 158.0.4370.61`) | **INSTALLED — LIVE RUNTIME VERIFIED** | Production status `VERIFIED_OK` (`PAIRED_OFFLINE`, `pairedAt: 2026-12-10T00:44:39.992Z`). Isolated live runtime test verified Native Messaging registration, extension load, SW start, OS ancestor identity verification, first-time pairing, DPAPI persistence, browser restart reconnect, extension reload reconnect, host failure recovery, tab popup rejection, and independent PET/Extension policy enforcement. |
| **Opera GX** (`opera.exe 140.0.6074.73`) | **INSTALLED — LIVE RUNTIME VERIFIED** | Production status `NOT_REGISTERED` (not modified). Isolated live runtime test passed all identical checks independently without affecting Edge registration or pairing. |
| **Google Chrome** | **NOT INSTALLED — MOCK TESTS ONLY** | `installed: false`. Verified through isolated automated mock-registry tests only. Not claimed production-ready at runtime. |
| **Mozilla Firefox** | **NOT INSTALLED — RUNTIME UNVERIFIED** | `installed: false`. Package/manifest/argv/metadata verified through automated tests only. Release/Beta require Mozilla-signed `.xpi`; Dev/Nightly/ESR support `xpinstall.signatures.required=false`. Not claimed production-ready at runtime. |

---

## 4. Production Safety Verification (`C4-04`)

- **No Chrome or Firefox installed.**
- **No production rollback executed.**
- **No credentials modified or reprovisioned.** All SHA256 hashes verified unchanged:
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
  - Legacy `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`
- Existing Edge Native Messaging registration (`VERIFIED_OK`, `oedbgdahjdbpahemcfnmjcleccdhlgpi`) and Edge pairing (`paired: true`, `pairedAt: 2026-12-10T00:44:39.992Z`) intact.
- `implementation/broker/state/` preserved (`EXISTS=True`).
- Stray test browser processes (`msedge.exe` / `opera.exe` matching `gov-live-browser-`): **NONE**.

---

## 5. Remaining Limitations

- **Google Chrome:** `NOT INSTALLED — MOCK TESTS ONLY`.
- **Mozilla Firefox:** `NOT INSTALLED — RUNTIME UNVERIFIED`. Release and Beta require Mozilla-signed `.xpi` extensions.
- **Opera GX:** Verified in isolated live runtime; remains unregistered in production pending Owner opt-in.
- Completion status: `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`. Do not self-approve.
