# GOV-P2-3.3 — Broker Lifecycle Supervisor & Operational UI

## 1. Task Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline Commit SHA

- Baseline `origin/main` HEAD: `e28029cd65e0dc4bb34175a23de1a66b12a7fe2d` (`GOV-P2-3.2-C1`)

## 3. Changed-File Inventory

- `implementation/broker/src/broker.js` — Added owner-authenticated loopback-only `POST /shutdown` with bounded server drain, idempotent `shutdownGracefully()`, and nonce-verified `.broker.lock` release.
- `implementation/owner-console/src/windows-inspect.js` — Added Windows `Win32_Process` / `GetOwnerSid` / `CreationDate` inspection, TCP listener PID lookup, `taskkill` fallback helper, and read-only Edge Native Messaging HKCU + manifest inspection (including UTF-8 BOM stripping).
- `implementation/owner-console/src/broker-supervisor.js` — Implemented Broker Lifecycle State Machine, exclusive operation lock, multi-signal process identity & PID-reuse verification, DPAPI multi-role credential loading & ACL validation, isolated child-process environment, authenticated external Broker adoption, graceful shutdown with timeout safety, and Owner-confirmed stale-lock recovery.
- `implementation/owner-console/src/broker-client.js` — Generalized `requestBroker` to support async DPAPI owner-token resolution and `POST /shutdown` without `Origin` headers.
- `implementation/owner-console/src/sanitize.js` — Extended `SENSITIVE_VALUE_RE` to redact `own_`, `wrk_`, and `pet_` role tokens.
- `implementation/owner-console/src/server.js` — Wired `createBrokerSupervisor`, `inspectEdgeNativeMessaging`, and authenticated/CSRF-protected `/api/broker/*`, `/api/credentials/status`, and `/api/edge/native-messaging/status` endpoints.
- `implementation/owner-console/public/index.html` — Updated subtitle to `Owner Console · Operational Control`.
- `implementation/owner-console/public/styles.css` — Added button variants, `.btn-row`, `.kv-grid`, and `.recovery-box` styles.
- `implementation/owner-console/public/app.js` — Added Broker Lifecycle Card, DPAPI Credential Status Card, Edge Native Messaging Status Card, Owner confirmation prompts, and safe `textContent` DOM rendering.
- `implementation/owner-console/test/lifecycle.test.js` — Added automated lifecycle, lock/PID, auth/CSRF, credential, and Edge inspection tests.
- `implementation/owner-console/README.md` — Documented lifecycle state machine, sequences, identity verification, ownership boundaries, recovery codes, and same-user limitations.
- `reports/agentloop/GOV-P2-3.3.md` — This report.

## 4. Architecture & Implementation Summary

- **Broker (`POST /shutdown`):** Loopback-only, no `Origin` header allowed (`403`), Owner Bearer role required (`401`/`403` for unauthenticated/worker/pet). Returns `200 { ok: true, shuttingDown: true, pid, port }`, stops accepting new connections (`503` while draining), closes HTTP server cleanly within `shutdownGraceMs`, stops webhook dispatcher, and releases `.broker.lock` only via `releaseLockIfOwned`.
- **Supervisor (`broker-supervisor.js`):** Maintains exclusive `withOperationLock` mutex, deterministic state reconciliation (`reconcileState()`), DPAPI credential loading via `extension-host/src/dpapi.js`, isolated child env (`buildIsolatedChildEnv`), and zero token exposure to browser JS, CLI args, or Owner Console `process.env`.
- **Operational UI (`app.js`):** Renders Broker Lifecycle, DPAPI Credential Status, and Edge Native Messaging Status cards using `document.createElement` and `textContent` only.

## 5. Lifecycle State Transition Table

