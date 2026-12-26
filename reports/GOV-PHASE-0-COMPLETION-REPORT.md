# GOV-PHASE-0-COMPLETION-REPORT — Phase 0 Implementation & Remediation Report

**Task IDs:** `GOV-PROJECT-READINESS-AND-PHASE-0-EXECUTION-01` / `GOV-PHASE-0-INDEPENDENT-REVIEW-REMEDIATION-01` – `14` / `GOV-PHASE-0-INTERNAL-TRUST-BOUNDARY-AND-OWNER-CHANNEL-CLOSURE-01` / `GOV-PHASE-0-TEST-HOOK-EXECUTION-BYPASS-AND-PRODUCTION-SURFACE-AUDIT-01` / `GOV-PHASE-0-PACKED-ARTIFACT-VERIFICATION-AND-POLICY-STORE-TRUST-AUDIT-01` / `GOV-PHASE-0-HOST-SETTINGS-STORE-RUNTIME-IMMUTABILITY-AND-TRUST-ANCHOR-AUDIT-01` / `GOV-PHASE-0-PUBLIC-SERVICE-REFERENCE-MUTABILITY-AND-INTERNAL-TRUST-BOUNDARY-REMEDIATION-01`  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Initial Phase 0 Baseline SHA:** `a0b274ff13a7260de1628e8c77ab97c16a44a819`  
**Latest Baseline SHA (`TB-08`):** `be26caa3880f68cbf159599677be4a92b819ab06`  
**Status:** `TB-08 REMEDIATION COMPLETE — PENDING INDEPENDENT CHATGPT WEB REVIEW AND OWNER ACCEPTANCE` *(Phase 0 only; Phase 1 not started)*  
**Protected Pre-Existing Local Modification:** `M implementation/v2/mcp-cloud/wrangler.toml` (untouched, unstaged, excluded from commits)

---

## 1. Independent Architect Review Remediation (`GOV-PHASE-0-INDEPENDENT-REVIEW-REMEDIATION-01`)

1. **File Ownership Lock Canonical Identity:** Added `normalizeWorkspaceLockPath()` in [file-ownership-lock.ts](../packages/core/src/file-ownership-lock.ts) enforcing workspace registration check, `resolveConfinedPath()` traversal/escape/protected-path blocking, and Windows case/separator normalization across `acquire()`, `release()`, and `recoverStaleLock()`.
2. **Windows Job Object Fail-Closed Behavior:** Updated [windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts) to check every Win32 API return (`CreateJobObject`, `SetInformationJobObject`, `AssignProcessToJobObject`, `TerminateJobObject`, `CloseHandle`), terminate the child immediately if assignment fails, and release `$proc` and `$job` handles in `finally` on all paths.
3. **True Concurrent Lock Tests:** Added a 4-process concurrent SQLite WAL race test in [storage-recovery.test.ts](../packages/core/test/storage-recovery.test.ts) using independent child processes and mixed path-casing/separator variants, verifying exactly 1 winner, 3 isolation fallbacks, non-owner release rejection, and corroborated stale-lock recovery.
4. **Atomic Mutation Failure Recovery:** Updated [atomic-file.ts](../packages/core/src/atomic-file.ts) to clean up `.tmp-*` files on any write/fsync/rename failure and preserve original file bytes; added `AFTER_WRITE` and `BEFORE_RENAME` failure-injection tests in [path-atomic-backup.test.ts](../packages/core/test/path-atomic-backup.test.ts).
5. **TypeScript Type-Check Validation Profile:** Installed `typescript` and `@types/node` (`devDependencies`), enabled `"types": ["node"]` and `"allowImportingTsExtensions": true` in [tsconfig.json](../tsconfig.json), and added `"typecheck": "tsc --noEmit"` to [package.json](../package.json).
6. **Documentation Status Synchronization:** Updated [PHASE-PLAN.md](../docs/planning/PHASE-PLAN.md) and [PHASE-0-SPEC.md](../docs/planning/phases/PHASE-0-SPEC.md) to `IMPLEMENTED & REMEDIATED — PENDING INDEPENDENT RE-REVIEW & OWNER ACCEPTANCE` (keeping Phases 1–6 `PROPOSED — NOT AUTHORIZED`).

---

## 2. Second Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-02`)

1. **P1.1 — Safe Stale-Lock Recovery ([file-ownership-lock.ts](../packages/core/src/file-ownership-lock.ts)):**
   - Replaced boolean `isProcessAlive`/`isSessionTerminal` with explicit `ProcessLivenessState` (`ALIVE` | `DEAD` | `UNKNOWN`) and `SessionLivenessState` (`ACTIVE` | `TERMINAL` | `UNKNOWN`).
   - Missing session records now return `UNKNOWN` (never `TERMINAL`).
   - `recoverStaleLock()` requires lease expiry plus corroborated crash/terminal evidence; rejects recovery when session is `UNKNOWN` and owner PID is `ALIVE`, and fails closed when liveness is `UNKNOWN`.
   - Added 5-case liveness matrix test in [storage-recovery.test.ts](../packages/core/test/storage-recovery.test.ts).
