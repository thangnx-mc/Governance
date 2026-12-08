# Governance Owner Console (`OWNER-CONSOLE` — Operational Control & Observability)

Zero-dependency local-first Node.js HTTP server + Operational UI bound to `127.0.0.1:5762`, managing the local Governance Broker (`127.0.0.1:5761`) lifecycle and inspecting Broker state without sending `Origin` headers or exposing credentials to browser JavaScript.

## Run (Windows Launcher & Packaging — `GOV-P2-3.4`)

- **Windows GUI Launcher:** `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (compiled via `packaging/build-launcher.ps1` with `/target:winexe` and `packaging/governance.ico`; zero console window).
- **Install / Upgrade (Owner-authorized):**
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File implementation\owner-console\packaging\install-governance.ps1
  # Installs to %LOCALAPPDATA%\Governance\App and creates Desktop/Start Menu Governance.lnk shortcuts.
  # Preserves %LOCALAPPDATA%\Governance\credentials\, Broker state, Edge Registry, and Edge profile.
  ```
- **Uninstall (Preserves State & Credentials):**
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File implementation\owner-console\packaging\uninstall-governance.ps1
  ```
- **Node.js CLI Launcher (Development / Isolated Testing):**
  ```powershell
  Set-Location C:\PROJECT\Governance\implementation\owner-console
  node bin\launch-owner-console.js
  # Validates installation & Node.js/Edge dependencies, enforces single-instance lock,
  # starts server.js (windowsHide: true), reads single-use bootstrap code via Named Pipe,
  # opens Edge App Mode with clean URL, and displays the code in a native Windows dialog.
  ```
- **Future Native Desktop Migration Boundary:** See [NATIVE-DESKTOP-MIGRATION.md](docs/NATIVE-DESKTOP-MIGRATION.md).

Environment variables:
- `OWNER_CONSOLE_PORT` (optional, default `5762`)
- `BROKER_PORT` (optional, default `5761`)
- `BROKER_STATE_DIR` (optional, default `implementation/broker/state`)
- `BROKER_OWNER_TOKEN` (optional fallback for tests; in production, Owner Console loads `owner-token.dpapi.json` directly from DPAPI store)

## Broker Lifecycle Supervisor (`GOV-P2-3.3`)

### Lifecycle State Machine

Explicit deterministic states:
- `STOPPED` — No Broker listener, no `.broker.lock`, and all required DPAPI credentials are provisioned.
- `STARTING` — Child process spawned; awaiting lock, process identity, and authenticated `GET /health`.
- `RUNNING_SUPERVISED` — Child process spawned and owned by this Supervisor instance, with verified process identity, lock, listener, and authenticated `/health`.
- `ATTACHED_EXTERNAL` — Authenticated Governance Broker detected on the configured port and verified, started outside this Supervisor instance.
- `STOPPING` — Graceful `POST /shutdown` sent for a supervised Broker; awaiting exit, port close, and `.broker.lock` release.
- `RESTARTING` — Executing verified stop -> credential reload/revalidation -> supervised spawn/verify sequence.
- `PORT_CONFLICT` — Listener on `BROKER_PORT` failed Governance Broker identity or authenticated `/health` verification.
- `STALE_LOCK_DETECTED` — `.broker.lock` exists with a dead PID, reused PID, or non-Broker process and no active Broker on the port.
- `CREDENTIAL_ERROR` — Missing, corrupt, or ACL-invalid DPAPI credential (`owner`, `worker`, or `pet`).
- `ERROR` — Startup failure, premature exit, or unexpected supervised crash.

### Start, Stop, and Restart Sequences

- **Start (`POST /api/broker/start` with `{ confirm: true }`):** Verifies session/Origin/CSRF, acquires exclusive Supervisor operation lock, inspects port/lock/processes, loads and validates `owner`, `worker`, and `pet` DPAPI credentials (format + pairwise distinctness + NTFS ACLs), spawns `node.exe implementation/broker/src/broker.js` with `windowsHide: true`, zero tokens in CLI args, and minimal child env (`BROKER_PORT`, `BROKER_STATE_DIR`, `BROKER_API_TOKEN`, `BROKER_OWNER_TOKEN`, `BROKER_PET_TOKEN`), then verifies `.broker.lock`, `Win32_Process` identity, and authenticated `GET /health`.
- **Stop (`POST /api/broker/stop` with `{ confirm: true }`):** Allowed normally only for `RUNNING_SUPERVISED`. Re-verifies process identity, sends owner-authenticated `POST /shutdown` (no `Origin` header), waits for process exit, listener close, and `.broker.lock` release. If graceful shutdown times out (`GRACEFUL_SHUTDOWN_TIMEOUT`), refuses silent kill and requires explicit Owner-confirmed fallback (`forceAfterTimeout: true`) with immediate identity re-verification.
- **Restart (`POST /api/broker/restart` with `{ confirm: true }`):** Allowed only for `RUNNING_SUPERVISED`. Performs verified graceful stop -> reloads & revalidates all 3 DPAPI credentials -> spawns & verifies new supervised Broker.

### Process Identity & External Broker Ownership

- Process identity is verified using multiple independent signals: `.broker.lock` PID/timestamp, `Win32_Process` (`ProcessId`, `Name`, `ExecutablePath`, `CommandLine`, `CreationDate`), `GetOwnerSid()` matching `CurrentUser` SID, PID-reuse check (`CreationDate` vs `lock.startedAt` and command line), and owner-authenticated `GET /health`.
- `ATTACHED_EXTERNAL` Brokers allow read-only inspection and refuse ordinary Stop/Restart (`403`). Explicit external stop (`allowExternalStop: true`, `confirm: true`) re-verifies full process identity immediately before sending `POST /shutdown` and refuses if identity changed.

### Stale-Lock Recovery

- `.broker.lock` `ownerToken` is strictly a lock-ownership nonce, never accepted for HTTP authentication.
- Stale locks are never silently deleted. `POST /api/broker/recover-stale-lock` (`{ confirm: true }`) rechecks port inactivity and PID death/reuse immediately before mutation, archives `.broker.lock` to `.broker.lock.stale.<timestamp>.bak`, and unlinks `.broker.lock`.

### Error Codes & Recovery Guidance

- `PORT_CONFLICT`: Stop conflicting listener or change `BROKER_PORT`.
- `CREDENTIAL_NOT_PROVISIONED`: Provision missing role via `implementation/extension-host/bin/manage-credential.js provision --role <owner|worker|pet>`.
- `CREDENTIAL_CORRUPT`: Re-provision/rotate corrupt role credential via `manage-credential.js`.
- `CREDENTIAL_ACL_INVALID`: Repair NTFS DACLs so only `CurrentUser` and `SYSTEM` (`S-1-5-18`) have `FullControl`.
- `STATE_DIR_LOCKED` / `STALE_LOCK_DETECTED`: Inspect `.broker.lock` and run Owner-confirmed stale-lock recovery.
- `PROCESS_IDENTITY_MISMATCH`: Process PID/executable/commandLine/SID failed verification; action refused fail-closed.
- `AUTHENTICATION_FAILED`: Verify `owner-token.dpapi.json` matches the running Broker.
- `GRACEFUL_SHUTDOWN_TIMEOUT` / `BROKER_START_TIMEOUT`: Inspect Broker logs/process and retry or use explicit Owner-confirmed fallback.

### Security Boundaries & Known Limitations

- **Same-User Threat Limitation:** Windows DPAPI `CurrentUser` and `CurrentUser`-ACL Named Pipes protect against plaintext disk/env/Registry leakage and other Windows accounts, but do **not** isolate against malicious processes running under the same Windows `CurrentUser` account.
- **UI & Packaging Scope:** Operational UI uses safe DOM rendering (`textContent`). Windows desktop shortcut packaging (`GOV-P2-3.4`) is out of scope for `GOV-P2-3.3`.

## Authentication & CSRF (`GOV-P2-3.1` / `GOV-P2-3.1-C1`)

- All `/api/*` endpoints require a valid `gov_session` `HttpOnly; SameSite=Strict; Path=/` cookie, except `POST /api/auth/bootstrap` (sole unauthenticated session-establishment exception).
- On startup, the server creates a Windows Named Pipe (`\\.\pipe\governance-console-bootstrap-<pid>-<hex>`) with protected `PipeSecurity` DACL restricted strictly to `CurrentUser` and `NT AUTHORITY\SYSTEM` (`S-1-5-18`) `FullControl` (zero `Everyone`/`WD` or `ANONYMOUS` access).
- Pipe issuance is deterministic and bounded: repeated or concurrent pipe connections while an active unexpired code exists receive `BOOTSTRAP_ALREADY_ACTIVE` without invalidating the active code.
- `POST /api/auth/bootstrap` enforces exact `application/json` (optional `charset=utf-8`) `Content-Type`, exact allowed `Origin`, constant-time digest comparison (`crypto.timingSafeEqual`), replay rejection, and sliding-window rate limiting (`429`).
- All mutating `/api/*` requests require both an exact allowed `Origin` and `X-Governance-CSRF` matching the active session.

## Test

```powershell
Set-Location C:\PROJECT\Governance\implementation\owner-console
node --test test\owner-console.test.js test\lifecycle.test.js
```

## Architecture & Missing Broker Contracts

- **Broker-Central Boundary:** Console communicates only with Broker (`GET /health`, `GET /tasks`, `GET /tasks/:id`, `GET /events`, `GET /subscriptions`). It never connects directly to Antigravity Desktop, AgentLoop, or MCP servers.
- **Missing Broker Interfaces (Displayed as `UNKNOWN` in UI, Never Faked):**
  - `GET /agentloop/health` (AgentLoop daemon availability via Broker)
  - `GET /mcp/status` (Broker stdio MCP handshake/client status)
  - `GET /diagnostics/summary` (Broker-owned aggregate diagnostics)
