# GOV-P2-3.0 — Owner Console Operational Control Architecture Design

## 1. Document Metadata & Scope

- **Task ID:** `GOV-P2-3.0` (updated with `GOV-P2-3.0-C1` and `GOV-P2-3.0-C1-R1` corrections)
- **Phase:** `P2 — Component Integration` (Design Only)
- **Baseline Commit:** `d019ed19ee79015dc12e77d3c61f5ad610065031`
- **Target Platform:** Windows (current interactive user `CurrentUser`, local-first)
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**
- **Scope Guardrails:** Design-only; zero source-code, credential, Registry, Edge, or machine modifications. No Windows service, automatic startup, unattended Runner, Chrome/Opera GX expansion, or automatic credential rotation/revocation.

---

## 2. Current Implementation Trace & Documentation Discrepancies

### 2.1 Observed Implementation (`[FACT]`)

- **Owner Console (`implementation/owner-console/`):**
  - `src/server.js`: Zero-dependency HTTP server + read-only BFF bound to `127.0.0.1:5762` (`OWNER_CONSOLE_PORT`). Enforces `isAllowedHost()` (`127.0.0.1:<port>` / `localhost:<port>`) and `isAllowedOrigin()` (`server.js:63-68`, permitting `origin === undefined` or same-origin), plus CSP `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'` (`server.js:37`) and `x-frame-options: DENY`.
  - Routes (`server.js:483-518`): Static `/`, `/styles.css`, `/app.js`; read-only `/api/overview`, `/api/connections`, `/api/tasks`, `/api/events`, and `POST /api/diagnostics/run` (fixed 3-check read-only allowlist).
  - `src/broker-client.js`: Loopback `GET`-only client to `127.0.0.1:5761` using `process.env.BROKER_OWNER_TOKEN` without an `Origin` header.
  - `src/sanitize.js` & `public/app.js`: Redacts secrets and renders DOM strictly via `textContent`.
- **Governance Broker (`implementation/broker/`):**
  - `src/broker.js`: Loopback HTTP server (`127.0.0.1:5761`), `.broker.lock` exclusive state-dir lock (`{ lockVersion, pid, hostId, startedAt, ownerToken }`), `timingSafeEqual` Bearer auth (`owner`, `worker`, `pet`), `Origin` rejection (`403`), and role-bounded endpoints.
  - `bin/start-broker-with-pet.js`: Loads DPAPI `petToken` into Broker memory while reading `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN` from `process.env`.
- **Extension Host & Edge Integration (`implementation/extension-host/`, `implementation/browser-extension/`):**
  - `src/dpapi.js`, `src/credential-provider.js`, `bin/manage-pet-credential.js`: Async Windows DPAPI (`CurrentUser`) encrypted PET token at `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` with exact `CurrentUser` + `SYSTEM` (`S-1-5-18`) `FullControl` NTFS DACLs.
  - `GOV-P2-2.6-EDGE-PRODUCTION-SETUP`: Permanent Edge `Default` profile extension (`oedbgdahjdbpahemcfnmjcleccdhlgpi`) and `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` verified.

### 2.2 Discrepancies Between Canonical Docs and Actual Implementation

1. **`docs/ROADMAP.md:13, 47`:** Still lists `P2 — Component Integration` as `[UNSTARTED — NOT AUTHORIZED]` and `Extension EXT-01–EXT-04 (NOT VERIFIED)` / `broker-mcp.js (NOT VERIFIED)`. In reality, `GOV-P2-1.1`–`1.2` verified `broker-mcp.js` read-only calls and `GOV-P2-2.0`–`2.6` implemented and verified the Edge MV3 Extension, Native Messaging Host, DPAPI PET credential store, and permanent Edge registration.
2. **`docs/ARCHITECTURE.md:5-19`:** Still depicts `Browser Extension -> HTTP loopback -> Broker` and `Antigravity + broker-mcp.js: [NOT VERIFIED]`, whereas the implemented `P2` transport is `Browser Extension (MV3) -> Native Messaging Host (stdio, com.governance.broker_bridge) -> Governance Broker (127.0.0.1:5761)`.

---

## 3. Verified Gaps & Security Limitations (`[CURRENT BASELINE]`)

