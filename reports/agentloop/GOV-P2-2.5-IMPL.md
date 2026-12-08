# GOV-P2-2.5-IMPL — Persistent PET Credential Provisioning

## 1. Task Metadata & Status

- **Task ID:** `GOV-P2-2.5-IMPL`
- **Phase:** `P2 — Component Integration`
- **Baseline Commit:** `2e34701466850783ad8d3584251d853131eefac3`
- **Approved Design:** `reports/architecture/GOV-P2-2.5-CREDENTIAL-PROVISIONING-DESIGN.md`
- **Status:** **`COMPLETE`** (implementation and Windows verification complete; permanent Edge registration and daily-use deployment remain separate tasks pending independent Architect review).

---

## 2. Changed-File Inventory

- **Created:**
  - `implementation/extension-host/src/dpapi.js` — Async Windows DPAPI (`DataProtectionScope.CurrentUser`) encryption/decryption via PowerShell/.NET `ProtectedData` over `stdin` (no CLI/env secret passing), envelope validation, restrictive NTFS DACL enforcement/verification (`CurrentUser` SID + `S-1-5-18` `SYSTEM` only via `.SetAccessControl`), and atomic provisioning/rotation/revocation/inspection.
  - `implementation/extension-host/bin/manage-pet-credential.js` — Lifecycle CLI (`provision`, `rotate`, `revoke`, `status`) outputting safe JSON metadata only (never tokens).
  - `implementation/broker/bin/start-broker-with-pet.js` — Minimal Broker startup wrapper that loads the DPAPI PET credential into the Broker process only while preserving existing `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN` env provisioning.
  - `reports/agentloop/GOV-P2-2.5-IMPL.md` — This implementation report.
- **Modified:**
  - `implementation/extension-host/src/credential-provider.js` — Added `createDpapiCredentialProvider` (async decryption, in-memory session cache, `invalidate()` support, `CREDENTIAL_NOT_PROVISIONED` / `CREDENTIAL_CORRUPT` fail-closed errors); preserved `createEnvCredentialProvider` and `createStaticTestCredentialProvider` for explicit test dependency injection only.
  - `implementation/extension-host/src/broker-client.js` — Resolves credential before issuing HTTP requests (fail-closed on missing/corrupt), redacts `pet_...` tokens in `redactText`, and on HTTP `401` invalidates and reloads at most once before retrying at most once.
  - `implementation/extension-host/src/host.js` — Switched default `createHostHandler()` credential provider to `createDpapiCredentialProvider()` (no env fallback in production).
  - `implementation/extension-host/test/host.test.js` — Updated two stdio child-process tests to explicitly inject `createEnvCredentialProvider()`, and added Windows DPAPI, NTFS ACL, rotation, failed-rotation retry bound, revocation, and Broker integration tests.
  - `implementation/extension-host/README.md` — Documented DPAPI default, lifecycle CLI commands, Broker startup wrapper, and same-user threat model boundary.

---

## 3. Credential Lifecycle Commands & Behavior

| Command | Behavior |
| --- | --- |
| `node implementation/extension-host/bin/manage-pet-credential.js provision [--file <path>]` | Generates 32-byte CSPRNG `pet_...` token, encrypts with DPAPI `CurrentUser` (`Governance.Broker.PetToken.v1`), writes atomically (`*.tmp` -> rename) to `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`, applies & verifies restrictive NTFS ACLs. Refuses to overwrite existing file (`CREDENTIAL_ALREADY_EXISTS`). |
| `node implementation/extension-host/bin/manage-pet-credential.js rotate [--file <path>]` | Atomically replaces the encrypted PET credential with a new `keyId` and 32-byte CSPRNG token while preserving restrictive NTFS ACLs. |
| `node implementation/extension-host/bin/manage-pet-credential.js revoke [--file <path>]` | Removes the encrypted PET credential file (`revoked: true` or idempotent `CREDENTIAL_NOT_PROVISIONED`). |
| `node implementation/extension-host/bin/manage-pet-credential.js status [--file <path>]` | Inspects envelope validity and returns `{ ok, status, keyId, createdAt, filePath }` without decrypting or printing secrets. |
| `node implementation/broker/bin/start-broker-with-pet.js [--pet-file <path>]` | Loads DPAPI PET token directly into `startBroker({ petToken })` (fails closed with exit code `1` if missing/corrupt); `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN` remain env-supplied to Broker only. |

