# GOV-P2-3.0 — Owner Console Operational Control Architecture Design

## 1. Document Metadata & Scope

- **Task ID:** `GOV-P2-3.0`
- **Phase:** `P2 — Component Integration` (Design Only)
- **Baseline Commit:** `61cbacefd83a328ea1b731d354149a29fe50bde7`
- **Target Platform:** Windows (current interactive user `CurrentUser`, local-first)
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ARCHITECTURE APPROVAL`**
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

## 5. Area A — Broker Process Lifecycle Design

1. **Duplicate Prevention & Existing Broker Detection:**
   - Before spawning, Console Supervisor checks: (a) `127.0.0.1:5761` TCP + `GET /health`, and (b) `<stateDir>/.broker.lock` (`pid`, `ownerToken`, `startedAt`).
   - If a healthy Broker responds on `5761`: Supervisor **adopts** it in `ATTACHED_EXTERNAL` mode (observability + authenticated API control) without spawning a duplicate process.
   - If `5761` is bound by a non-Broker process (`EADDRINUSE` / non-Broker response): fail closed with `PORT_CONFLICT` guidance.
2. **Process Identity & Ownership Verification Before Termination:**
   - Supervisor tracks its own spawned `childProcess` handle AND cross-checks `.broker.lock` `pid` against `Win32_Process` (`Name -eq 'node.exe'` and `CommandLine` matching `implementation/broker/src/broker.js` or `start-broker-with-pet.js`).
   - Never terminate a PID merely from `.broker.lock` without verifying command-line identity (prevents killing an unrelated process after Windows PID reuse).
3. **Start / Stop / Restart Semantics:**
   - **Start:** Load DPAPI credentials into memory -> spawn Broker child (`windowsHide: true`, distinct `BROKER_API_TOKEN`, `BROKER_OWNER_TOKEN`, `BROKER_PET_TOKEN` in child env only) -> wait for `/health` `200` and `.broker.lock` ownership -> transition UI to `RUNNING (SUPERVISED)`.
   - **Stop (Graceful):** Send controlled shutdown (or `POST /shutdown` authenticated `owner`-only local endpoint / IPC pipe if added to `broker.js`, falling back to verified-PID termination only on timeout), then wait for `.broker.lock` removal and port `5761` release. *(Note: On Windows, `child.kill()` terminates without running Node `SIGINT` handlers; adding a clean local IPC or `owner`-authenticated shutdown hook preserves `.broker.lock` cleanup.)*
   - **Restart:** Atomic `Stop -> verify lock & port closed -> reload DPAPI credentials -> Start`.
4. **Stale `.broker.lock` Handling:**
   - Preserve fail-closed `.broker.lock` behavior in `broker.js`. If `.broker.lock` exists and the recorded PID is dead/non-Broker, surface `STALE_LOCK_DETECTED` in UI and require explicit Owner confirmation before archiving/removing the stale lock.

---

## 6. Area B — Credential Storage & Lifecycle Design

1. **Three Separate DPAPI `CurrentUser` Files under `%LOCALAPPDATA%\Governance\credentials\`:**
   - `owner-token.dpapi.json` (entropy: `Governance.Broker.OwnerToken.v1`, prefix `own_...`)
   - `worker-token.dpapi.json` (entropy: `Governance.Broker.WorkerToken.v1`, prefix `wrk_...`)
   - `pet-token.dpapi.json` (existing, entropy: `Governance.Broker.PetToken.v1`, prefix `pet_...`)
   - Each file enforces protected NTFS DACL (`CurrentUser` SID + `S-1-5-18` `SYSTEM` `FullControl` only) and atomic lockfile-protected writes (`dpapi.js`).
2. **Role Separation & Independence:**
   - Provisioning/rotation helpers validate pairwise inequality (`owner !== worker !== pet`).
   - Console BFF loads `owner-token.dpapi.json` for its own Broker calls, and passes `worker` + `owner` + `pet` tokens solely to the spawned Broker child process env. Native Messaging Host and Edge Extension continue to access **only** `pet-token.dpapi.json`.
   - Zero plaintext tokens in browser JS, DOM, CLI arguments, logs, reports, or Git.
3. **Lifecycle & Limitations:**
   - **Provision / Rotate / Revoke:** Manual Owner-triggered operations only (no automatic rotation/revocation). Rotation/revocation of `worker` or `owner` tokens requires Broker restart to take effect server-side (same explicit semantics as `GOV-P2-2.5-C1`).
   - **Backup / Recovery Limitation:** DPAPI `CurrentUser` blobs are bound to the Windows user's DPAPI Master Key; if the Windows user profile/SID is lost without password/key backup, blobs are unrecoverable and must be re-provisioned. Same-user malicious processes remain outside DPAPI `CurrentUser`'s isolation boundary.

---

## 7. Area C — Owner Authentication & Control Security

1. **Bootstrap & Session Authentication on `127.0.0.1:5762`:**
   - On Console startup, BFF generates a 256-bit ephemeral `sessionSecret` and a single-use 256-bit `bootstrapCode` in memory.
   - BFF launches the desktop window at `http://127.0.0.1:5762/auth/bootstrap?code=<bootstrapCode>` (or passes via a local temp file/URL immediately exchanged and stripped via `history.replaceState`).
   - `/auth/bootstrap` validates the single-use `code` (expires in 30s, 1-time use), sets `Set-Cookie: gov_session=<hmacToken>; HttpOnly; SameSite=Strict; Path=/`, and redirects to `/`.
   - All `/api/*` endpoints (both `GET` and `POST`) require a valid `gov_session` cookie (rejecting unauthenticated local processes on `127.0.0.1:5762` with `401`).