1. **Unauthenticated Local Read APIs (`docs/SECURITY.md:20`, `server.js:65`):** Any same-machine process reaching `127.0.0.1:5762` without an `Origin` header can read `/api/*` and trigger `/api/diagnostics/run`. Adding mutating controls without Owner Console authentication would expose Broker control to arbitrary local processes.
2. **Ephemeral Env-Only `BROKER_API_TOKEN` & `BROKER_OWNER_TOKEN`:** Unlike `BROKER_PET_TOKEN` (DPAPI), worker and owner tokens have no persistent local store (`GOV-P2-2.6-R1`), forcing manual PowerShell/CMD env injection on every startup.
3. **No Broker Process Lifecycle Management:** Owner Console cannot start, stop, restart, or detect port conflicts / `.broker.lock` state for the Broker; operators must use CLI terminals.
4. **No Extension / Native Messaging / Credential Visibility:** Owner Console displays `Broker stdio MCP`, `AgentLoop`, and `Antigravity Desktop` as `UNKNOWN`, and has no view of Edge Native Messaging registration or DPAPI credential provisioning status.
5. **DPAPI `CurrentUser` Boundary:** DPAPI `CurrentUser` + NTFS ACLs protect against plaintext leaks and other Windows users, **not** against malicious processes running under the same `CurrentUser` account.

---

