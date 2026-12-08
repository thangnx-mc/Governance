# GOV-P2-2.5-C1 — Credential Revocation Semantics & Regression Completion

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-2.5-C1`
- **Parent Task:** `GOV-P2-2.5-IMPL` (`c04efe00ba8c270f6ce50366e8cd68301d91ba44`)
- **Phase:** `P2 — Component Integration`
- **Status:** **`COMPLETE`** (C1 corrections implemented and verified; permanent Edge registration and daily-use deployment remain separate tasks pending independent Architect review).

---

## 2. Corrections Implemented

### 2.1 `C1-01` — Revocation Semantics (`dpapi.js`, `README.md`, `host.test.js`)

- Explicitly distinguished:
  1. **Local credential-file deletion** (`manage-pet-credential.js revoke` / `revokePetCredential()`),
  2. **Host in-memory cache invalidation** (`provider.invalidate()` or Host exit), and
  3. **Broker-side PET token revocation** (stopping and restarting the Broker without the old PET token or with a replacement).
- `revokePetCredential()` now returns `localFileDeleted`, `serverSideRevocationRequired: true`, and an explicit `note` stating that already-running Broker and Host sessions retain in-memory tokens until Broker restart and Host cache invalidation/restart.
- Documented the safe 4-step operational revocation sequence in `implementation/extension-host/README.md`.
- Added integration test `C1-01` in `host.test.js` proving:
  1. Running Broker accepts the provisioned PET token;
  2. Local file deletion alone leaves the running Broker and cached Host accepting the in-memory token;
  3. A new Host/provider without the credential fails closed with `CREDENTIAL_NOT_PROVISIONED`;
  4. Restarting the Broker without the PET token rejects the old token with HTTP `401 UNAUTHORIZED`.

### 2.2 `C1-02` — Complete Broker Phase 1 Regression Verification

- Re-ran `implementation/broker/test/phase1.test.js` without modifying `broker.js`:
  - Command: `node test\phase1.test.js` (in `implementation/broker/`)
  - Exit Code: **`0`**
  - Result: **`31/31 PASS`** (`"ok": true`; `P1-01`..`P1-16`, `EF-1`..`EF-4.4.1`).

### 2.3 `C1-03` — ACL Verification Accuracy (`dpapi.js`, `host.test.js`)

- Updated `verifyRestrictiveAcl()` in `implementation/extension-host/src/dpapi.js` to validate:
  - Protected DACL (`AreAccessRulesProtected: true`),
  - Exact `FullControl` rights (`FileSystemRights::FullControl`) on both `CurrentUser` and `NT AUTHORITY\SYSTEM` (`S-1-5-18`),
  - Zero `Deny`/non-`Allow` rules, zero unexpected SIDs, and zero duplicate/extra ACEs (`$sids.Count -eq 2`).
- Added test `C1-03` in `host.test.js` verifying pass on valid DACL and `ACL_VERIFICATION_FAILED` on unexpected SID (`S-1-5-32-545`), unexpected `Deny` rule, and reduced `Read`-only rights on `CurrentUser`.

### 2.4 `C1-04` — Provisioning Concurrency Safety (`dpapi.js`, `host.test.js`)

- Updated `writeEncryptedCredential()` in `implementation/extension-host/src/dpapi.js` to acquire an exclusive lockfile (`${targetPath}.lock` via `fs.promises.open(lockPath, 'wx')`) around existence re-check, directory/temp ACL hardening, DPAPI encryption, atomic `rename`, and final ACL verification (releasing the lock in `finally`).
- Preserved explicit `rotatePetCredential()` atomic replacement (`overwrite: true`).
- Added test `C1-04` in `host.test.js` verifying two concurrent `provisionPetCredential()` calls result in exactly 1 fulfillment and 1 `CREDENTIAL_ALREADY_EXISTS` rejection without silent overwrite.

---

## 3. Regression Test Results (`[VERIFIED]`)

| Suite | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Extension Host + DPAPI + C1 | `node --test test\host.test.js` (`implementation/extension-host`) | `0` | **`17/17 PASS`** (`0` fail, `0` skipped, `25157.9426 ms`) |
| Browser Extension | `node --test test\extension.test.js` (`implementation/browser-extension`) | `0` | **`10/10 PASS`** (`0` fail, `0` skipped, `214.1564 ms`) |
| Broker EF51 | `node test\ef51.test.js` (`implementation/broker`) | `0` | **`7/7 PASS`** (`0` fail, `0` skipped, `2042.6242 ms`) |
| Broker Phase 1 | `node test\phase1.test.js` (`implementation/broker`) | `0` | **`31/31 PASS`** (`"ok": true`, `P1-01`..`P1-16`, `EF-1`..`EF-4.4.1`) |

- Real user credential store confirmed untouched (`Test-Path "$env:LOCALAPPDATA\Governance\credentials"` -> `False`); zero permanent Edge registration or policy changes.

---

## 4. Changed-File Inventory

- Modified:
  - `implementation/extension-host/src/dpapi.js`
  - `implementation/extension-host/test/host.test.js`
  - `implementation/extension-host/README.md`
- Created:
  - `reports/agentloop/GOV-P2-2.5-C1.md`
