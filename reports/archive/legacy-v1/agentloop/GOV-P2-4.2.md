# GOV-P2-4.2 — Auto-start All Coordinator & Session `manualStopFlags`

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Baseline:** `2072174eba85cbae7dc84f845fa900bbd9b47bd2`  
**Scope:** Broker Auto-start All coordinator, in-memory `manualStopFlags`, lifecycle APIs, and existing Broker manual control integration (no MCP/Extension probes, no UI component cards, no `Quit Governance`).

---

## 1. Files Changed & Implementation Details

- **`implementation/owner-console/src/autostart-coordinator.js` (new):**
  - Implements `createAutostartCoordinator({ supervisor })` reusing the single `createBrokerSupervisor()` instance without duplicating supervision.
  - Maintains in-memory `manualStopFlags = { broker: false, mcp: false, extension: false }` (never persisted to disk, DPAPI, Registry, env, or Broker state; exposed only as a shallow copy `{ ...manualStopFlags }`).
  - Tracks `brokerManualEpoch` and single-flight `autostartInFlight` promise so concurrent `runAutostart()` calls deduplicate and a concurrent manual `stop` prevents an in-flight `runAutostart()` from spawning Broker afterward.
  - Maps `supervisor.getStatus()` truthfully: `RUNNING_SUPERVISED` and `ATTACHED_EXTERNAL` are reused; `STOPPED` invokes `supervisor.startBrokerProcess({ confirm: true })` unless `manualStopFlags.broker === true`; unsafe states (`STALE_LOCK_DETECTED`, `PORT_CONFLICT`, `CREDENTIAL_ERROR`, `ERROR`) fail closed without touching `.broker.lock` or bypassing verification.
  - Reports `mcp` (`EXTERNAL_CLIENT_MANAGED`) and `extension` (`BROWSER_MANAGED`) honestly as `UNKNOWN` (`healthVerified: false`, `capabilities: { canStart: false, canStop: false, canRestart: false }`) until `GOV-P2-4.3`.
- **`implementation/owner-console/src/server.js`:**
  - Instantiates `coordinator = createAutostartCoordinator({ supervisor })` and integrates `autoStartOnLaunch` (default `true`, configurable via `options.autoStartOnLaunch` or `GOVERNANCE_AUTOSTART !== '0'`) into `start()` non-blockingly (`void coordinator.runAutostart().catch(() => {})`) so HTTP readiness & launcher handshake remain immediate and `close()` awaits `coordinator.waitForIdle()`.
  - Adds authenticated `GET /api/lifecycle/components` and `POST /api/lifecycle/autostart` (`gov_session` + `Origin` + `X-Governance-CSRF`, no `force` bypass).
  - Wraps `/api/broker/start`, `/api/broker/stop`, and `/api/broker/restart` with `coordinator.runBrokerAction(...)` so only successful `stop` sets `manualStopFlags.broker = true` and only successful `start`/`restart` clears it.
- **`implementation/owner-console/bin/launch-owner-console.js`:**
  - Passes `GOVERNANCE_AUTOSTART = '0'` only when `options.autoStart === false` (used by isolated P2-3.4 launcher tests that immediately `taskkill` `serverProc`).
- **`implementation/owner-console/test/autostart.test.js` (new):**
  - 20+ deterministic unit, API, concurrency, and security assertions plus `GOV-P2-4.2-WIN` real Windows DPAPI + real `broker.js` runtime verification.
- **`implementation/owner-console/test/launcher.test.js` & `implementation/owner-console/test/lifecycle.test.js`:**
  - Passed `autoStart: false` / `autoStartOnLaunch: false` in the P2-3.4 immediate-`taskkill` test and P2-3.3 manual-start-from-`STOPPED` test.
- **`docs/ROADMAP.md` & `docs/PROJECT_CONTEXT.md`:**
  - Reconciled `GOV-P2-4.1-C1-R1` and `GOV-P2-4.2` status (`IMPLEMENTED — PENDING INDEPENDENT ARCHITECT REVIEW`).

---

## 2. API Contracts & State Schema

### `GET /api/lifecycle/components`
Requires valid `gov_session` cookie. Returns HTTP `200`:
```json
{
  "checkedAt": "<ISO-8601>",
  "manualStopFlags": { "broker": false, "mcp": false, "extension": false },
  "autostartInFlight": false,
  "lastAutostart": { "...": "..." },
  "components": {
    "broker": {
      "state": "STOPPED | STARTING | RUNNING_SUPERVISED | ATTACHED_EXTERNAL | STOPPING | RESTARTING | PORT_CONFLICT | STALE_LOCK_DETECTED | CREDENTIAL_ERROR | ERROR",
      "ownership": "SUPERVISED | ATTACHED_EXTERNAL | NONE",
      "manuallyStoppedInSession": false,
      "healthVerified": true,
      "pid": 1234,
      "port": 5761,
      "credentialsOk": true,
      "lastOperation": {},
      "lastError": null,
      "recoveryGuidance": null,
      "staleLock": null,
      "portConflict": null,
      "capabilities": { "canStart": false, "canStop": true, "canRestart": true }
    },
    "mcp": {
      "state": "UNKNOWN",
      "ownership": "EXTERNAL_CLIENT_MANAGED",
      "manuallyStoppedInSession": false,
      "healthVerified": false,
      "lastOperation": null,
      "lastError": null,
      "capabilities": { "canStart": false, "canStop": false, "canRestart": false }
    },
    "extension": {
      "state": "UNKNOWN",
      "ownership": "BROWSER_MANAGED",
      "manuallyStoppedInSession": false,
      "healthVerified": false,
      "lastOperation": null,
      "lastError": null,
      "capabilities": { "canStart": false, "canStop": false, "canRestart": false }
    }
  }
}
```

