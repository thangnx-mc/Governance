# GOV-P2-2.5 — Persistent Credential Provisioning Design (Microsoft Edge / Windows CurrentUser)

## 1. Document Metadata & Scope

- **Task ID:** `GOV-P2-2.5`
- **Phase:** `P2 — Component Integration`
- **Baseline Commit:** `c9b84071783a0031cdc150bd12ea601bdc9cb79a`
- **Target Browser:** Microsoft Edge Stable (Windows, current interactive user `CurrentUser`)
- **Mode:** **DESIGN-ONLY** — no source code, Registry, environment variable, DPAPI, or Credential Manager changes were made.
- **Status:** **`COMPLETE`** (design and trade-offs documented; **not** yet approved or implemented).

---

## 2. Current Implementation Trace

### 2.1 Broker Authentication & Role Separation (`implementation/broker/src/broker.js`)

- `startBroker()` (`broker.js:143-166`) configures three distinct Bearer tokens:
  - `BROKER_API_TOKEN` (`worker` role, required).
  - `BROKER_OWNER_TOKEN` (`owner` role, required; must not equal `BROKER_API_TOKEN`).
  - `BROKER_PET_TOKEN` (`pet` role, optional; cannot be empty when configured; `broker.js:164-166` enforces that `petToken` is distinct from both `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN`).
- `authenticateRole()` (`broker.js:185-194`) extracts `Authorization: Bearer <token>` and compares via `timingSafeEqual` in precedence order `owner` -> `worker` -> `pet`.
- `requireRoles()` restricts `pet` to read-only endpoints (`GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`) plus `POST /consumers/pet/{ack,resync}` (both `ack` and `resync` are blocked at the Native Messaging Host allowlist in `host.js:15`).
- `handleRequest()` (`broker.js:197`) rejects any request with an `Origin` header (`403 Forbidden host or origin.`).

### 2.2 Native Messaging Host Credential Retrieval (`implementation/extension-host/`)

- Edge launches `implementation/extension-host/bin/governance-broker-host.cmd`:
  ```bat
  @echo off
  setlocal
  node "%~dp0..\src\host.js" %*
  ```
- `host.js:105` instantiates `createEnvCredentialProvider()` from `src/credential-provider.js:7-22`, which reads `process.env.BROKER_PET_TOKEN` synchronously via `getToken()`.
- `broker-client.js:47-56` calls `credentialProvider.getToken()` before each loopback `GET` to `127.0.0.1:${port}`:
  - When a token is returned, it sends `Authorization: Bearer ${token}` without an `Origin` header.
  - When `null` is returned, it omits `Authorization`, causing Broker to respond `401 Unauthorized.` (mapped to `BrokerClientError('UNAUTHORIZED', 401, ...)`).
- `broker-client.js:11-14` (`redactText`) redacts `Bearer ...`, `whsec_...`, and `sk-...` from errors and `stderr` diagnostics.

### 2.3 Process Identity & Environment Inheritance

- Both the Governance Broker and Microsoft Edge run under the **same interactive Windows user (`CurrentUser`)**; no Windows service or privileged account exists.
- When Edge spawns `governance-broker-host.cmd`, `host.js` inherits Edge's Windows user token (`CurrentUser`), Edge's environment block, and Chromium Native Messaging CLI arguments (`chrome-extension://<id>/ --parent-window=0`).
- During normal Windows login, Edge is launched by Explorer/Start Menu without `BROKER_PET_TOKEN` in its environment, which currently leaves the Host unauthenticated (`401 UNAUTHORIZED`).

---

## 3. Threat Model & Protection Boundaries

### 3.1 Security Requirements

