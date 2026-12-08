# GOV-P2-3.4-C1-R5 — Output Drain Completion Enforcement & No-Orphan Failure Handling

## 1. Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline

- Baseline `origin/main` HEAD: `91dc7ffce53ece2be4a2bff48a9ee67b77815788` (`GOV-P2-3.4-C1-R4`)

## 3. Defects Corrected

1. **`C1-R5-01` — Enforce Stdout Drain Completion:**
   - `RunCoordinatorHandshake()` now captures the boolean return values of `stdoutDoneEvent.WaitOne(drainOutMs)` and `stderrDoneEvent.WaitOne(drainErrMs)`, freezes further `SPAWNED` capture (`freezeSpawnedRecords = true`) once the bounded drain finishes, and cancels async readers only afterward.
2. **`C1-R5-02` — Fail-Closed Handling When Stdout Drain Is Incomplete:**
   - If `earlySrvPid > 0` (a valid `SPAWNED` record was already captured), `VerifyAndCleanupOwnedBackend()` executes identity-verified cleanup even if stdout/stderr EOF timed out.
   - If `earlySrvPid <= 0 && !stdoutDrained`, the launcher **refuses** to assume no backend was spawned, fails closed with an explicit error (`stdout drain timed out before EOF; cannot verify whether a backend process was spawned (fail-closed)`), preserves attempt/lock metadata, and exits non-zero.
   - Bounded stderr drain timeout never causes an unbounded wait or conceals the stdout/backend cleanup result.

## 4. Changed-File Inventory

- `implementation/owner-console/packaging/GovernanceLauncher.cs`
- `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (rebuilt)
- `implementation/owner-console/test/launcher.test.js`
- `reports/agentloop/GOV-P2-3.4-C1-R5.md`

## 5. Exact Test Commands & Exit Codes

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js` -> **Exit `0`**, **19/19 PASS** (`120995.3465 ms`)
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> **Exit `0`**, **19/19 PASS**
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> **Exit `0`**, **10/10 PASS**
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> **Exit `0`**, **7/7 PASS** (`2324.7803 ms`)
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> **Exit `0`**, **31/31 PASS**

## 6. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified.