## 4. Proposed Architecture & Component Boundaries

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ Owner Desktop Window (Edge --app=http://127.0.0.1:5762, Session Cookie)  │
│  - Zero tokens in DOM/JS; X-Governance-CSRF header on mutations          │
└───────────────────────────────┬──────────────────────────────────────────┘
                                │ Loopback HTTP + Session Auth + CSRF
                                ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Owner Console BFF & Supervisor (127.0.0.1:5762, Node.js)                 │
│  - Owns Console Session Auth & CSRF enforcement                          │
│  - Supervises Broker child process (Start / Stop / Restart / Adopt)      │
│  - Reads owner-token.dpapi.json (for BFF->Broker) & passes worker/owner/ │
│    pet DPAPI tokens strictly to Broker child process                     │
│  - Inspects HKCU Edge Native Messaging & DPAPI status (read-only)        │
└───────────────┬───────────────────────────────┬──────────────────────────┘
                │ Child Process Supervision     │ Loopback HTTP (no Origin,
                │ (env/stdio, PID-verified)     │ Bearer ownerToken)
                ▼                               ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ Governance Broker (127.0.0.1:5761) ◄── Sole Orchestration & RBAC         │
│  - .broker.lock state lock, task queue, leases, events, webhooks         │
└───────────────────────────────▲──────────────────────────────────────────┘
                                │ Native Messaging (stdio) + pet-token.dpapi.json
┌───────────────────────────────┴──────────────────────────────────────────┐
│ Edge Extension (oedbgdahjdbpahemcfnmjcleccdhlgpi) -> Native Messaging    │
│ Host (com.governance.broker_bridge) [Read-Only PET Role, Unchanged]      │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Broker-Centrality Preserved:** All task/queue mutations (`pause`, `resume`, `approve`, `cancel`, `create`) continue to execute solely inside `broker.js` via authenticated `owner` REST calls. Console BFF never directly edits `tasks.json` or `events` and never bypasses Broker RBAC.

---

## 5. Area A — Broker Process Lifecycle Design (`C1-03` & `C1-04` Corrected)

1. **Lock Ownership vs. Broker Authentication (`C1-03`):**
   - `.broker.lock` `ownerToken` (`broker.js:37, 50-55`) is strictly a **16-byte random lock-ownership nonce** (`crypto.randomBytes(16).toString('hex')`) used by `releaseLockIfOwned()` (`broker.js:14-32`) so one Broker instance cannot delete another instance's lockfile.
   - `.broker.lock` `ownerToken` is **not** `BROKER_OWNER_TOKEN` and must **never** be used as an HTTP authentication credential.
   - Lock ownership, Broker HTTP API authentication (`Authorization: Bearer <BROKER_OWNER_TOKEN>`), PID identity (`Win32_Process` `Name -eq 'node.exe'` and `CommandLine` matching `broker.js` / `start-broker-with-pet.js`), and OS process ownership (`CurrentUser` SID) are verified independently.
2. **Duplicate Prevention, Authenticated Adoption, & Ownership Boundaries (`C1-04`):**
   - Before spawning, Console Supervisor checks `127.0.0.1:5761`, `<stateDir>/.broker.lock`, and `Win32_Process`.
   - **Authenticated Broker Adoption (`ATTACHED_EXTERNAL`):** Supervisor adopts an existing listener on `5761` **only** after:
     1. Authenticated `GET /health` using `owner-token.dpapi.json` succeeds (`200` + expected schema), AND
     2. `.broker.lock` `pid` matches a live `Win32_Process` owned by `CurrentUser` whose command line is Governance Broker.
   - If `5761` is bound by a non-Broker or unauthenticated listener (`EADDRINUSE` / `401` / non-Governance response): fail closed with `PORT_CONFLICT` guidance; never terminate an unknown process.
   - **`SUPERVISED` vs. `ATTACHED_EXTERNAL`:**
     - `SUPERVISED`: Spawned by this Console Supervisor instance (holds `ChildProcess` handle). Stop/Restart allowed with explicit Owner confirmation.
     - `ATTACHED_EXTERNAL`: Started outside this Console instance. Supervisor **must never** automatically stop or restart an externally owned Broker merely because it occupies port `5761`. Stop/Restart is refused by default unless the Owner completes an explicit **ownership-transfer / confirmed-stop** prompt after PID + `CurrentUser` + `CommandLine` verification.
3. **Start / Graceful Stop / Restart Semantics (`C1-04`):**
   - **Start:** Load DPAPI credentials into memory -> spawn Broker child (`windowsHide: true`, distinct `BROKER_API_TOKEN`, `BROKER_OWNER_TOKEN`, `BROKER_PET_TOKEN` in child env only) -> wait for authenticated `/health` `200` and `.broker.lock` -> transition UI to `RUNNING (SUPERVISED)`.
   - **Graceful Shutdown Prerequisite:** Because Windows `child.kill()` terminates without running Node `SIGINT` handlers, an `owner`-authenticated `POST /shutdown` (loopback-only, no `Origin`) or local IPC shutdown hook in `broker.js` invoking `broker.close()` and releasing `.broker.lock` **must** be implemented and verified before enabling `Stop` / `Restart` in the UI. Verified-PID termination is permitted only as an Owner-confirmed fallback if graceful shutdown times out.
   - **Restart:** Atomic `Graceful Stop -> verify .broker.lock & port 5761 closed -> reload DPAPI credentials -> Start`.
4. **Stale `.broker.lock` & PID Reuse Handling:**
   - Preserve fail-closed `.broker.lock` behavior in `broker.js`. If `.broker.lock` exists and the recorded PID is dead or belongs to a non-Broker process (PID reuse), surface `STALE_LOCK_DETECTED` and require explicit Owner confirmation before archiving/removing the stale lock.

---

## 6. Area B — Credential Storage & Lifecycle Design (`C1-02` Corrected)

1. **Three Separate DPAPI `CurrentUser` Files under `%LOCALAPPDATA%\Governance\credentials\`:**
   - `owner-token.dpapi.json` (entropy: `Governance.Broker.OwnerToken.v1`, prefix `own_...`)
   - `worker-token.dpapi.json` (entropy: `Governance.Broker.WorkerToken.v1`, prefix `wrk_...`)
   - `pet-token.dpapi.json` (existing, entropy: `Governance.Broker.PetToken.v1`, prefix `pet_...`)
   - Each file enforces protected NTFS DACL (`CurrentUser` SID + `S-1-5-18` `SYSTEM` `FullControl` only) and atomic lockfile-protected writes (`dpapi.js`).
2. **Exact Pairwise Distinctness & Constant-Time Validation (`C1-02` & `C1-R1-02`):**
   - Each role token must be generated independently using CSPRNG (`crypto.randomBytes(32)`).
   - Logical distinctness requirements are: `owner != worker`, `owner != pet`, and `worker != pet` (notation only, not `!==` runtime comparison).
   - **Constant-Time Validation Mechanism:**
     1. Validate non-empty string type, expected prefix/format, and byte-length bounds before comparison.
     2. Convert each token to a fixed-length digest (or equal-length UTF-8 `Buffer` after checking `Buffer.byteLength(a, 'utf8') === Buffer.byteLength(b, 'utf8')`) and compare using **`crypto.timingSafeEqual()`**.
     3. Independently evaluate all three pairs: `(owner, worker)`, `(owner, pet)`, and `(worker, pet)`.
     4. Fail closed before provisioning, rotation, or Broker startup if any format check fails or any pair collides.
   - Keep the existing `broker.js:161-166` startup validation (`timingSafeEqual`) unchanged.
   - Console BFF loads `owner-token.dpapi.json` for its own Broker calls, and passes `worker` + `owner` + `pet` tokens solely to the spawned Broker child process env. Native Messaging Host and Edge Extension continue to access **only** `pet-token.dpapi.json`.
   - Zero plaintext tokens in browser JS, DOM, CLI arguments, logs, reports, or Git.
3. **Lifecycle & Limitations:**
   - **Provision / Rotate / Revoke:** Manual Owner-triggered operations only (no automatic rotation/revocation). Rotation/revocation of `worker`, `owner`, or `pet` tokens requires Broker restart to take effect server-side (same explicit semantics as `GOV-P2-2.5-C1`).
   - **Backup / Recovery Limitation:** DPAPI `CurrentUser` blobs are bound to the Windows user's DPAPI Master Key; if the Windows user profile/SID is lost without password/key backup, blobs are unrecoverable and must be re-provisioned. Same-user malicious processes remain outside DPAPI `CurrentUser`'s isolation boundary.

---

## 7. Area C — Owner Authentication & Control Security (`C1-01` & `C1-R1-01` Corrected)

1. **Secure Local Bootstrap Channel & Sole Unauthenticated `/api/*` Exception (`C1-R1-01`):**
   - **`POST /api/auth/bootstrap` is the sole unauthenticated session-establishment exception** under `/api/*`. All other `/api/*` endpoints (`GET` and `POST`, including `/api/session` and all operational/control routes) strictly require an active, verified `gov_session` cookie (`401` otherwise).
   - **Non-Circular Launcher / BFF / Browser Exchange Flow:**
     1. *Launcher -> BFF:* The Windows desktop launcher spawns Console BFF (`windowsHide: true`, zero secrets in CLI args or env) and opens a `CurrentUser`-ACL-restricted Windows Named Pipe (`\\.\pipe\governance-console-bootstrap-<pid>`).
     2. *BFF -> Launcher:* Console BFF generates a single-use CSPRNG `bootstrapCode` (`60s` TTL) in memory, retains its SHA-256 digest (fixed 32-byte Buffer) for constant-time verification, sends the plaintext `bootstrapCode` **solely** to the Launcher over the Named Pipe, and closes the pipe.
     3. *Launcher -> Owner & Edge:* Launcher opens `msedge.exe --app=http://127.0.0.1:5762/` (clean URL, zero query params or CLI secrets) and presents `bootstrapCode` to the Owner via a native Windows prompt/dialog.
     4. *Owner/Browser -> BFF:* When unauthenticated, `/` renders the local Unlock form; the Owner submits `bootstrapCode` via `POST /api/auth/bootstrap` (`Content-Type: application/json`, body `{ code }`). BFF validates and issues `Set-Cookie: gov_session=<hmacToken>; HttpOnly; SameSite=Strict; Path=/`.
   - **Mandatory Protections on `POST /api/auth/bootstrap`:**
     1. `POST` method only, `application/json` body only (reject `GET`, URL query parameters, and non-JSON payloads).
     2. Exact allowed `Origin` validation (`http://127.0.0.1:<port>` or `http://localhost:<port>`); reject missing (`origin === undefined`) or unexpected `Origin` (`403`).
     3. Constant-time comparison (`crypto.timingSafeEqual` on equal-length SHA-256 digests) against the single-use, unexpired in-memory `bootstrapCode`.
     4. `60`-second expiration TTL and maximum `3` failed attempts before permanently invalidating the code.
     5. Replay rejection (`401`) and fail-closed cleanup (purge code from memory immediately upon successful exchange, expiry, or attempt exhaustion).
     6. Zero bootstrap secrets in URLs, CLI arguments, browser history, or logs.
     7. Uniform generic `401` error response (`"Invalid or expired bootstrap code."`) that never leaks whether a submitted code was close, partially valid, expired, or replayed.
   - **Trust Boundary & Same-User Limitation:**
     - Prevents leakage via browser history, URL bar/Referer, `Win32_Process` command lines, and cross-origin/external-tab requests.
     - Explicitly does **not** block a malicious process running under the same Windows `CurrentUser` from inspecting the user's Named Pipe, Edge process memory, or browser cookies.
2. **CSRF & Confused-Deputy Prevention:**
   - All mutating Console endpoints (`POST /api/broker/start|stop|restart`, `POST /api/tasks/:id/approve|cancel`, `POST /api/queue/pause|resume`, `POST /api/credentials/*`) require:
     1. Valid `HttpOnly` `gov_session` cookie.
     2. `Origin` header matching `http://127.0.0.1:<port>` (or `http://localhost:<port>`), rejecting `origin === undefined` on mutations.
     3. Custom `X-Governance-CSRF: <csrfToken>` header bound to the session (obtained from authenticated `GET /api/session`), preventing HTML form / simple-request CSRF.
3. **Explicit Owner Confirmation:**
   - Destructive or state-changing actions (`Stop Broker`, `Restart Broker`, `Transfer/Stop External Broker`, `Clear Stale Lock`, `Rotate/Revoke Credential`, `Pause/Resume Queue`, `Approve/Cancel Task`) require an explicit UI confirmation dialog and `{ confirm: true }` payload before BFF executes or forwards to Broker.

---

## 8. Areas D & E — Owner Console UI & Windows Desktop Packaging (`C1-05` Corrected)

1. **UI Dashboard Modules:**
   - **Broker Lifecycle & Health Card:** State (`STOPPED` / `STARTING` / `RUNNING_SUPERVISED` / `ATTACHED_EXTERNAL` / `ERROR`), PID, port `5761`, queue `paused` badge, `Start` / `Stop` / `Restart` buttons (with `Stop`/`Restart` gated on `SUPERVISED` mode + graceful shutdown support).
   - **Extension & Native Messaging Card:** Read-only inspection of `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`, manifest file existence, and Extension ID (`oedbgdahjdbpahemcfnmjcleccdhlgpi`).
   - **Credential Status Card:** Provisioned/Missing/Corrupt status, `keyId`, `createdAt`, and ACL health for `owner`, `worker`, and `pet` DPAPI files (never displaying secret values).
   - **Task Monitor & Event Timeline:** Existing sanitized views extended with Owner-confirmed task/queue actions (`Approve`, `Cancel`, `Pause/Resume`) once authorized in implementation.
   - **Diagnostics & Recovery Panel:** Actionable recovery steps for `PORT_CONFLICT`, `STALE_LOCK_DETECTED`, `CREDENTIAL_NOT_PROVISIONED`, and `CREDENTIAL_CORRUPT`.
2. **Windows Desktop Packaging Accuracy (`C1-05`):**
   - **Explicit Classification:** **Edge App Mode (`msedge.exe --app=http://127.0.0.1:5762/`) is a browser-hosted application window, NOT a standalone `.exe`.**
   - **Runtime Dependencies:** Requires both **Microsoft Edge Stable (`msedge.exe`)** and **local Node.js (`node.exe` v24+)** running the Owner Console BFF.
   - **Zero-Console Shortcut Launch & Unavailable-Runtime Recovery:**
     - Desktop / Start Menu `.lnk` shortcut invokes `wscript.exe` (hidden VBScript/JS launcher) which spawns `node.exe` (`windowsHide: true`, zero CMD/PowerShell window), waits for `127.0.0.1:5762` readiness, and launches `msedge.exe --app=http://127.0.0.1:5762/` (clean URL, zero secrets).
     - **Recovery if Edge or Node.js is unavailable:** If `node.exe` is missing, the launcher displays a native Windows `Popup` error instructing the Owner to install/restore Node.js and exits cleanly; if `msedge.exe` is missing, the launcher notifies the Owner and falls back to opening `http://127.0.0.1:5762/` in the default Windows browser (without `--app` chrome).
   - **Deferred Alternatives:** Node Single Executable Application (SEA), Electron, or Tauri remain deferred alternatives unless future distribution requirements justify binary bundling and SmartScreen code-signing overhead.

---

## 9. Failure & Recovery Scenarios

| Scenario | Detection | Fail-Closed Behavior & Owner Recovery |
| --- | --- | --- |
| Port `5761` used by non-Broker | `EADDRINUSE` / non-Governance `/health` | Refuse start (`PORT_CONFLICT`); display owning PID if inspectable; never kill unknown process. |
| Stale `.broker.lock` after crash | `STATE_DIR_LOCKED` + dead/non-Broker PID | Refuse silent unlock; show lock PID/timestamp; allow Owner-confirmed stale-lock archive & retry. |
| Missing/Corrupt DPAPI file | `CREDENTIAL_NOT_PROVISIONED` / `CREDENTIAL_CORRUPT` | Refuse Broker start; display exact role (`owner`/`worker`/`pet`) needing provisioning/re-provision. |
| Unauthenticated local `/api/*` probe | Missing/invalid `gov_session` or `X-Governance-CSRF` | Return `401`/`403`; zero Broker state or token exposure. |

---

## 10. Phased Implementation Plan & Acceptance Criteria

1. **`P2-3.1` — Console Session Auth & CSRF Hardening:** Implement `gov_session` cookie + single-use bootstrap + `X-Governance-CSRF` on `127.0.0.1:5762`; reject unauthenticated `/api/*`.
2. **`P2-3.2` — Multi-Role DPAPI Credential Store (`owner` & `worker`):** Extend `dpapi.js` + CLI for `owner-token.dpapi.json` and `worker-token.dpapi.json` with strict distinctness & exact `FullControl` ACLs.
3. **`P2-3.3` — Broker Lifecycle Supervisor & Operational UI:** Add PID-verified Start/Stop/Restart, graceful Broker shutdown hook, Extension/Native Messaging status card, and Owner-confirmed mutating controls.
4. **`P2-3.4` — Windows Shortcut & App-Mode Packaging:** Add zero-console desktop shortcut launcher (`msedge.exe --app=...`) and E2E verification.

---

## 11. Risks, Trade-offs & Decisions Requiring Owner Approval

### Technical Recommendations (Design Baseline)
- **Bootstrap:** Named Pipe (`CurrentUser` ACL) + `POST /api/auth/bootstrap` body exchange with `gov_session` (`HttpOnly; SameSite=Strict`) + `X-Governance-CSRF` (zero URL/CLI secrets).
- **Credential Distinctness:** Independent CSPRNG generation + constant-time pairwise inequality (`owner !== worker`, `owner !== pet`, `worker !== pet`).
- **Broker Adoption & Shutdown:** Authenticated adoption (`ATTACHED_EXTERNAL`) separated from `SUPERVISED`; graceful `POST /shutdown` (or IPC) required before enabling `Stop`/`Restart`.
- **Desktop Packaging:** Browser-hosted Edge App Mode (`msedge.exe --app=http://127.0.0.1:5762/`) via hidden `wscript.exe` shortcut with Node/Edge missing-runtime recovery.

### Decisions Requiring Explicit Owner Approval
1. **Graceful Broker Shutdown Mechanism:** Approve adding an `owner`-authenticated `POST /shutdown` (or local IPC shutdown hook) in `broker.js` so `.broker.lock` is cleanly released on Windows `Stop`/`Restart`.
2. **Packaging Choice:** Approve browser-hosted **Edge App Mode + hidden shortcut** (depends on Edge + Node.js) vs. standalone `.exe` packaging (Node SEA / Electron / Tauri).
3. **Credential Provisioning Scope:** Approve extending DPAPI `CurrentUser` storage to `owner-token.dpapi.json` and `worker-token.dpapi.json` (retaining same-user threat limitation).
4. **Canonical Docs Sync:** Approve updating `docs/ROADMAP.md` and `docs/ARCHITECTURE.md` in a subsequent doc-sync task to reflect completed `P2` milestones.