1. **No plaintext persistent secrets** on disk, in the Windows Registry (`HKCU`/`HKLM`), or in CLI arguments.
2. **No credential exposure to Extension JavaScript** (`chrome.storage`, `manifest.json`, popup DOM, or Service Worker messages).
3. **Role isolation:** Only `BROKER_PET_TOKEN` may be accessible to the Native Messaging Host; `BROKER_API_TOKEN` (`worker`) and `BROKER_OWNER_TOKEN` (`owner`) must remain isolated from the Host and Extension.
4. **No secret leakage** into logs, `stderr`, Native Messaging frames, or error messages.

### 3.2 Honest Boundary Analysis for DPAPI `CurrentUser`

- **What DPAPI `CurrentUser` + Restrictive NTFS ACLs Protect Against:**
  - Plaintext credential harvesting from user files, `HKCU\Environment`, `Win32_Process` command lines, browser profiles, or repository backups.
  - Read access by **other non-administrator Windows user accounts** on the same machine (via NTFS DACL excluding other users).
  - Offline disk extraction without the user's Windows login credentials / DPAPI master key.
- **What DPAPI `CurrentUser` Does NOT Protect Against (Explicit Limitation):**
  - **Malicious local processes running under the same Windows `CurrentUser` account.** Any process running as `CurrentUser` can call Windows DPAPI `CryptUnprotectData` directly on the encrypted blob or inspect Host/Broker memory. DPAPI `CurrentUser` is **not** a same-user process isolation boundary.
  - **Compromised/malicious Extension holding the authorized `allowed_origins` ID:** Such an extension can invoke the Host's 4 read-only `pet` operations, though it still cannot read the DPAPI file from browser JS or obtain `worker`/`owner` credentials.
  - **Windows Administrators / `SYSTEM`:** Have full access to user files and process memory.

---

## 4. Options Comparison

| Option | Storage Mechanism | Dependencies | Pros | Cons / Risks | Verdict |
| --- | --- | --- | --- | --- | --- |
| **A. Windows DPAPI (`CurrentUser`) + Restrictive NTFS ACL File** | `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` encrypted via `ProtectedData.Protect(..., CurrentUser)` | Built-in Windows `.NET` / PowerShell (`System.Security.Cryptography`), zero npm native addons | No plaintext on disk/Registry/env; supports atomic write for rotation, file deletion for revocation, and distinct `NOT_PROVISIONED` vs `CORRUPT` errors; easy NTFS ACL hardening | ~150–300 ms one-time `powershell.exe` startup cost per Host session; does not block same-user malware | **RECOMMENDED** |
| **B. Windows Credential Manager (`CredWriteW` / `CredReadW`)** | Generic Credential (`GovernanceBroker/pet`) in Windows Vault | Win32 `advapi32.dll` P/Invoke or native Node C++ addon (`cmdkey.exe` cannot read passwords back) | Native Windows Vault UI integration; DPAPI-backed at rest | Requires Win32 P/Invoke marshalling or native addon; harder to attach atomic metadata/ACLs; same `CurrentUser` threat boundary as Option A | Viable alternative, higher complexity |
| **C. Persistent User Env Var (`HKCU\Environment`) or Plaintext File** | Registry `REG_SZ` or `.env` plaintext file | None | Trivial implementation | Plaintext in Registry/disk; inherited by every unrelated user process; violates design requirements | **REJECTED** |
| **D. Extension Storage / Manifest / Hardcoded Token** | `chrome.storage.local` or source file | None | None | Exposes token to Extension JS / browser profile / repo; breaks trust boundary | **REJECTED** |

---

## 5. Recommended Architecture (Option A)

### 5.1 Storage Layout & Format

