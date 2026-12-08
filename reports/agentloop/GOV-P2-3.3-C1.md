# GOV-P2-3.3-C1 — Fail-Closed Process Identity & Stale Lock Recovery

## 1. Task Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline Commit SHA

- Baseline `origin/main` HEAD: `26d4f23d0c09bd68f498bf81917ec5014797ad8e` (`GOV-P2-3.3`)

## 3. Exact Defects Corrected

1. **C1-01 — Permissive / Fallback Process Identity Verification:**
   - **Before:** `verifyBrokerIdentity()`, `executableMatchesNode()`, `commandLineMatchesBroker()`, and fallback termination tolerated missing `executablePath`, `commandLine`, `ownerSid`, or `CreationDate` fields, substituted fallback defaults (`proc.executablePath || nodeExecutable`, `proc.ownerSid || currentSid`), and accepted any command line containing the substring `broker.js`.
   - **After:** `verifyStrictProcessRecord()` fails closed with `PROCESS_IDENTITY_UNVERIFIED` whenever `name`, `executablePath`, `commandLine`, `ownerSid`, `CreationDate`, or `currentSid` is missing/invalid; removes all fallback substitutions; parses Windows command-line tokens (`extractCommandLineTokens`) and requires an argument token resolving to the exact `brokerEntryScript` path (`PROCESS_IDENTITY_MISMATCH` otherwise); and enforces this across adoption, supervised reconciliation, stop, external stop, fallback termination, and startup timeout cleanup.
2. **C1-02 — Inspection Failure Conflated With Process Absence:**
   - **Before:** `inspectWindowsProcess()` returned `{ exists: false, inspectError: true }` on CIM/PowerShell errors, and `reconcileState()` / `recoverStaleLock()` treated `!proc.exists` as a dead PID.
   - **After:** `inspectWindowsProcess()` returns explicit `status: 'FOUND' | 'NOT_FOUND' | 'INSPECTION_FAILED'`. `NOT_FOUND` is returned only when a successful query confirms absence (`info.exists === false` or `ESRCH`). Both `reconcileState()` and `recoverStaleLock()` refuse `INSPECTION_FAILED` with `PROCESS_INSPECTION_FAILED` and never treat inspection errors as dead PIDs.
3. **C1-03 — Cross-Process Stale-Lock Recovery Concurrency:**
   - **Before:** `recoverStaleLock()` relied only on the in-memory `withOperationLock()` Promise chain, leaving independent Owner Console processes able to race on `.broker.lock`.
   - **After:** `recoverStaleLock()` acquires an exclusive cross-process `.broker.recovery.lock` (`fs.openSync(..., 'wx')`, cleaned up in `finally`; concurrent attempts return `409 RECOVERY_IN_PROGRESS`), captures `initialRaw` bytes of `.broker.lock`, writes a unique evidence copy `.broker.lock.stale.<ts>.<hex>.bak`, re-verifies port inactivity and `currentRaw === initialRaw` immediately before `fs.unlinkSync(lockPath)` (aborting with `409 LOCK_CHANGED_DURING_RECOVERY` if changed).
   - **Residual OS Limitation:** On Windows NTFS, `fs.unlinkSync(lockPath)` removes by path rather than an atomic compare-and-unlink-by-content syscall, so a microsecond TOCTOU window remains *between* the pre-unlink `currentRaw === initialRaw` check and `unlinkSync` if an external Broker were to replace `.broker.lock` in that exact instant without a broader Broker lock protocol change.

## 4. Changed-File Inventory

- `implementation/owner-console/src/windows-inspect.js`
- `implementation/owner-console/src/broker-supervisor.js`
- `implementation/owner-console/test/lifecycle.test.js`
- `reports/agentloop/GOV-P2-3.3-C1.md`

## 5. Verification & Race-Test Evidence

- Command run on Windows (`win32`, Node.js `v24.16.0`):
  - `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js` -> **Exit `0`**, **9/9 PASS** (`0` fail, `0` skipped, `78537.693 ms`).
- Verified all 15 `C1-04` cases in `GOV-P2-3.3-C1`:
  1. Missing `ownerSid` -> `PROCESS_IDENTITY_UNVERIFIED`
  2. Missing `executablePath` -> `PROCESS_IDENTITY_UNVERIFIED`
  3. Missing `commandLine` -> `PROCESS_IDENTITY_UNVERIFIED`
  4. Missing `CreationDate` -> `PROCESS_IDENTITY_UNVERIFIED`
  5. Wrong `executablePath` -> `PROCESS_IDENTITY_MISMATCH`
  6. Unrelated `C:\Temp\evil\broker.js` & `-e "console.log('broker.js')"` -> `PROCESS_IDENTITY_MISMATCH`
  7. Exact expected `broker.js` path -> verified `ok: true`
  8. Real Windows `inspectWindowsProcess(999999)` -> `NOT_FOUND`
  9. Simulated CIM failure -> `INSPECTION_FAILED`
  10. `recoverStaleLock()` on `INSPECTION_FAILED` -> `PROCESS_INSPECTION_FAILED`, lock preserved
  11. `recoverStaleLock()` on `NOT_FOUND` -> succeeds, archives evidence
  12. PID reuse detection remains functional
  13. Fallback termination with incomplete identity -> `PROCESS_IDENTITY_UNVERIFIED`, `killed === false`
  14. Concurrent `supA` + `supB` recovery race + new Broker lock replacement -> `supB` rejected (`RECOVERY_IN_PROGRESS`), `supA` aborted (`LOCK_CHANGED_DURING_RECOVERY`), new lock preserved intact, original stale lock evidence preserved
  15. Existing Start, Stop, Restart, external Broker protection, and shutdown tests all pass (`9/9`).

## 6. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json`, Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified. All tests ran against isolated temporary directories, ports, and disposable credentials.