2. **CSRF & Confused-Deputy Prevention:**
   - All mutating Console endpoints (`POST /api/broker/start|stop|restart`, `POST /api/tasks/:id/approve|cancel`, `POST /api/queue/pause|resume`, `POST /api/credentials/*`) require:
     1. Valid `HttpOnly` `gov_session` cookie.
     2. `Origin` header matching `http://127.0.0.1:<port>` (or `http://localhost:<port>`), rejecting `origin === undefined` on mutations.
     3. Custom `X-Governance-CSRF: <csrfToken>` header bound to the session (obtained from authenticated `GET /api/session`), preventing HTML form / simple-request CSRF.
3. **Explicit Owner Confirmation:**
   - Destructive or state-changing actions (`Stop Broker`, `Restart Broker`, `Clear Stale Lock`, `Rotate/Revoke Credential`, `Pause/Resume Queue`, `Approve/Cancel Task`) require an explicit UI confirmation dialog and `{ confirm: true }` payload before BFF executes or forwards to Broker.

---

## 8. Areas D & E — Owner Console UI & Windows Desktop Packaging

1. **UI Dashboard Modules:**
   - **Broker Lifecycle & Health Card:** State (`STOPPED` / `STARTING` / `RUNNING_SUPERVISED` / `ATTACHED_EXTERNAL` / `ERROR`), PID, port `5761`, queue `paused` badge, `Start` / `Stop` / `Restart` buttons.
   - **Extension & Native Messaging Card:** Read-only inspection of `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`, manifest file existence, and Extension ID (`oedbgdahjdbpahemcfnmjcleccdhlgpi`).
   - **Credential Status Card:** Provisioned/Missing/Corrupt status, `keyId`, `createdAt`, and ACL health for `owner`, `worker`, and `pet` DPAPI files (never displaying secret values).
   - **Task Monitor & Event Timeline:** Existing sanitized views extended with Owner-confirmed task/queue actions (`Approve`, `Cancel`, `Pause/Resume`) once authorized in implementation.
   - **Diagnostics & Recovery Panel:** Actionable recovery steps for `PORT_CONFLICT`, `STALE_LOCK_DETECTED`, `CREDENTIAL_NOT_PROVISIONED`, and `CREDENTIAL_CORRUPT`.
2. **Windows Desktop Packaging Recommendation:**
   - **Recommended:** **Edge App Mode (`msedge.exe --app=http://127.0.0.1:5762/auth/bootstrap?code=...`)** launched by a lightweight Node/VBScript/`.vbs` (or `wscript.exe`) Desktop/Start Menu shortcut so **zero CMD/PowerShell window** appears for ordinary Owner operation, with zero new npm dependencies.
   - **Deferred Alternative:** Node Single Executable Application (SEA) or Electron/Tauri wrapper if standalone installer/auto-update is later required (currently unnecessary complexity and SmartScreen signing overhead).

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

1. **Graceful Broker Shutdown Mechanism:** Windows `child.kill()` does not run Node `SIGINT` cleanup for `.broker.lock`; recommend adding an `owner`-authenticated `POST /shutdown` (or local named-pipe signal) in `broker.js`.
2. **Packaging Choice:** Approve **Edge App Mode + hidden shortcut** (zero dependencies) vs. heavy Electron/SEA binary packaging.
3. **Credential Provisioning Scope:** Approve extending DPAPI `CurrentUser` storage to `owner-token.dpapi.json` and `worker-token.dpapi.json` (still subject to the same-user threat boundary).
4. **Canonical Docs Sync:** Approve updating `docs/ROADMAP.md` and `docs/ARCHITECTURE.md` in a subsequent doc-sync task to reflect completed `P2` milestones.
