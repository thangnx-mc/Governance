# GOV-P2-3.2 — Multi-Role DPAPI Credential Store (Owner & Worker)

## 1. Task Status & Baseline

- **Task ID:** `GOV-P2-3.2`
- **Baseline Commit:** `70bd7e8368956deccba92d617b3f4e41aeb5f57a`
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 2. Changed-File Inventory

- **Created:**
  - `implementation/extension-host/bin/manage-credential.js` — Role-aware CLI (`<owner|worker|pet> <provision|rotate|revoke|status> [--dir <dir>] [--file <path>]`) outputting safe JSON metadata only.
  - `reports/agentloop/GOV-P2-3.2.md` — This completion report.
- **Modified:**
  - `implementation/extension-host/src/dpapi.js` — Generalized DPAPI `CurrentUser` store with immutable `ROLE_CONFIGS`, `resolveRoleConfig()`, `validateRoleTokenFormat()`, constant-time `tokensEqualConstantTime()` / `assertPairwiseDistinctTokens()`, cross-role sibling validation (`loadExistingSiblingTokens()`), bounded collision retry (`generateDistinctTokenForRole()`), and backward-compatible PET wrappers.
  - `implementation/extension-host/src/credential-provider.js` — Added `createRoleDpapiCredentialProvider(role, options)`; preserved `createDpapiCredentialProvider(options)` as `'pet'` wrapper and kept env/static providers strictly for explicit test injection.
  - `implementation/extension-host/test/host.test.js` — Added `GOV-P2-3.2` multi-role DPAPI, pairwise distinctness, collision retry, negative ACL, and CLI tests (`18/18 PASS`).
  - `implementation/extension-host/README.md` — Documented role mapping, CLI commands, pairwise distinctness, DPAPI/ACL boundary, recovery limitations, local-vs-Broker revocation, and `GOV-P2-3.3` integration boundary.

---

## 3. Design & Implementation Summary

- **Immutable Role Mapping (`ROLE_CONFIGS` in `dpapi.js`):**

| Role | Filename (`%LOCALAPPDATA%\Governance\credentials\`) | Entropy Tag | Token Prefix | Key ID Prefix |
| --- | --- | --- | --- | --- |
| `owner` | `owner-token.dpapi.json` | `Governance.Broker.OwnerToken.v1` | `own_` | `own` |
| `worker` | `worker-token.dpapi.json` | `Governance.Broker.WorkerToken.v1` | `wrk_` | `wrk` |
| `pet` | `pet-token.dpapi.json` | `Governance.Broker.PetToken.v1` | `pet_` | `pet` |

- Production APIs derive `fileName`, `entropyTag`, `tokenPrefix`, and `keyIdPrefix` strictly from `ROLE_CONFIGS[role]` (rejecting unknown roles with `INVALID_ROLE`).
- Token generation uses `crypto.randomBytes(32).toString('base64url')` prefixed by role (`own_`, `wrk_`, `pet_`).
- Provisioning refuses to overwrite existing files (`CREDENTIAL_ALREADY_EXISTS`), rotation uses atomic `*.tmp` -> `rename` under an exclusive `.lock` (`'wx'`), and revocation outputs `localFileDeleted` + `serverSideRevocationRequired: true` explicitly noting Broker restart is required for server-side revocation.

---

## 4. Pairwise Distinctness & ACL Verification Evidence

- **Constant-Time Pairwise Validation:**
  - `validateRoleTokenFormat()` enforces type, role prefix, and suffix format (`^[A-Za-z0-9_-]{32,128}$`).
  - `tokensEqualConstantTime()` hashes each token to a fixed-length 32-byte SHA-256 digest and compares via `crypto.timingSafeEqual()`.
  - `assertPairwiseDistinctTokens()` independently evaluates `(owner, worker)`, `(owner, pet)`, and `(worker, pet)`.
  - `loadExistingSiblingTokens()` loads and decrypts every existing sibling credential in the same directory before provisioning/rotating and fails closed (`CREDENTIAL_CORRUPT`) if any sibling is unreadable or corrupt.
- **NTFS ACL Verification (`verifyRestrictiveAcl`):**
  - Enforces `AreAccessRulesProtected: true`, exact `FileSystemRights::FullControl` equality (`$r.FileSystemRights -ne $fullRight` rejected), strictly `CurrentUser` SID and `S-1-5-18` (`SYSTEM`), `Allow`-only rules, zero duplicate ACEs, and zero unexpected SIDs across all three role files and their directory.
- **Windows DPAPI Runtime Evidence (`host.test.js` `GOV-P2-3.2`):**
  - Executed on `win32` in isolated `%TEMP%` directories: verified DPAPI `ProtectedData.Protect`/`Unprotect` for `owner`, `worker`, and `pet`, cross-role wrong-entropy rejection (`CREDENTIAL_CORRUPT`), zero plaintext/ciphertext in persisted files or CLI output, exact ACLs for all three roles, negative ACL rejections (unexpected SID, `Deny` ACE, reduced `Read` rights, missing `SYSTEM` or `CurrentUser` ACE, unprotected DACL, duplicate/extra rule), concurrent `provision` exclusion, and `manage-credential.js` CLI end-to-end.

---

## 5. Automated Test Results (`[VERIFIED]`)

| Suite | Command | Exit Code | Result |
| --- | --- | --- | --- |
| Extension Host + Multi-Role DPAPI | `node --test test\host.test.js` (`implementation/extension-host`) | `0` | **`18/18 PASS`** (`0` fail, `0` skipped, `58159.2919 ms`) |
| Browser Extension | `node --test test\extension.test.js` (`implementation/browser-extension`) | `0` | **`10/10 PASS`** (`0` fail, `0` skipped, `189.7657 ms`) |
| Owner Console | `node --test test\owner-console.test.js` (`implementation/owner-console`) | `0` | **`5/5 PASS`** (`0` fail, `0` skipped, `6509.2754 ms`) |
| Broker EF51 | `node test\ef51.test.js` (`implementation/broker`) | `0` | **`7/7 PASS`** (`0` fail, `0` skipped, `1876.0934 ms`) |
| Broker Phase 1 | `node test\phase1.test.js` (`implementation/broker`) | `0` | **`31/31 PASS`** (`"ok": true`, `P1-01`..`P1-16`, `EF-1`..`EF-4.4.1`) |

---

## 6. Production-State Non-Modification & Known Limitations

- **Production State Untouched (`[VERIFIED]`):**
  - `%LOCALAPPDATA%\Governance\credentials\` contains **only** the pre-existing `pet-token.dpapi.json` (`556` bytes, `LastWriteTime: 12/8/2026 2:51:28 PM`, `keyId: pet-2026-12-08T0751-bcd2a1`).
  - Edge Native Messaging Registry registration, Edge profile, and Broker processes were not modified.
- **Known Limitations:**
  - DPAPI `CurrentUser` and NTFS ACLs do not isolate against malicious processes running as the same Windows `CurrentUser`.
  - Loss of Windows user profile / DPAPI Master Key without backup makes existing DPAPI blobs unrecoverable.
  - Owner and Worker DPAPI credentials are not yet wired into Broker lifecycle supervision (`GOV-P2-3.3`).