2. **P1.2 — Job Object Handle Cleanup ([windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts)):**
   - `CreateKillOnCloseJob()` now closes its newly created handle (`CloseHandle`) and checks the return value if `SetInformationJobObject` fails (`JOB_OBJECT_SET_INFO_FAILED ... HANDLE_CLOSED=True`).
   - Checked `CloseHandle` return value in `finally` (`JOB_OBJECT_CLOSE_HANDLE_FAILED`) and threw `JOB_OBJECT_TERMINATE_FAILED` after killing the child if `TerminateJobObject` fails.
   - Added `SET_INFO_FAILED` failure-injection test in [windows-native.test.ts](../packages/core/test/windows-native.test.ts).

---

## 3. Third Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-03`, P1.3)

- **Fail-Closed Child Process Termination ([windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts)):**
  - Replaced silent `try { $proc.Kill() } catch {}` suppression with `Terminate-ChildFailClosed`.
  - Uses `taskkill.exe /PID <pid> /T /F` for process-tree termination (falling back to `$proc.Kill()` recorded explicitly as `PROCESS_KILL_ONLY`, never claiming descendant termination for process-only kill), waits with a bounded 2s timeout, verifies `$proc.HasExited`, and preserves both primary error and cleanup status/error (and `CloseHandle` check in `finally`).
  - Added all 5 P1.3 failure-path tests in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) (`ASSIGN_FAILED`, `ASSIGN_FAILED_KILL_FAILED`, `ASSIGN_FAILED_STILL_ALIVE`, `TERMINATE_JOB_FAILED`, `TERMINATE_JOB_FAILED_FALLBACK_FAILED`).

---

## 4. Fourth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-04`, P1.4 & P1.5)

- **P1.4 — Process-Tree Termination Outcomes ([windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts)):**
  - `Terminate-ChildFailClosed` now distinguishes `PROCESS_TREE_TERMINATED`, `PROCESS_ONLY_TERMINATED`, and `TERMINATION_UNCONFIRMED`.
  - Never returns `confirmed=true` based solely on `$Proc.HasExited`; `confirmed=true` requires `taskkill.exe /PID <pid> /T /F` exit `0` + bounded parent exit verification (`PROCESS_TREE_TERMINATED`).
  - If `taskkill` fails, best-effort `$Proc.Kill()` reports `PROCESS_ONLY_TERMINATED` with `confirmed=false` (fatal cleanup failure because descendant termination cannot be proven), preserving primary error, `taskkillError`, `fallbackError`, and `parentExited`.