| State | Entry Condition | Allowed Actions |
| --- | --- | --- |
| `STOPPED` | No TCP listener, no `.broker.lock`, all 3 DPAPI credentials valid | `Start Broker` (`confirm: true`) |
| `STARTING` | Child spawned; awaiting `.broker.lock`, process identity, and `/health` | Poll status |
| `RUNNING_SUPERVISED` | Supervised child PID + `Win32_Process` + SID + lock + `/health` verified | `Stop Broker`, `Restart Broker` (`confirm: true`) |
| `ATTACHED_EXTERNAL` | External Broker verified on port via `.broker.lock` + `Win32_Process` + `/health` | Read-only inspect, `Adopt`, `Explicit External Stop` (ordinary Stop/Restart disabled & `403`) |
| `STOPPING` | `POST /shutdown` sent for supervised Broker | Wait for exit / `Force Stop After Timeout` on timeout |
| `RESTARTING` | Supervised stop -> reload DPAPI credentials -> spawn & verify | Wait for completion |
| `PORT_CONFLICT` | Port listening but Broker identity or `/health` failed | `Adopt / Inspect External` (re-check) |
| `STALE_LOCK_DETECTED` | `.broker.lock` present with dead/reused/non-Broker PID and inactive port | `Recover Stale Lock` (`confirm: true`) |
| `CREDENTIAL_ERROR` | Missing, corrupt, or ACL-invalid `owner`/`worker`/`pet` DPAPI file | Fix credentials via `manage-credential.js` |
| `ERROR` | Premature startup exit, start timeout, or unexpected supervised crash | Inspect `lastError` / `recoveryGuidance`, retry `Start Broker` |

## 6. Process Identity Verification Evidence

`verifyBrokerIdentity()` verifies all of:
1. `.broker.lock` existence, `lockVersion === 1`, integer `pid`, `startedAt` (never exposing `ownerToken` lock nonce).
2. Live `Win32_Process` query via `Get-CimInstance Win32_Process` (`ProcessId`, `Name`, `ExecutablePath`, `CommandLine`, `CreationDate`).
3. `GetOwnerSid()` matching `WindowsIdentity.GetCurrent().User.Value`.
4. Executable path/name matching `node.exe` and `commandLine` matching `implementation/broker/src/broker.js` without tokens.
5. PID-reuse guard comparing `CreationDate` against `lock.startedAt` (`> +5000 ms` flagged as `pidReused`).
6. Owner-authenticated `GET /health` HTTP 200 with `{ ok: boolean, paused: boolean, count: integer }`.

## 7. Supervised vs External Ownership Evidence

- Verified in `lifecycle.test.js` Test 1 (`RUNNING_SUPERVISED` start/restart/stop) and Test 2 (`ATTACHED_EXTERNAL` adoption):
  - External Broker returns `state: 'ATTACHED_EXTERNAL'`, `ownership: 'ATTACHED_EXTERNAL'`.
  - `POST /api/broker/start` -> `409 ALREADY_RUNNING_EXTERNAL`.
  - `POST /api/broker/stop` -> `403 EXTERNAL_BROKER_STOP_REFUSED`.
  - `POST /api/broker/restart` -> `403 EXTERNAL_BROKER_RESTART_REFUSED`.
  - `POST /api/broker/stop` with `{ confirm: true, allowExternalStop: true }` re-verifies identity and succeeds (`200`, `STOPPED`).

## 8. Graceful Shutdown Evidence

- Verified in `lifecycle.test.js`:
  - `POST /shutdown` rejects unauthenticated (`401`), `Origin` header (`403`), `worker` (`403`), and `pet` (`403`), and accepts `owner` (`200`).
  - Supervised Stop and Restart exit cleanly and delete `.broker.lock`.
  - Simulated timeout (`shutdownTimeoutMs: 250`) returns `504 GRACEFUL_SHUTDOWN_TIMEOUT` without killing the running Broker PID.

## 9. Stale-Lock and PID Reuse Evidence

- Verified in `lifecycle.test.js` Test 3:
  - Dead PID `999999` in `.broker.lock` -> `STALE_LOCK_DETECTED`, `pidAlive: false`.
  - `recoverStaleLock({})` -> `CONFIRMATION_REQUIRED`; `recoverStaleLock({ confirm: true })` archives `.broker.lock` to `.broker.lock.stale.<timestamp>.bak` before unlinking.
  - Reused PID (`notepad.exe` with `CreationDate` newer than `lock.startedAt`) -> `STALE_LOCK_DETECTED`, `pidReused: true`.
  - `releaseLockIfOwned` with wrong nonce returns `false` and preserves lock.

## 10. Credential Loading and Environment-Isolation Evidence