### `POST /api/lifecycle/autostart`
Requires valid `gov_session`, `Origin`, `X-Governance-CSRF`, and JSON body (`{}`). Returns `200` on success/reuse/manual-stop-skip, `409` when blocked by an unsafe Broker state or start failure, with `{ ok, statusCode, checkedAt, broker, manualStopFlags, components }`.

---

## 3. Requirements-to-Evidence Matrix

| Requirement | Verified By |
|---|---|
| 1. Fresh session initializes `manualStopFlags` to `false` | `autostart.test.js` (`GOV-P2-4.2` test 1) |
| 2–3. Auto-start from `STOPPED` once; concurrent deduplication | `autostart.test.js` (`Promise.all` 3x `runAutostart` -> `startCalls === 1`) |
| 4–5. Reuse `RUNNING_SUPERVISED` & `ATTACHED_EXTERNAL` | `autostart.test.js` (`reused_supervised`, `reused_external`, `GOV-P2-4.2-WIN` real `broker.js`) |
| 6–7. `STALE_LOCK_DETECTED`, `PORT_CONFLICT`, `CREDENTIAL_ERROR`, inspection error fail closed | `autostart.test.js` (`blocked_unsafe_state`, `autostart_exception`) |
| 8–13. Manual Stop/Start/Restart flag transitions (success vs failure) | `autostart.test.js` (success sets/clears; failures preserve prior flag) |
| 14–15. UI reopen preserves flags; fresh server resets flags | `autostart.test.js` (`srv1` -> re-auth preserves `true`; `srv2` resets `false`) |
| 16. Concurrent manual Stop vs in-flight Auto-start | `autostart.test.js` (`epoch` + `manualStopFlags.broker` guard -> `skipped_manual_stop`) |
| 17–19. Lifecycle API schema, `401`/`403` security, honest `UNKNOWN` MCP/Extension | `autostart.test.js` (`401`, bad-Origin `403`, bad-CSRF `403`, `UNKNOWN` checks) |
| 20. Full regression compatibility | All 8 test files pass (`21/21` + `13/13`) |

---

## 4. Test Commands & Actual Results (Windows)

1. `node --test --test-concurrency=1 C:\PROJECT\Governance\implementation\owner-console\test\autostart.test.js C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js`
   - **Result:** Exit `0` — **21/21 PASS** (`0` fail, `0` skipped, `165527.71ms`).
2. `node --test --test-concurrency=1 C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\edge-host\test\host.test.js C:\PROJECT\Governance\implementation\edge-extension\test\extension.test.js C:\PROJECT\Governance\implementation\broker\test\ef51.test.js C:\PROJECT\Governance\implementation\broker\test\phase1.test.js`
   - **Result:** Exit `0` — **13/13 PASS** (`0` fail, `0` skipped, including `31/31` `phase1.test.js` P1/EF assertions, `197879.61ms`).

### Windows Runtime Verification (`GOV-P2-4.2-WIN`)
- Executed against real Windows DPAPI (`provisionRoleCredential` / `readAndDecryptRoleFile` in isolated temp `credDir`) and real `broker.js` processes on isolated ports:
  - Auto-start on `srv1.start()` launched a real `broker.js` (`RUNNING_SUPERVISED`, `healthVerified: true`, `inspectWindowsProcess` `FOUND`).
  - `POST /api/broker/stop` terminated the real Broker (`NOT_FOUND`) and set `manualStopFlags.broker = true`; subsequent `POST /api/lifecycle/autostart` returned `skipped_manual_stop`.
  - Fresh `srv2` reset `manualStopFlags.broker = false` and auto-started Broker again.
  - Pre-existing external `broker.js` was safely adopted/reused by `srv3` as `ATTACHED_EXTERNAL` (`healthVerified: true`).

---

## 5. Security & Production Safety Verification

- `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` untouched (`556` bytes, `12/8/2026 2:51:28 PM`).
- `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` untouched.
- Zero processes listening on port `5762` after test completion.
- Zero tokens exposed in API responses, logs, stdout, CLI args, or browser storage.

---

## 6. Known Limitations & Explicit Deferrals

- **Deferred to `GOV-P2-4.3`:** MCP (`broker-mcp.js`) and Extension Host (`host.js`) `stdio` readiness probes and session monitoring flags (`mcp`, `extension` currently report `UNKNOWN`).
- **Deferred to `GOV-P2-4.4`:** Dashboard component cards consuming `GET /api/lifecycle/components` and explicit `Quit Governance`.