- **P1.5 — Real-State Failure-Injection Tests ([windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Separated injected Win32/taskkill failures from real OS process state (simulated unconfirmed/kill-failure modes do not secretly kill the process).
  - Verified real parent and descendant PIDs on `TERMINATE_JOB_FAILED` (both dead after `taskkill /T /F`) and `ASSIGN_FAILED_TASKKILL_FAILED` (`PROCESS_ONLY_TERMINATED` fail-closed), with `t.after()` `taskkill /T /F` cleanup for all tracked PIDs.

---

## 5. Fifth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-05`, P1.6 & P1.7)

- **P1.6 — Bounded `taskkill` Helper Lifecycle ([windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts)):**
  - Replaced inline `taskkill` + synchronous `ReadToEnd()` with `Invoke-BoundedTreeKillHelper`, which drains stdout/stderr asynchronously (`ReadToEndAsync()`), enforces a bounded helper deadline (`3000ms` default), kills and verifies helper exit on timeout, disposes `$tkProc` in `finally` (surfacing dispose errors), and preserves primary + helper + fallback diagnostics.
  - Switched PowerShell script delivery to `stdin` (`-Command -`) to avoid Windows command-line length limits (`ENAMETOOLONG`), and set `PRAGMA busy_timeout = 5000` before `PRAGMA journal_mode = WAL` in [storage.ts](../packages/core/src/storage.ts).
- **P1.7 — Assertion-Safe Test Process Supervisor ([windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Added `withProcessSupervisor` (`try / finally` + `t.after()`) tracking PID files and explicit PIDs prior to assertions, running `taskkill /T /F`, and throwing `TEST_CLEANUP_VERIFICATION_FAILED` if any parent, descendant, or helper PID remains alive.
  - Added all 6 P1.6 helper tests (success, nonzero exit `TASKKILL_EXIT_2`, timeout + helper killed, helper termination failure, 200 KB stdout + 200 KB stderr async drain without deadlock, error preservation) plus the deliberate `AssertionError` cleanup test proving parent & descendant PIDs are terminated on assertion failure.

---

## 6. Sixth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-06`, P1.8 & P1.9)

- **P1.8 — Helper Disposal Result Integrity ([windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts)):**
  - Refactored `Invoke-BoundedTreeKillHelper` to eliminate early `return`s inside `try`, constructing a pending `$result` hashtable, executing `$tkProc.Dispose()` in `finally`, forcing `$result.ok = $false` and appending `HELPER_DISPOSE_FAILED(...)` into `$result.error` without overwriting prior errors, and returning `$result` only after `finally`.
  - Verified with deterministic `simulateHelperDisposeFailure: true` on both exit-`0` (never reports `PROCESS_TREE_TERMINATED`; fails closed with `PROCESS_ONLY_TERMINATED` + `HELPER_DISPOSE_FAILED`) and exit-`2` (preserves both `TASKKILL_EXIT_2` and `HELPER_DISPOSE_FAILED`).
- **P1.9 — Runner PID Registration Before Assertions ([windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Added test-only `_testPidLogPath` (`Record-TestPid`) in [windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts) recording parent and helper PIDs immediately at `Process.Start()`.
  - Updated `withProcessSupervisor` to read `runnerPidLogPath` and descendant `pidFiles` in `finally`/`t.after()` without error-message PID parsing, throwing `TEST_CLEANUP_VERIFICATION_FAILED` if any process remains alive.
  - Added 3 deliberate assertion-failure tests covering runner-created parent+descendant, timed-out helper, and helper-termination-failure, verifying all tracked PIDs are dead afterward.

---

## 7. Seventh Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-07`, P1.10 & P1.11)

- **P1.10 — Remove Test Hooks from Production API ([windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts), [windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts)):**
  - Moved the internal execution engine, `JobRunnerTestFailMode`, `TaskkillHelperTestOverride`, `JobRunnerTestOptions`, and `runBoundedValidationProfileForTest` into [windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts) (NOT exported from [index.ts](../packages/core/src/index.ts)).
  - Production `runBoundedValidationProfile(registry, profileId)` accepts strictly `(registry, profileId)` with zero options, zero test fail modes, zero helper overrides, and zero PID-log filesystem writes (fixed `taskkill.exe /PID <pid> /T /F` in production).
  - Verified in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) (`runBoundedValidationProfile.length === 2`, zero test exports in `index.ts`, and passing extra runtime override arguments cannot trigger failure injection, arbitrary helper execution, or PID log writes).
- **P1.11 — PID Observation Must Not Break Process Cleanup ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - `Record-TestPid` now catches all errors and returns a `PID_OBSERVER_FAILED(...)` diagnostic string instead of throwing, so parent and helper PID observation failures can never bypass Job Object assignment, bounded helper wait/kill, or `Terminate-ChildFailClosed`.
  - Added pre-assignment unexpected-error defense in `catch` (calling `Terminate-ChildFailClosed` before `finally { $proc.Dispose() }`) and helper `catch` kill-if-running defense before `finally { $tkProc.Dispose() }`.
  - Preserved all observer diagnostics alongside primary and cleanup errors (never silently swallowing failures or falsely claiming `PROCESS_TREE_TERMINATED` on cleanup failure).
  - Added 4 P1.11 tests distinguishing simulated observer failures (`simulateParentObserverFailure`, `simulateHelperObserverFailure`) and real unwritable PID-log path failures from actual OS process state (`isPidAlive(pid) === false` verified for all parent and helper PIDs).

---

## 8. Eighth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-08`, P1.12)

- **P1.12 — Two-Stage Bounded Helper Termination & Independent OS Verification ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Replaced single-shot `$tkProc.Kill()` with `Terminate-HelperBounded`:
    - **Race check:** Checks `$TkProc.HasExited` and `Test-OsPidAlive` (`Process.GetProcessById`) before Stage 1; if already exited, reports `HELPER_EXITED_DURING_TERMINATION_RACE`.
    - **Stage 1 (Initial, `1500ms` default):** Calls `$TkProc.Kill()` + `$TkProc.WaitForExit($InitialWaitMs)` and verifies both `$TkProc.HasExited` and `!Test-OsPidAlive`.
    - **Stage 2 (Secondary fallback, `1500ms` default):** When Stage 1 fails or times out, `Invoke-SecondaryHelperTreeKill` spawns fixed `taskkill.exe /PID <helperPid> /T /F` (with no stdout/stderr pipe redirection to avoid deadlock), waits bounded `SecondaryTimeoutMs` (`1500ms`), kills/disposes the secondary `taskkill` handle in `finally`, waits `$TkProc.WaitForExit(1500)`, and re-checks `Test-OsPidAlive`.
    - **Architecture note (vs dedicated helper Job Object):** Fixed bounded `taskkill.exe /PID <helperPid> /T /F` was selected as the secondary strategy instead of nesting the helper in a second Job Object, avoiding Win32 Job Object handle duplication and keeping `AssignProcessToJobObject` failure containment deterministic while preserving full handle disposal in `finally` and zero pipe deadlocks.
    - **Fail-closed diagnostics:** Preserves primary timeout error, initial kill error, secondary kill error, and `helperPid`/`helperExited`, and never treats `Process.Dispose()` as termination or reports `PROCESS_TREE_TERMINATED` when helper cleanup is triggered or unconfirmed.
  - Added 5 P1.12 tests (`P1.12a`–`P1.12e`) in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) verifying `isPidAlive(helperPid) === false` and `isPidAlive(parentPid) === false` immediately after the runner returns (before supervisor cleanup) for initial-kill success, secondary-fallback success, race exit, and first-wait-timeout escalation, plus explicit `HELPER_CLEANUP_UNCONFIRMED` (`helperExited=False`) verification when both initial and secondary kills fail.

---

## 9. Ninth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-09`, P1.13)

- **P1.13a–d — Secondary Termination Helper Lifecycle & Orphan Process Containment ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Refactored `Invoke-SecondaryHelperTreeKill` to capture `secondaryPid` immediately after `Process::Start`, record it via `Record-TestPid` (`kind='secondary_helper'`), enforce a bounded execution deadline (`1500ms` default), and on timeout run a bounded two-stage termination sequence: Stage 1 (`$secProc.Kill()` + bounded `WaitForExit` + `Test-OsPidAlive`) followed by Stage 2 (bounded `taskkill.exe /PID <secondaryPid> /T /F` with `GovJobRunner.ForceTerminatePid` Win32 `OpenProcess` + `TerminateProcess` fallback on timeout, and full `Dispose()` in `finally`).
  - Distinguished `SECONDARY_COMPLETED`, `SECONDARY_EXITED_NONZERO`, `SECONDARY_TERMINATED_INITIAL`, `SECONDARY_TERMINATED_FALLBACK`, `SECONDARY_EXITED_DURING_TERMINATION_RACE`, `SECONDARY_STILL_ALIVE`, `SECONDARY_TERMINATION_UNCONFIRMED`, `SECONDARY_DISPOSE_FAILED`, and `SECONDARY_NOT_STARTED` — never treating `Process.Dispose()` as termination.
  - Updated `Terminate-HelperBounded` and `Invoke-BoundedTreeKillHelper` to separate primary helper confirmation from secondary helper confirmation: when the primary helper exits while the secondary process is still alive or unconfirmed (including `SECONDARY_DISPOSE_FAILED`), returns `HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED` (never `HELPER_CLEANUP_SECONDARY_CONFIRMED` and never `PROCESS_TREE_TERMINATED`), retaining all PIDs and diagnostics.
  - Added 7 new P1.13 test cases (`P1.13a`–`P1.13g`, plus `P1.12b` secondary PID verification) in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) verifying `isPidAlive(secondaryPid) === false`, `isPidAlive(helperPid) === false`, and `isPidAlive(parentPid) === false` immediately after runner return (before supervisor cleanup) on all successful cleanup paths, and preserving fatal results + supervisor cleanup on intentionally unconfirmed paths.

---

## 10. Tenth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-10`, P1.14)

- **P1.14a–e — Secondary Fallback Taskkill Lifecycle & Win32 Handle Integrity ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Extracted `Invoke-FallbackTreeKill` to capture `fallbackPid` immediately after `Process::Start`, register it via `Record-TestPid` (`kind='fallback_helper'`) without allowing observer errors to interrupt cleanup, enforce a bounded deadline (`1500ms` default), and on timeout run a two-stage bounded termination sequence: Stage 1 (`$fbProc.Kill()` + `WaitForExit` + `Test-OsPidAlive`) followed by Stage 2 (non-spawning Win32 `GovJobRunner.ForceTerminatePidDetailed`, checking `OpenProcess`, `TerminateProcess`, and `CloseHandle` return values and Win32 error codes in `finally`), plus `WaitForExit(1500)` and `Test-OsPidAlive` (never assuming `TerminateProcess` or `Dispose` proves OS exit).
  - Distinguished `FALLBACK_COMPLETED`, `FALLBACK_EXITED_NONZERO`, `FALLBACK_TERMINATED_INITIAL`, `FALLBACK_TERMINATED_WIN32`, `FALLBACK_EXITED_DURING_TERMINATION_RACE`, `FALLBACK_STILL_ALIVE`, `FALLBACK_TERMINATION_UNCONFIRMED`, `FALLBACK_DISPOSE_FAILED`, and `FALLBACK_NOT_STARTED`.
  - Updated `Invoke-SecondaryHelperTreeKill` and `Terminate-HelperBounded` so a confirmed secondary exit with an unconfirmed/alive/dispose-failed fallback returns `SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED` and `HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED` (never `HELPER_CLEANUP_SECONDARY_CONFIRMED` and never `PROCESS_TREE_TERMINATED`), retaining all PIDs and diagnostics.
  - Added 8 new P1.14 test cases (`P1.14a`–`P1.14h`, plus `P1.13b` fallback PID verification) in [windows-native.test.ts](../packages/core/test/windows-native.test.ts) verifying `isPidAlive(fallbackPid) === false` (alongside `parentPid`, `helperPid`, `secondaryPid`) immediately after runner return before supervisor cleanup on all successful cleanup paths, and preserving fatal diagnostics + supervisor cleanup on intentionally unconfirmed paths.

---

## 11. Eleventh Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-11`, P1.15)

- **P1.15 — Win32 `CloseHandle` Cleanup Result Integrity ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Separated process termination confirmation (`fallbackExited`), native/handle cleanup confirmation (`fallbackHandleCleanupConfirmed`), and overall cleanup confirmation (`fallbackCleanupConfirmed`) in `Invoke-FallbackTreeKill`.
  - When `GovJobRunner.ForceTerminatePidDetailed` reports `Opened && !HandleClosed`, `Invoke-FallbackTreeKill` sets `fallbackHandleCleanupConfirmed = $false`, transitions the outcome to `FALLBACK_TERMINATED_WIN32_HANDLE_CLEANUP_FAILED` (even when independent OS PID inspection confirms the target exited), and forces `fallbackCleanupConfirmed = $false`.
  - Propagated `fallbackHandleCleanupConfirmed` and `fallbackCleanupConfirmed` through `Invoke-SecondaryHelperTreeKill`, `Terminate-HelperBounded`, and `Invoke-BoundedTreeKillHelper`, ensuring `SECONDARY_EXITED_BUT_FALLBACK_UNCONFIRMED` and `HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED` are emitted instead of `HELPER_CLEANUP_SECONDARY_CONFIRMED` or `PROCESS_TREE_TERMINATED` whenever handle cleanup fails.
  - Added 4 internal Win32 fault-injection tests (`P1.15a` `OpenProcess` failure, `P1.15b` `TerminateProcess` failure, `P1.15c` `CloseHandle` failure after successful Win32 termination proving dead fallback PID never produces confirmed cleanup, and `P1.15d` `CloseHandle` failure with unconfirmed termination preserving both errors) plus `P1.14b` confirmation assertions in [windows-native.test.ts](../packages/core/test/windows-native.test.ts).

---

## 12. Twelfth Independent Review Remediation (`GOV-PHASE-0-HOLISTIC-REVIEW-REMEDIATION-12`, P1.16 & P1.17)

- **P1.16 — Eliminate Pre-Assignment Job Object Race ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Replaced `System.Diagnostics.Process.Start()` with native Win32 `GovJobRunner.StartSuspended()` (`CreateProcessW` with `CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT` and `STARTUPINFOEX` `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` restricting inherited handles exclusively to the 3 explicit stdio pipes).
  - Enforced the deterministic sequence: `CreateKillOnCloseJob` -> `StartSuspended` -> `Record-TestPid` -> `AssignProcessToJobObject($job, $proc.ProcessHandle)` -> `ResumeThread` (`$proc.Resume()`).
  - If `AssignProcessToJobObject` fails, `ResumeThread` is **never** called; `Terminate-ChildFailClosed` terminates the suspended child and cleans up handles. If `ResumeThread` fails, `TerminateJobObject($job, 124)` (with `Terminate-ChildFailClosed` fallback) terminates the child and verifies OS exit.
  - Added `GovSuspendedProcess.CloseHandlesDetailed()` in `finally` to dispose `StandardOutput`/`StandardError` streams and close both `ThreadHandle` and `ProcessHandle` via `CloseHandle`, preserving any primary error alongside handle-close errors.
  - Verified with `P1.16a` (immediate descendant spawn + `ASSIGN_FAILED`: marker/PID file never created, parent dead), `P1.16b` (parent exits immediately while descendant remains: `CloseHandle($job)` kills remaining descendant before return), and `P1.16c` (`CREATE_PROCESS_FAILED`, `RESUME_FAILED`, `PROCESS_HANDLE_CLOSE_FAILED`).
- **P1.17 — Secondary Helper Disposal Failure Integrity ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Separated `secondaryExited`, `secondaryHandleCleanupConfirmed`, and `secondaryCleanupConfirmed` in `Invoke-SecondaryHelperTreeKill` so a secondary `Dispose()` failure can never be masked by `SECONDARY_TERMINATED_FALLBACK` or any other termination outcome.
  - Updated `Terminate-HelperBounded` to require `$sec.secondaryCleanupConfirmed` (which requires both `secondaryExited` and `secondaryHandleCleanupConfirmed`) before emitting `HELPER_CLEANUP_SECONDARY_CONFIRMED`.
  - Verified with `P1.12b`, `P1.13b`, `P1.17a` (`SECONDARY_TERMINATED_FALLBACK` + `SECONDARY_DISPOSE_FAILED` -> `HELPER_EXITED_BUT_SECONDARY_UNCONFIRMED`), and `P1.17b` (termination + dispose both fail).

---

## 13. Holistic Process & Handle Lifecycle Matrix

| Process / Handle | Creation / Acquisition | Ownership | Termination Mechanism | Bounded Wait | Independent OS Verification | Handle Disposal | Error Propagation & Final Cleanup State |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Job Object (`$job`)** | `CreateKillOnCloseJob` (`CreateJobObject` + `SetInformationJobObject(KILL_ON_JOB_CLOSE)`) | PowerShell runner `finally` | `TerminateJobObject($job, 124)` on timeout/resume-fail; `CloseHandle($job)` kills all members | `WaitForExit(2000)` after `TerminateJobObject` | `Test-OsPidAlive` on resume-fail; `isPidAlive` in tests | `CloseHandle($job)` checked in `finally` | Throws `JOB_OBJECT_CLOSE_HANDLE_FAILED` without overwriting `$primaryError` |
| **Primary Child (`$proc`)** | `GovJobRunner.StartSuspended` (`CreateProcessW` + `CREATE_SUSPENDED` + `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`) | Job Object + `$proc` in `finally` | Job Object (`TerminateJobObject` / `CloseHandle`); pre-assign `Terminate-ChildFailClosed` | `manifest.timeoutMs` + `2000ms` exit wait | `HasExited` (`WaitForSingleObject`) + `Test-OsPidAlive` | `CloseHandlesDetailed` closes pipes, `ThreadHandle`, `ProcessHandle` | Distinguishes `PROCESS_TREE_TERMINATED`, `PROCESS_ONLY_TERMINATED`, `TERMINATION_UNCONFIRMED`, `PROCESS_HANDLE_CLOSE_FAILED` |
| **Primary Helper (`$tkProc`)** | `Invoke-BoundedTreeKillHelper` (`taskkill.exe /PID <pid> /T /F` in prod) | `Invoke-BoundedTreeKillHelper` | Natural exit -> `Terminate-HelperBounded` (`Kill()` -> `Invoke-SecondaryHelperTreeKill`) | `3000ms` exec + `1500ms` Stage 1 + `1500ms` Stage 2 | `$tkProc.HasExited` + `Test-OsPidAlive` | `$tkProc.Dispose()` in `finally` | `Dispose()` failure forces `ok=$false` and appends `HELPER_DISPOSE_FAILED` |
| **Secondary Helper (`$secProc`)** | `Invoke-SecondaryHelperTreeKill` (`taskkill.exe /PID <helperPid> /T /F` in prod) | `Invoke-SecondaryHelperTreeKill` | Natural exit -> `$secProc.Kill()` -> `Invoke-FallbackTreeKill` | `1500ms` exec + `1500ms` Stage 1 + `1500ms` Stage 2 | `$secProc.HasExited` + `Test-OsPidAlive` | `$secProc.Dispose()` in `finally` | `secondaryHandleCleanupConfirmed` + `secondaryCleanupConfirmed` prevent `HELPER_CLEANUP_SECONDARY_CONFIRMED` on `Dispose()` failure |
| **Fallback Helper (`$fbProc`)** | `Invoke-FallbackTreeKill` (`taskkill.exe /PID <secPid> /T /F` in prod) | `Invoke-FallbackTreeKill` | Natural exit -> `$fbProc.Kill()` -> `GovJobRunner.ForceTerminatePidDetailed` | `1500ms` exec + `1500ms` Stage 1 + `1500ms` Stage 2 | `$fbProc.HasExited` + `Test-OsPidAlive` | `$fbProc.Dispose()` in `finally` | `fallbackHandleCleanupConfirmed` + `fallbackCleanupConfirmed` prevent confirmed cleanup on `Dispose()` or `CloseHandle` failure |
| **Win32 Fallback Handle (`h`)** | `OpenProcess(PROCESS_TERMINATE)` in `ForceTerminatePidDetailed` | `ForceTerminatePidDetailed` `finally` | `TerminateProcess(h, 1)` | Caller `WaitForExit(1500)` | `Test-OsPidAlive` after `WaitForExit` | `CloseHandle(h)` in `finally` | Checked return + `GetLastWin32Error()`; `!HandleClosed` forces `FALLBACK_TERMINATED_WIN32_HANDLE_CLEANUP_FAILED` |

**Verified Guarantees vs. Known Limitations:**
- **Verified:** Zero pre-assignment child execution (`CREATE_SUSPENDED` + `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`); Job Object `KILL_ON_JOB_CLOSE` terminates descendants even if parent exits first; every helper and native handle has bounded waits, independent OS PID checks, and fail-closed disposal propagation; production API `runBoundedValidationProfile(registry, profileId)` (`length === 2`) exposes zero test hooks or overrides.
- **Known Limitations:** If `AssignProcessToJobObject` fails *and* both `taskkill.exe` and `TerminateProcess` fail, or if the runner host `powershell.exe` itself is killed externally via `TerminateProcess`, uncontained pre-assignment processes cannot be terminated by the Job Object (`TERMINATION_UNCONFIRMED` is reported fail-closed). Helper processes (`taskkill.exe`) are not nested inside a separate Job Object to avoid Win32 handle duplication complexity; instead, they rely on bounded waits, two-stage termination, and non-spawning Win32 `ForceTerminatePidDetailed`. Windows PID reuse between process exit and `Test-OsPidAlive` is theoretically possible over long delays, though mitigated by immediate post-`WaitForExit` checks.

---

## 14. Thirteenth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-13`, P1.18)

- **P1.18 — Fail-Closed Cleanup After Successful `CreateProcessW` ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Refactored `GovJobRunner.StartSuspended()` so `hProcess` (`pi.hProcess`), `hThread` (`pi.hThread`), and `childPid` (`pi.dwProcessId`) are captured and tracked immediately upon `CreateProcessW` returning `true`, with ownership transferred to `GovSuspendedProcess` only after all pipe closes and stream initializations succeed.
  - Checked every `CloseHandle` return value for `hInRead`, `hInWrite`, `hOutWrite`, and `hErrWrite`, zeroing each handle immediately to prevent double-close or invalid-handle reuse.
  - On any post-`CreateProcessW` initialization failure before transfer, `StartSuspended()` keeps the child suspended (never calls `ResumeThread`), calls `TerminateProcess(hProcess, 1)`, waits bounded `WaitForSingleObject(hProcess, 2000)`, independently verifies OS state via `IsOsPidAlive(childPid)`, closes both `hThread` and `hProcess` checking every `CloseHandle` return, and emits `START_INIT_CLEANUP_CONFIRMED` only when termination, wait, OS exit, and both handle closes all succeed — otherwise emitting `FATAL_START_INIT_CLEANUP_FAILED` preserving the original initialization error and all cleanup errors.
  - Verified with `P1.18a` (`START_STDOUT_INIT_FAILED`), `P1.18b` (`START_STDERR_INIT_FAILED`), `P1.18c` (`START_PIPE_CLOSE_FAILED`), `P1.18d` (`START_CLEANUP_TERM_FAILED` -> `FATAL_START_INIT_CLEANUP_FAILED`, supervisor cleans up afterward), and `P1.18e` (`START_CLEANUP_PROC_CLOSE_FAILED` & `START_CLEANUP_THREAD_CLOSE_FAILED` -> `FATAL_START_INIT_CLEANUP_FAILED` even with `osAlive=False`).

---

## 15. Fourteenth Independent Review Remediation (`GOV-PHASE-0-REVIEW-REMEDIATION-14`, P1.19)

- **P1.19 — Pipe Handle & Managed Stream Ownership and Cleanup Integrity ([windows-job-runner-test-harness.ts](../packages/core/test/windows-job-runner-test-harness.ts), [windows-native.test.ts](../packages/core/test/windows-native.test.ts)):**
  - Refactored `GovJobRunner.StartSuspended()` to track all 6 native pipe handles (`hInRead`, `hInWrite`, `hOutRead`, `hOutWrite`, `hErrRead`, `hErrWrite`), `SafeFileHandle`, `FileStream`, and `StreamReader` instances independently via `released` and `unresolved` lists, preventing double-close and ensuring failed handle references are never discarded without explicit diagnostics.
  - Added `CloseOwnedPipeWithRetry()` with a bounded 1-time retry on preserved handles; persistent close failures leave the handle recorded in `unresolved` and force `pipeHandlesConfirmed = false`.
  - Added `DisposeStreamResource()` to dispose whichever single managed layer owns `stdout`/`stderr` without double-disposal, propagating any `Dispose()` error into `unresolved` and forcing `streamsConfirmed = false`.
  - Separated all 4 confirmation dimensions (`procDead`, `procHandlesConfirmed`, `pipeHandlesConfirmed`, `streamsConfirmed`): `START_INIT_CLEANUP_CONFIRMED` is emitted only when all 4 are `true`; any unresolved resource emits `FATAL_START_INIT_CLEANUP_FAILED` preserving the original initialization error and all cleanup diagnostics.
  - Verified with `P1.19a`–`P1.19e` covering simulated `CloseHandle` failures on each parent-side pipe handle (`hInRead`, `hInWrite`, `hOutWrite`, `hErrWrite`) and read handles (`hOutRead`, `hErrRead`), `SafeFileHandle.Dispose()` and `StreamReader.Dispose()` failures, multiple simultaneous cleanup failures (`hProcess` + `hOutRead` + `hErrRead`), and bounded retry success vs. retry failure.

---

## 16. Actual Validation Profile Execution Results (`Microsoft Windows NT 10.0.26300.0`, Node `v24.16.0`)

1. **`typecheck`** (`npm.cmd run typecheck`): **`PASS`** (`EXIT_CODE=0`, `0` TypeScript errors).
2. **`typecheck:prod`** (`npm.cmd run typecheck:prod`): **`PASS`** (`EXIT_CODE=0`, `0` TypeScript errors).
3. **`verify-prod-artifacts`** (`npm.cmd run verify-prod-artifacts`): **`PASS`** (`EXIT_CODE=0`, `tarball=governance-0.1.0-phase0.tgz extractedFiles=16 srcModules=14 forbiddenSymbols=0 cleanup=OK PASS`).
4. **`core-unit-tests`** (`npm.cmd run core-unit-tests`): **`14/14 PASS`** (`EXIT_CODE=0`, `fail: 0`, `skipped: 0`, `1320.3677ms`).
5. **`core-security-tests`** (`npm.cmd run core-security-tests`): **`12/12 PASS`** (`EXIT_CODE=0`, `fail: 0`, `skipped: 0`, `389099.7004ms`).
6. **`doc-link-check`** (`npm.cmd run doc-link-check`): **`PASS`** (`EXIT_CODE=0`, `files=55 links=553 broken=0 phaseSpecs=7 missingSections=0`).

---

## 17. Post-Remediation Trust-Boundary & Production-Surface Closure (`TB-01`–`TB-08`)

- [GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md](GOV-PHASE-0-POST-REMEDIATION-TRUST-BOUNDARY-AUDIT.md) — `TB-01`–`TB-08` findings, root causes, self-computed hash vs. Owner approval, production process-execution inventory, artifact exclusion verification, runtime trust-anchor immutability, frozen narrow facades, and `TB-08 REMEDIATION COMPLETE — PENDING INDEPENDENT CHATGPT WEB REVIEW AND OWNER ACCEPTANCE` status.
- [GOV-PHASE-0-OWNER-AUTHORIZATION-LIFECYCLE.md](GOV-PHASE-0-OWNER-AUTHORIZATION-LIFECYCLE.md) — Complete removal of `owner-authority.internal.ts`, hard-wired `DisabledOwnerApprovalChannel` in Phase 0, and `FutureOwnerChannelIntegrationContract`.
- [GOV-PHASE-0-PERMISSION-CEILING-SECURITY.md](GOV-PHASE-0-PERMISSION-CEILING-SECURITY.md) — Protected `setOwnerPermissionCeiling` / `setKillSwitch` (fail-closed in Phase 0), module-private `evaluatePermission`, and `instanceof PermissionSettingsStore` enforcement.
- [GOV-PHASE-0-REPLAY-PROTECTION-VERIFICATION.md](GOV-PHASE-0-REPLAY-PROTECTION-VERIFICATION.md) — Pure non-evicting `OwnerTokenReplayGuard` and monotonic clock rollback guard.
- [GOV-PHASE-0-REQUIREMENT-TRACEABILITY.md](GOV-PHASE-0-REQUIREMENT-TRACEABILITY.md) — Updated traceability matrix.
- [GOV-PHASE-0-SECURITY-INVARIANT-MATRIX.md](GOV-PHASE-0-SECURITY-INVARIANT-MATRIX.md) — Updated security invariant matrix.
- [verify-prod-artifacts.mjs](../scripts/verify-prod-artifacts.mjs) & [tsconfig.prod.json](../tsconfig.prod.json) — Real packed `.tgz` extraction into temporary directory outside repository (`extractedFiles=16 srcModules=14 forbiddenSymbols=0 cleanup=OK PASS`) and extracted-module runtime surface verification.
- `GovernanceCoreHost` frozen narrow facades & `#private` service isolation ([core-host.ts](../packages/core/src/core-host.ts), [redaction.ts](../packages/core/src/redaction.ts), [storage.ts](../packages/core/src/storage.ts), [audit-evidence.ts](../packages/core/src/audit-evidence.ts), [file-ownership-lock.ts](../packages/core/src/file-ownership-lock.ts)) — Public `host.*` references are separate `Object.freeze()` facades without `storage.db`/`close`/`validationRegistry.redactor`, while `#settings` and internal services remain exclusively in `#private` fields (`TB-06`, `TB-07`, & `TB-08`).

---

## 18. Remaining Limitations & Acceptance Gates

- `node_modules/` is installed locally for `typescript` and `@types/node` (excluded from Git via `.gitignore`; `package-lock.json` committed).
- Phase 0 remains `PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE` before Phase 1 may be authorized.
- Sensitive Owner-gated mutations (`setOwnerPermissionCeiling`, `setKillSwitch`, `registerApprovedManifest`, and cross-owner `locks.release`) remain fail-closed (`OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED`) until a genuine authenticated Owner interaction channel is built in Phases 1/3/4.
