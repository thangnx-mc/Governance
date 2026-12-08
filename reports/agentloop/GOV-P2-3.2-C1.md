# GOV-P2-3.2-C1 — Strict Token Format, Genuine Collision Tests & Cross-Role Concurrency

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-3.2-C1`
- **Baseline Commit:** `3c30b84efe2e611c6dd3b7fee8a1b354e502e5a9`
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 2. Exact Corrections Implemented

### 2.1 `C1-01` — Exact 32-Byte Base64URL Token Format (`src/dpapi.js`)
- Updated `validateRoleTokenFormat(role, token)` to enforce:
  - Exact role prefix (`own_`, `wrk_`, `pet_`).
  - Exact 43-character unpadded Base64URL suffix (`^[A-Za-z0-9_-]{43}$`).
  - Exact 32-byte decoded length and canonical re-encoding (`Buffer.from(body, 'base64url').length === 32 && Buffer.from(body, 'base64url').toString('base64url') === body`).
- Added positive and negative tests in `host.test.js` across `owner`, `worker`, and `pet` (rejecting 42-char, 44-char, `=`-padded, invalid chars, wrong prefix, and non-string inputs with `CREDENTIAL_CORRUPT`).

### 2.2 `C1-02` — Genuine Collision Retry & Bounded Failure (`src/dpapi.js`, `test/host.test.js`)
- Updated `generateDistinctTokenForRole()` to perform constant-time `tokensEqualConstantTime()` collision checks against all existing sibling tokens **before** role-format validation, so any candidate equal to an existing sibling token triggers collision retry and, if exhausted across `maxCollisionRetries`, rejects with `CREDENTIAL_COLLISION`.
- Replaced the previous placeholder test in `host.test.js` with deterministic injected-generator tests proving:
  - Owner/Worker collision on attempt 1 -> retried -> distinct Worker succeeds on attempt 2.
  - Owner/PET & Worker/PET collisions on attempts 1 & 2 -> retried -> distinct PET succeeds on attempt 3.
  - Bounded failure (`maxCollisionRetries: 2`, all attempts returning `existingOwner`) -> rejects with `CREDENTIAL_COLLISION`, creates no Worker file, leaves existing Owner file untouched, and leaves no `.credentials.lock`.

### 2.3 `C1-03` — Cross-Role Credential-Store Exclusive Lock (`src/dpapi.js`, `test/host.test.js`)
- Replaced the per-target `.lock` with a credential-store-wide exclusive lock (`.credentials.lock` in the credential directory) via `acquireStoreLock()` (`fs.promises.open(..., 'wx')`) / `releaseStoreLock()` wrapping the entire critical sequence:
  1. Read & decrypt existing sibling credentials (`loadExistingSiblingTokens()`).
  2. Validate pairwise distinctness (`generateDistinctTokenForRole()`).
  3. DPAPI encrypt & atomically persist (`*.tmp` -> `rename`).
  4. Verify final restrictive NTFS DACL (`verifyRestrictiveAcl()`).
- **Lock Timeout / Stale-Lock Behavior:** Contended callers poll every `25 ms` up to `lockTimeoutMs` (`20000 ms` default); if still held, `acquireStoreLock()` fails closed with `CREDENTIAL_LOCK_TIMEOUT` without removing an existing lock owned by another live process. `finally` guarantees lock cleanup on failure.
- Verified deterministic concurrency tests in `host.test.js`: concurrent `owner`+`worker` provision, concurrent `worker`+`pet` provision, concurrent 3-role rotations, lock cleanup on failure, and `CREDENTIAL_LOCK_TIMEOUT` preservation of an existing lock.

---

## 3. Windows DPAPI, ACL & Regression Test Results (`[VERIFIED]`)

| Suite | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Extension Host + C1-01..C1-03 | `node --test test\host.test.js` (`implementation/extension-host`) | `0` | **`19/19 PASS`** (`0` fail, `0` skipped, `75666.9684 ms`) |
| Browser Extension | `node --test test\extension.test.js` (`implementation/browser-extension`) | `0` | **`10/10 PASS`** (`0` fail, `0` skipped, `209.6315 ms`) |
| Owner Console | `node --test test\owner-console.test.js` (`implementation/owner-console`) | `0` | **`5/5 PASS`** (`0` fail, `0` skipped, `6164.001 ms`) |
| Broker EF51 | `node test\ef51.test.js` (`implementation/broker`) | `0` | **`7/7 PASS`** (`0` fail, `0` skipped, `1930.688 ms`) |
| Broker Phase 1 | `node test\phase1.test.js` (`implementation/broker`) | `0` | **`31/31 PASS`** (`"ok": true`, `P1-01`..`P1-16`, `EF-1`..`EF-4.4.1`) |

- Real Windows DPAPI `ProtectedData.Protect`/`Unprotect` and exact NTFS `FullControl` DACL (`CurrentUser` + `S-1-5-18`) verified on Windows (`win32`) across all 3 roles in isolated `%TEMP%` directories.

---

## 4. Production-State Non-Modification & Changed-File Inventory

- **Production State Untouched (`[VERIFIED]`):** `%LOCALAPPDATA%\Governance\credentials\` contains **only** the untouched `pet-token.dpapi.json` (`556` bytes, `LastWriteTime: 12/8/2026 2:51:28 PM`); Edge `HKCU` registration, Edge profile, and Broker processes were not modified.
- **Changed Files:**
  - Modified:
    - `implementation/extension-host/src/dpapi.js`
    - `implementation/extension-host/test/host.test.js`
  - Created:
    - `reports/agentloop/GOV-P2-3.2-C1.md`
