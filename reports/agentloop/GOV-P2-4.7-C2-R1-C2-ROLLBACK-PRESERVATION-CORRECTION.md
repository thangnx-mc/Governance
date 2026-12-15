# GOV-P2-4.7-C2-R1-C2 — Rollback Preservation & Firefox Documentation Correction

- **Task ID:** GOV-P2-4.7-C2-R1-C2
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `78db9045f58666ec257c5d46b9448ecc7868c2e4`
- **Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

---

## 1. Original Defect & Root Cause

Independent Architect review of `GOV-P2-4.7-C2-R1-C1` identified four defects in registration rollback safety and Firefox documentation:

1. **Missing snapshot of Opera GX additional registry key:** `registerBrowserNativeMessaging()` only snapshotted `adapter.registryKey` (`HKCU\Software\Chromium\NativeMessagingHosts\com.governance.broker_bridge`) and `chromeSharedKey`, omitting `HKCU\Software\Opera Software\Opera GX Stable\NativeMessagingHosts\com.governance.broker_bridge` (`adapter.extraRegistryKeys`).
2. **Destructive unconditional deletion on unregister/rollback:** `unregisterBrowserNativeMessaging()` called `deleteRegFn()` unconditionally on `adapter.registryKey` and `adapter.extraRegistryKeys`, and `rollbackC2R1Registrations()` unconditionally ran rollback for `chrome`, `opera_gx`, and `firefox` even if they were never registered by C2-R1 or had pre-existing values.
3. **Fail-open empty ledger fallback:** `readRegistrationLedger()` returned an empty ledger on missing or malformed JSON instead of distinguishing `MISSING` vs `MALFORMED` and failing closed without deleting unverified keys.
4. **Incomplete pre-existing ownership check:** `recordPreExistingKeyIfNeeded()` treated an existing registry value matching a C2-R1 manifest path as not pre-existing (`!isC2R1ManagedManifestValue(...)`).
5. **Inaccurate Firefox channel signing wording:** Documentation did not clearly separate Firefox **Release and Beta** (Mozilla-signed required) from **Developer Edition, Nightly, and ESR** (`xpinstall.signatures.required=false`).

---

## 2. Registry Ownership Model (Before vs After)

### Before (Schema v1 — C2-R1-C1)
- Stored `preExisting` keyed by logical browser ID (`opera_gx`, `chromeSharedKey`), omitting `adapter.extraRegistryKeys`.
- Missing/corrupt `registration-state.json` silently fell back to `{ schemaVersion: 1, preExisting: {}, c2r1Registrations: {} }`.
- `unregisterBrowserNativeMessaging()` and `rollbackC2R1Registrations()` deleted keys unconditionally without verifying ledger ownership.

### After (Schema v2 — C2-R1-C2)
In `implementation/extension-host/src/browser-pairing.js`:
- **Schema v2 ledger (`registration-state.json`):**
  - `preExistingKeys`: keyed by **exact registry key path**, storing `{ existedBeforeC2R1, regKey, previousValue }`.
  - `c2r1Registrations`: map of browser IDs actually registered by C2-R1.
  - `modifiedKeys`: map of exact registry key path → deduplicated array of browser IDs that modified it.
  - Backward-compatible read path converts valid v1 ledgers into v2 in memory.
- **Explicit read status (`readRegistrationLedgerWithStatus()`):** returns `{ status: 'VALID' | 'MISSING' | 'MALFORMED', ledger, error }`.
  - `MALFORMED`: fails closed everywhere (`registerBrowserNativeMessaging` and `unregisterBrowserNativeMessaging` throw `LEDGER_MALFORMED`; `rollbackC2R1Registrations` returns `{ ok: false, code: 'LEDGER_MALFORMED' }` without modifying or deleting any registry key, manifest, or pairing).
  - `MISSING`: `rollbackC2R1Registrations` performs a safe, idempotent no-op (`{ ok: true, idempotentNoOp: true }`) and never deletes unverified registry keys; `syncChromiumSharedChromeKey` skips deletion (`SKIPPED_UNVERIFIED`).
- **Complete key snapshotting (`getBrowserRegistryKeys()`):** snapshots every registry key a browser registration may modify before writing anything:
  - `edge`: `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`
  - `chrome`: `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge`
  - `opera_gx`: `HKCU\Software\Chromium\NativeMessagingHosts\com.governance.broker_bridge`, `HKCU\Software\Opera Software\Opera GX Stable\NativeMessagingHosts\com.governance.broker_bridge`, and `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge`
  - `firefox`: `HKCU\Software\Mozilla\NativeMessagingHosts\com.governance.broker_bridge`
  - Pre-existing keys are never treated as C2-R1-owned merely because their path matches a supported browser. If registry inspection returns `UNKNOWN`, registration fails closed with `REGISTRY_INSPECTION_FAILED`.
