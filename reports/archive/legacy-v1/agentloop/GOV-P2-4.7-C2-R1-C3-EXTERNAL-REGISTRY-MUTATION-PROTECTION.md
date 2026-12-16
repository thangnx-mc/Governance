# GOV-P2-4.7-C2-R1-C3 — Conditional Registry Restoration & External Mutation Protection

- **Task ID:** GOV-P2-4.7-C2-R1-C3
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `a2c39a84fe827f7f7826dad1aa9f900096de7002`
- **Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

---

## 1. Objective & Root Cause

In `GOV-P2-4.7-C2-R1-C2`, `restoreOrDeleteRegistryKey()` restored `snap.previousValue` unconditionally whenever `snap.existedBeforeC2R1 === true`, without first reading the current registry value. If a third-party application modified or replaced that key after Governance registration (or if registry inspection failed with `UNKNOWN`), unregister or rollback could overwrite an external change.

---

## 2. Conditional Restoration Model (`C3-01`)

Updated `restoreOrDeleteRegistryKey()`, `unregisterBrowserNativeMessaging()`, and `rollbackC2R1Registrations()` in `implementation/extension-host/src/browser-pairing.js`.

Every branch reads the current registry value via `readRegFn(regKey)` before taking any write/delete action:

| `snap.existedBeforeC2R1` | Current Registry State | Outcome Action | Registry Write/Delete |
| --- | --- | --- | --- |
| Missing / invalid snapshot | Any | `SKIPPED_UNVERIFIED` | None |
| `true` (missing/empty `previousValue`) | Any | `SKIPPED_UNVERIFIED` | None |
| `true` | `UNKNOWN` / inspection failed | `SKIPPED_UNVERIFIED` | None |
| `true` | `FOUND`, equals `previousValue` | `ALREADY_RESTORED` | None (idempotent) |
| `true` | `FOUND`, matches C2-R1-managed manifest | `RESTORED` | Writes `snap.previousValue` |
| `true` | `FOUND`, unrelated/unrecognized value (or externally deleted) | `SKIPPED_EXTERNAL_MODIFICATION` | None (preserves external change) |
| `false` | `UNKNOWN` / inspection failed | `SKIPPED_UNVERIFIED` | None |
| `false` | `NOT_REGISTERED` / `NOT_FOUND` | `ALREADY_ABSENT` | None |
| `false` | `FOUND`, matches C2-R1-managed manifest | `DELETED` | Deletes key |
| `false` | `FOUND`, third-party value | `SKIPPED_EXTERNAL_MODIFICATION` | None (preserves external value) |

### Structured Return Fields

Both `unregisterBrowserNativeMessaging()` and `rollbackC2R1Registrations()` now return:
- `restoredKeys`: keys restored to their exact `previousValue`.
- `alreadyRestoredKeys`: keys already equal to `previousValue` (zero writes).
- `deletedKeys`: newly created C2-R1 keys deleted after ownership verification.
- `skippedKeys`: union of `skippedExternalKeys` and `skippedUnverifiedKeys`.
- `skippedExternalKeys`: keys left untouched due to `SKIPPED_EXTERNAL_MODIFICATION`.
- `skippedUnverifiedKeys`: keys left untouched due to `SKIPPED_UNVERIFIED`.

---

## 3. Regression Test Evidence (`C3-02`)

Added test **#7** in `implementation/extension-host/test/browser-pairing.test.js` using isolated temporary directories and injected mock registries (`createMockRegistry()`; zero production HKCU mutations). Verified across **both** independent `unregisterBrowserNativeMessaging()` and full `rollbackC2R1Registrations()`:

1. **Original → C2-R1 → unregister/rollback:** exact original value restored (`RESTORED`).
2. **Original → C2-R1 → third-party value:** third-party value preserved (`SKIPPED_EXTERNAL_MODIFICATION` in `skippedExternalKeys` and `skippedKeys`).
3. **Original → C2-R1 → registry inspection `UNKNOWN`:** zero writes performed; value not overwritten (`SKIPPED_UNVERIFIED` in `skippedUnverifiedKeys` and `skippedKeys`).
4. **Already restored to original:** idempotent `ALREADY_RESTORED` with zero writes.
5. **Newly created C2-R1 key:** deleted after ownership verification (`DELETED`).
6. **Newly created key subsequently changed by third party:** third-party value preserved (`SKIPPED_EXTERNAL_MODIFICATION`).
7. **Chrome + Opera GX shared registration:** coexistence, independent Opera GX unregister, and external mutation protection on the shared Chrome key all verified.
8. **Edge registration & pairing:** unchanged (`PAIRED_CONNECTED`).

---

## 4. Regression Suite Results

All suites passed with **0 failed, 0 skipped**:

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/extension-host/test/browser-pairing.test.js` | 7 | 0 | 0 | 2.4s |
| `implementation/browser-extension/test/extension.test.js` + `broker/test/{pet-policy,ef51}.test.js` | 23 | 0 | 0 | 15.2s |
| `implementation/extension-host/test/host.test.js` | 21 | 0 | 0 | 144.3s |
| `implementation/owner-console/test/{autostart,phase2,owner-console,dashboard}.test.js` | 19 | 0 | 0 | 75.4s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 63.0s |
| **Total** | **80** | **0** | **0** | — |

---

## 5. Production-Safety Verification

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

---

## 6. Remaining Limitations

- **Google Chrome** and **Mozilla Firefox** are not installed on this Windows host; live runtime verification remains pending on an environment where those browsers are installed.
- **Firefox Release and Beta** require a Mozilla-signed `.xpi` for production persistence.
- Status: `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`. Do not self-approve.