---

## 4. Security Boundaries & Limitations

- **Zero Plaintext Persistence & Zero Edge Env Injection:** PET tokens are stored only as DPAPI `CurrentUser` ciphertext in `pet-token.dpapi.json`, never in Edge's environment, Registry, CLI arguments, Extension JS/DOM/storage, `stdout`, `stderr`, or error messages.
- **No Production Env Fallback:** `host.js` uses `createDpapiCredentialProvider()` by default; `BROKER_PET_TOKEN`, `BROKER_API_TOKEN`, and `BROKER_OWNER_TOKEN` in the Host process environment are ignored by production `host.js`.
- **Same-User Threat Boundary (`[IMPORTANT]`):** Windows DPAPI `DataProtectionScope.CurrentUser` + restrictive NTFS ACLs protect against plaintext disk/Registry harvesting and other non-administrator Windows user accounts, but do **not** isolate against malicious processes running under the same Windows `CurrentUser` account.

---

## 5. Automated & Windows-Specific Verification Results

- **Native Messaging Host & DPAPI Suite (`implementation/extension-host`):**
  - Command: `node --test test\host.test.js`
  - Result: **`14/14 PASS`** (`0` fail, `0` skipped, `10677.1243 ms`)
  - Verified on Windows (`win32`, isolated `%TEMP%` directories):
    - Real Windows DPAPI `ProtectedData.Protect` / `Unprotect` round-trip, wrong-entropy failure (`CREDENTIAL_CORRUPT`), and zero plaintext token in persisted JSON or CLI output.
    - Restrictive NTFS DACL enforcement & verification (`AreAccessRulesProtected: true`, strictly `CurrentUser` SID and `S-1-5-18`) on both directory and file.
    - Missing file (`CREDENTIAL_NOT_PROVISIONED`), invalid JSON (`CREDENTIAL_CORRUPT`), and invalid envelope schema (`CREDENTIAL_CORRUPT`) fail closed before any HTTP request (`httpCalled === 0`).
    - Production `src/host.js` spawned with `BROKER_API_TOKEN`, `BROKER_OWNER_TOKEN`, and `BROKER_PET_TOKEN` in env and no DPAPI file still fails closed with `CREDENTIAL_NOT_PROVISIONED` (zero fallback).
    - Normal `src/host.js` child process (without `BROKER_PET_TOKEN` in env) authenticates via DPAPI against isolated Broker launched via `start-broker-with-pet.js`; `pet` token receives `403` on `POST /tasks`.
    - Rotation (`401` -> single cache invalidation + reload -> `200 OK`), failed rotation bounded to `2` total HTTP attempts (`1` initial + `1` reload retry), and revocation (`CREDENTIAL_NOT_PROVISIONED`).
- **Browser Extension Suite (`implementation/browser-extension`):**
  - Command: `node --test test\extension.test.js`
  - Result: **`10/10 PASS`** (`0` fail, `0` skipped, `188.3159 ms`)
- **Broker EF51 Suite (`implementation/broker`):**
  - Command: `node test\ef51.test.js`
  - Result: **`7/7 PASS`** (`0` fail, `0` skipped, `1943.5054 ms`)
- **User Store & Edge Isolation Confirmed:**
  - `Test-Path "$env:LOCALAPPDATA\Governance\credentials"` -> **`False`** (real user credential store untouched; zero permanent Edge registration or policy changes).
- **Deferred / Not Run in This Task:**
  - `implementation/broker/test/phase1.test.js` was canceled after 60s (`broker.js` itself was unmodified).
  - Permanent Edge HKCU registration and live Edge daily-use verification remain out of scope for `GOV-P2-2.5-IMPL`.