- **Fail-closed restoration (`restoreOrDeleteRegistryKey()`):**
  - If `snap.existedBeforeC2R1 === true`: restores the exact `previousValue`.
  - If `snap.existedBeforeC2R1 === false`: deletes only after confirming the current registry value is C2-R1-managed (or matches Edge's manifest when `allowEdgeManifest: true`).
  - Missing snapshot or unrecognized current value → `SKIPPED_UNVERIFIED` (never deleted).
- **Safe manifest preservation (`collectRestoredManifestPaths()`):** never unlinks a manifest file referenced as a restored `previousValue`.
- **Scoped rollback:** `rollbackC2R1Registrations()` processes only non-Edge browsers present in `c2r1Registrations` / `modifiedKeys` and deletes the ledger only when no non-Edge C2-R1 registrations remain.

---

## 3. Firefox Documentation Correction (C2-03)

Updated consistently in:
- `implementation/extension-host/src/browser-pairing.js` (`BROWSER_ADAPTERS.firefox.releaseLimitation` and `installGuidance`)
- `implementation/browser-extension/README.md`

Now explicitly documents:
- Firefox **Release and Beta** require Mozilla-signed extensions.
- **Developer Edition, Nightly, and ESR** can support unsigned extensions when signing enforcement is disabled using `xpinstall.signatures.required=false`.
- **Production distribution** should use a **Mozilla-signed `.xpi`**.
- Firefox is **not production-ready** without actual installed-browser runtime verification.

---

## 4. Rollback Preservation Evidence (C2-02)

All 9 required cases are covered by automated test #6 in `implementation/extension-host/test/browser-pairing.test.js` using isolated temp directories and injected mock registries (`createMockRegistry()` — zero production HKCU mutations):

1. Pre-existing Opera GX primary **and** additional (`Opera Software\Opera GX Stable`) keys survive `register → rollback` with exact original values restored.
2. Newly created Opera GX additional key is removed by rollback.
3. Pre-existing Chrome shared key is restored to its exact original value.
4. Chrome + Opera GX coexistence (shared union manifest) and independent Chrome unregister leave Opera GX registered on the shared and additional keys.
5. Pre-existing Firefox registration survives both `register → rollback` (restored exactly) and untouched unregistered rollback.
6. Edge registration and pairing remain unchanged (`PAIRED_CONNECTED`).
7. Unrelated Native Messaging registry keys (`com.other.unrelated` under both Chrome and Opera GX Stable) remain untouched.
8. Repeated rollback (`rollback()` called twice) is safe and idempotent (`idempotentNoOp: true` on second call; restored keys and Edge intact).
9. Missing ledger and malformed ledger (`{not-valid-json`) fail closed without deleting any unverified pre-existing Opera GX, Chrome, Firefox, or Edge keys.
10. Firefox metadata assertions confirm Release/Beta, Developer Edition/Nightly/ESR, `xpinstall.signatures.required=false`, and Mozilla-signed `.xpi` wording.

---

## 5. Automated Test Results (C2-04)

All suites passed with **0 failed, 0 skipped**:

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/extension-host/test/browser-pairing.test.js` | 6 | 0 | 0 | 1.7s |
| `implementation/browser-extension/test/extension.test.js` + `broker/test/{pet-policy,ef51}.test.js` | 23 | 0 | 0 | 15.3s |
| `implementation/extension-host/test/host.test.js` | 21 | 0 | 0 | 145.4s |
| `implementation/owner-console/test/{autostart,phase2,owner-console,dashboard}.test.js` | 19 | 0 | 0 | 69.4s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 57.0s |
| `implementation/extension-host/test/live-browser-runtime.test.js` (Edge + Opera GX) | 1 | 0 | 0 | 279.9s |
| **Total** | **80** | **0** | **0** | — |

---

## 6. Production-Safety Verification

- **No production rollback was executed.**
- All 4 DPAPI credentials and legacy `GovernanceLauncher.exe` SHA256 hashes are unchanged:
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
  - Legacy `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`
- `register-browser-host.js all status`:
  - `edge`: `installed: true`, `VERIFIED_OK` (`oedbgdahjdbpahemcfnmjcleccdhlgpi`)
  - `opera_gx`: `installed: true`, `NOT_REGISTERED`
  - `chrome`: `installed: false`, `NOT_REGISTERED`
  - `firefox`: `installed: false`, `NOT_REGISTERED`
- Stray test browser processes: **NONE**.

---

## 7. Remaining Limitations

- **Google Chrome** and **Mozilla Firefox** are not installed on this Windows host; live runtime verification remains pending on an environment where those browsers are installed.
- **Firefox Release and Beta** require a Mozilla-signed `.xpi` for production persistence.
- This report is submitted as `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`. Do not self-approve.