- **Directory:** `%LOCALAPPDATA%\Governance\credentials\`
- **File:** `pet-token.dpapi.json`
- **NTFS ACL:** Inheritance disabled; ACEs restricted strictly to `%USERDOMAIN%\%USERNAME%:(F)` and `NT AUTHORITY\SYSTEM:(F)` (no `Authenticated Users`, `Users`, or `Everyone`).
- **Envelope Schema (no plaintext token):**
  ```json
  {
    "version": 1,
    "scope": "CurrentUser",
    "entropyTag": "Governance.Broker.PetToken.v1",
    "keyId": "pet-2026-12-08-01",
    "createdAt": "2026-12-08T00:00:00.000Z",
    "ciphertextBase64": "<DPAPI ProtectedData base64>"
  }
  ```

### 5.2 Host Retrieval Flow (`credential-provider.js` + `host.js` + `broker-client.js`)

1. **Provider Selection:**
   - Default persistent mode: `createDpapiCredentialProvider({ filePath, allowEnvOverride })`.
   - Isolated test compatibility: when `GOVERNANCE_TEST_ENV_TOKEN_OVERRIDE=1` (or explicit `createEnvCredentialProvider` in unit/E2E tests), `BROKER_PET_TOKEN` from controlled test env remains supported without touching the user's real DPAPI store.
2. **Fail-Closed Validation:**
   - File missing -> throw/return structured error `CREDENTIAL_NOT_PROVISIONED` ("PET credential is not provisioned.").
   - Invalid JSON, unexpected schema/scope, or DPAPI `Unprotect` failure -> throw/return `CREDENTIAL_CORRUPT` ("PET credential cannot be decrypted; re-provisioning required.").
   - `broker-client.js` checks credential resolution **before** issuing HTTP requests so missing/corrupt credentials never send unauthenticated probes that mask setup failures as generic `401` errors.
3. **In-Memory Caching & Rotation Reload:**
   - Host caches the decrypted token in memory for the stdio session (never written to disk, logs, or Native Messaging responses).
   - If Broker responds `401 UNAUTHORIZED`, the Host may invalidate its in-memory cache once and re-read `pet-token.dpapi.json` before returning `UNAUTHORIZED`, enabling zero-restart rotation on long-lived Edge sessions.

### 5.3 Broker Synchronization at User Login / Startup

- Both the Broker and Host must share the same `petToken`, while **Edge** must never receive `BROKER_PET_TOKEN` in its environment.
- At Broker startup (Owner-run startup script / wrapper):
  - The Broker startup wrapper reads `pet-token.dpapi.json` via DPAPI `CurrentUser` and passes `BROKER_PET_TOKEN` solely in the **Broker** child process environment (keeping `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN` separate and verified distinct by `broker.js:164-166`).
  - Microsoft Edge is launched normally by Windows with no `BROKER_PET_TOKEN` in its environment.

---

## 6. Provisioning, Rotation, Revocation & Recovery Lifecycle

1. **Provisioning (Create):**
   - Owner runs a dedicated provisioning CLI script (e.g., `implementation/extension-host/bin/provision-pet-credential.ps1` or Node CLI invoking PowerShell `ProtectedData.Protect`).
   - Script generates 32 random bytes (`crypto.randomBytes(32).toString('base64url')`), encrypts with DPAPI `CurrentUser` + entropy `Governance.Broker.PetToken.v1`, writes atomically (`*.tmp` -> rename) to `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`, and applies restrictive NTFS ACLs.
   - Script never prints the generated token to stdout/logs (outputs only `keyId` and file path).
2. **Rotation:**
   - Owner runs the provisioning script with `-Rotate` (or overwrites atomically with a new `keyId` and new CSPRNG token), then restarts/reloads the Broker with the new `BROKER_PET_TOKEN`.
   - Old token immediately fails with Broker `401`; Host refreshes once from `pet-token.dpapi.json` and resumes `200 OK`.
3. **Revocation:**
   - Owner deletes `pet-token.dpapi.json` (and restarts Broker without `BROKER_PET_TOKEN` or with a newly rotated token).
   - Subsequent Host calls fail closed with `CREDENTIAL_NOT_PROVISIONED` (popup displays clear error; `brokerHealth` becomes `ERROR`/`UNKNOWN`; no fallback to `worker`/`owner` tokens).
4. **Missing / Corrupt Recovery:**
   - Operator re-runs the provisioning script to regenerate a fresh token and restarts the Broker. Old tasks/state remain intact; no manual Registry or Edge profile edits are needed.

---

## 7. Files Likely to Change in Future Implementation

- `implementation/extension-host/src/credential-provider.js` — add `createDpapiCredentialProvider` (with `CREDENTIAL_NOT_PROVISIONED` / `CREDENTIAL_CORRUPT` error codes and optional `invalidate()`).
- `implementation/extension-host/src/broker-client.js` — surface `CREDENTIAL_NOT_PROVISIONED` / `CREDENTIAL_CORRUPT` cleanly prior to HTTP call; optional single retry on `401` if provider supports `invalidate()`.
- `implementation/extension-host/src/host.js` — wire default `createDpapiCredentialProvider()` (preserving `createEnvCredentialProvider` when explicitly configured or in isolated test mode).
- `implementation/extension-host/bin/` (new provisioning/rotation/revocation helper script, e.g. `manage-pet-credential.ps1` / `.mjs`).
- `implementation/extension-host/test/host.test.js` — unit & integration tests with mocked/isolated DPAPI provider and temp ACL/file paths.
- `implementation/extension-host/README.md` — document provisioning, rotation, and revocation commands.
- *No changes required* to `implementation/browser-extension/` (Extension remains completely unaware of credentials).

---

## 8. Test Plan & Acceptance Criteria for Future Implementation Task

### 8.1 Automated Tests

1. **Missing file:** `createDpapiCredentialProvider` returns/throws `CREDENTIAL_NOT_PROVISIONED` without spawning HTTP requests.
2. **Corrupt file / wrong entropy:** Returns/throws `CREDENTIAL_CORRUPT`; raw ciphertext/token absent from error message and `stderr`.
3. **Happy path (Windows DPAPI round-trip in temp dir):** Provision -> Host `health` succeeds -> `200 OK` without `BROKER_PET_TOKEN` in Edge/Host env.
4. **Rotation:** Update DPAPI file + restart Broker with new token -> Host invalidates cache on `401`, re-reads DPAPI file, succeeds.
5. **Revocation:** Delete DPAPI file -> Host fails closed with `CREDENTIAL_NOT_PROVISIONED`.
6. **Role isolation:** Verify `pet` token cannot access `owner`/`worker` endpoints (`403 FORBIDDEN`) and `worker`/`owner` tokens are never read by Host.

### 8.2 Acceptance Criteria

- **AC-01:** Edge launched normally (without `BROKER_PET_TOKEN` in Edge env) connects to Broker via Host using DPAPI-encrypted `pet-token.dpapi.json`.
- **AC-02:** Zero plaintext tokens in filesystem, Registry, CLI args, Extension JS, or logs.
- **AC-03:** Restrictive NTFS ACL verified on credential file (`CurrentUser` + `SYSTEM` only).
- **AC-04:** Provisioning, rotation, revocation, and missing/corrupt failure modes verified.
- **AC-05:** `petToken` remains distinct from `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN`.

---

## 9. Unresolved Decisions Requiring Owner / Architect Approval

1. **DPAPI Method:** Approve PowerShell `.NET ProtectedData` (`System.Security.Cryptography`) vs. a compiled native Win32 helper for DPAPI `Protect`/`Unprotect` (PowerShell avoids binary/native-addon build tooling at the cost of ~150–300 ms one-time Host startup latency).
2. **Broker Startup Integration:** Approve how the normal-login Broker startup script loads `pet-token.dpapi.json` (and whether `worker`/`owner` tokens follow an analogous Broker-only DPAPI store in a separate directory).
3. **Permanent Edge Registration & Pinned Extension ID (`GOV-P2-2.6`+):** Approve the permanent `HKCU` Edge Native Messaging registration path and packed/pinned Extension ID before enabling persistent daily use.
