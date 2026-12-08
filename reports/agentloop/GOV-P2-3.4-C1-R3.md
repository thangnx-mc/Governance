# GOV-P2-3.4-C1-R3 — Early Coordinator Exit Cleanup, Bounded Process Inspection & Strict Backend Identity

## 1. Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline

- Baseline `origin/main` HEAD: `f9526ae61eab216d53528983fa083b149a4acdf2` (`GOV-P2-3.4-C1-R2`)

## 3. Defects Corrected

1. **`C1-R3-01` — Early Coordinator Exit Backend Cleanup:**
   - When the Node.js coordinator exits before `GOVERNANCE_LAUNCHER_READY`, `GovernanceLauncher.cs` no longer assumes the spawned backend exited. If `spawnedServerPid > 0` without a verified `GOVERNANCE_LAUNCHER_CANCEL_ACK`, `VerifyAndCleanupOwnedBackend()` runs within the unified `cleanupDeadlineUtc` and requires verified `NOT_FOUND` (preserving `.launcher.attempt.<pid>.json` and reporting remaining PID(s) on failure).
2. **`C1-R3-02` — Truly Bounded Async PowerShell/CIM Inspection:**
   - `InspectWindowsProcess(int pid, int timeoutMs)` replaced synchronous `ReadToEnd()` with asynchronous `OutputDataReceived` / `ErrorDataReceived` + `WaitForExit(boundedTimeout)`. If the inspection deadline expires, `p.Kill()` terminates only that exact PowerShell process and returns `INSPECTION_FAILED` (never `NOT_FOUND`).
3. **`C1-R3-03` — Strict Two-Phase Backend Identity & PID-Reuse Protection:**
   - `VerifyStrictBackendIdentity()` requires non-empty `expectedNodeExe`, `expectedServerPath`, `Name` (`node.exe`), `ExecutablePath`, `OwnerSid` (`CurrentUser`), `CommandLine` (exact token match via `CommandLineMatchesExactScript()`), and valid `CreationDate` (checked against `spawnedStartedAt + 5s`).
   - Captures initial `CreationDate`, `ExecutablePath`, `CommandLine`, `OwnerSid`, re-inspects immediately before `taskkill /PID <serverPid> /T /F`, rejects any identity change/PID reuse, and polls for `NOT_FOUND` within `cleanupDeadlineUtc`.
4. **`C1-R3-04` — Single End-to-End Cleanup Deadline:**
   - `cleanupDeadlineUtc = DateTime.UtcNow.AddMilliseconds(cancelTimeoutMs)` governs coordinator wait, coordinator kill, initial inspection, pre-termination re-inspection, `taskkill` wait, and post-termination polling (`RemainingMs(cleanupDeadlineUtc)`).

## 4. Changed-File Inventory

- `implementation/owner-console/packaging/GovernanceLauncher.cs`
- `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (rebuilt)
- `implementation/owner-console/test/launcher.test.js`
- `reports/agentloop/GOV-P2-3.4-C1-R3.md`

## 5. Exact Test Commands & Exit Codes

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js` -> **Exit `0`**, **17/17 PASS** (`100758.5219 ms`)
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> **Exit `0`**, **19/19 PASS**
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> **Exit `0`**, **10/10 PASS**
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> **Exit `0`**, **7/7 PASS** (`2028.2038 ms`)
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> **Exit `0`**, **31/31 PASS**

## 6. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified.
