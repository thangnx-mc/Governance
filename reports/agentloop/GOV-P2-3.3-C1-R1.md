# GOV-P2-3.3-C1-R1 — Fail-Closed Shutdown Process Verification

## 1. Task Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline Commit SHA

- Baseline `origin/main` HEAD: `2430365e8c0bec874e4acded455015322a9c167a` (`GOV-P2-3.3-C1`)

## 3. Defect Corrected (`R1-01`)

- **File:** `implementation/owner-console/src/broker-supervisor.js` (`waitForBrokerExitAndCleanup`)
- **Before:** `if (childExited && (!proc || !proc.exists) && !portOpen && !lockExists)` treated `INSPECTION_FAILED` (`exists: false`) as proof that the process exited.
- **After:**
  - Normalizes inspection via `normalizeProcessResult(await inspectProcessFn(targetPid))`.
  - For external Brokers (`childObj === null`), requires `proc.status === 'NOT_FOUND'` (plus `!portOpen && !lockExists`); both `FOUND` and `INSPECTION_FAILED` continue waiting and return `{ ok: false }` (`GRACEFUL_SHUTDOWN_TIMEOUT`) rather than reporting `STOPPED`.
  - For supervised Brokers (`childObj !== null`), requires actual `ChildProcess` exit (`childObj.exitCode !== null || childObj.signalCode !== null`) plus `!portOpen && !lockExists`; `INSPECTION_FAILED` never counts as process exit while the child handle is alive.

## 4. Changed-File Inventory

- `implementation/owner-console/src/broker-supervisor.js`
- `implementation/owner-console/test/lifecycle.test.js`
- `reports/agentloop/GOV-P2-3.3-C1-R1.md`

## 5. Verification Results (`R1-02`)

- Command: `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js`
- Result: **Exit `0`**, **10/10 PASS** (`0` fail, `0` skipped, `100352.2264 ms`)
- Added `GOV-P2-3.3-C1-R1` covering:
  1. External Broker shutdown + `INSPECTION_FAILED` (with port closed & lock removed) -> `GRACEFUL_SHUTDOWN_TIMEOUT` (not `STOPPED`).
  2. External Broker shutdown + `FOUND` (with port closed & lock removed) -> `GRACEFUL_SHUTDOWN_TIMEOUT` (not `STOPPED`).
  3. External Broker shutdown + `NOT_FOUND` + closed port + released lock -> `STOPPED`.
  4. Supervised `ChildProcess` alive (`exitCode === null`) + `INSPECTION_FAILED` -> `GRACEFUL_SHUTDOWN_TIMEOUT` (not `STOPPED`).
  5. Existing supervised Start, Stop, Restart, external adoption, and timeout behavior remain `PASS`.

## 6. Production-State Non-Modification

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`, Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified.