- Real Windows DPAPI `CurrentUser` + NTFS ACLs (`provisionRoleCredential` for `owner`, `worker`, `pet`) verified in `lifecycle.test.js` Test 1 (`aclOk: true` on all 3 roles).
- Missing `owner`/`worker`/`pet`, corrupt JSON, and prefix/format mismatch all block Start fail-closed.
- `process.env.BROKER_OWNER_TOKEN` remains `undefined` in Owner Console parent process; Broker `commandLine` contains no tokens; `app.js` and `/api/credentials/status` contain no role tokens.

## 11. Owner Console API Authentication & CSRF Evidence

- Verified in `lifecycle.test.js` Test 1:
  - Unauthenticated `GET /api/broker/status`, `GET /api/credentials/status`, `GET /api/edge/native-messaging/status`, `POST /api/broker/start` -> `401`.
  - Missing/evil `Origin` -> `403`.
  - Missing/invalid `X-Governance-CSRF` -> `403`.
  - Non-JSON `Content-Type: text/plain` -> `415`.
  - Missing `{ confirm: true }` -> `400`.

## 12. UI Verification Evidence

- Live browser verification against isolated Owner Console (`http://127.0.0.1:57496`, disposable DPAPI credentials and Broker port `57495`):
  - `#auth-panel` unlocked via Named Pipe bootstrap code.
  - `#broker-lifecycle-card` transitioned `STOPPED` -> `RUNNING_SUPERVISED` (PID `16752`, `SUPERVISED`, `VERIFIED_OK`, `Stop Broker`/`Restart Broker` enabled, `Adopt`/`Recover Stale Lock` disabled) -> `STOPPED` after confirming `window.confirm`.
  - `#credentials-status-card` displayed `owner`, `worker`, `pet` as `PROVISIONED` with `keyId`, `createdAt`, and zero token values (subsequently fixed `aclOk` check in `broker-supervisor.js` and verified `aclOk === true` via `lifecycle.test.js`).
  - `#edge-nm-status-card` displayed `VERIFIED_OK` (`com.governance.broker_bridge`, `oedbgdahjdbpahemcfnmjcleccdhlgpi`).
  - `0` console errors and `0` page errors.
  - Screenshot artifact: `browser_evidence/45c9ee3c-967a-43da-9aa1-dc23555c3cf5/final_step_8.png`.

## 13. Exact Test Commands, Exit Codes & Counts

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js` -> exit `0`, `8/8 PASS` (`0` fail, `0` skipped, `69156.5604 ms`)
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> exit `0`, `19/19 PASS` (`0` fail, `0` skipped, `89884.2144 ms`)
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> exit `0`, `10/10 PASS` (`0` fail, `0` skipped, `207.4963 ms`)
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> exit `0`, `7/7 PASS` (`0` fail, `0` skipped, `1938.1744 ms`)
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> exit `0`, `31/31 PASS` (`0` fail, `0` skipped)

## 14. Windows Runtime Test Evidence

- Executed directly on Windows (`win32`, Node.js `v24.16.0`):
  - Real `ProtectedData::Protect/Unprotect` (`CurrentUser`) and NTFS `FullControl` ACL verification (`verifyRestrictiveAcl`) on `owner`, `worker`, `pet` credentials.
  - Real `Win32_Process` CIM query + `GetOwnerSid()` + `CreationDate` PID-reuse verification.
  - Real `NamedPipeServerStream` (`PipeSecurity`) bootstrap exchange.
  - Real child `node.exe` Broker spawn (`windowsHide: true`) + `POST /shutdown` graceful exit.
  - Real read-only `reg.exe query` + BOM-safe manifest check (`VERIFIED_OK`) on `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`.

## 15. Production-State Non-Modification Confirmation

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`, Edge `HKCU` Native Messaging registration, Edge profile/extension (`oedbgdahjdbpahemcfnmjcleccdhlgpi`), and pre-existing processes were not modified. All tests used isolated temporary directories, ports, and disposable credentials, cleaned up after completion.

## 16. Known Limitations & Unresolved Issues

- Same-user malicious processes remain outside Windows DPAPI `CurrentUser` and `CurrentUser` Named Pipe ACL boundaries.
- Windows desktop shortcut packaging (`GOV-P2-3.4`) and canonical `docs/ROADMAP.md` / `docs/ARCHITECTURE.md` synchronization remain deferred to subsequent tasks.

## 17. Commit SHA & Push Verification

- Recorded after final commit and push to `origin/main` (updated in commit step below).
