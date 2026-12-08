# GOV-P2-3.4-C1-R4 — Exact PID Evidence, Spawn-Time Identity Bound & Early-Exit Output Drain

## 1. Status

`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

## 2. Baseline

- Baseline `origin/main` HEAD: `3393e9b1e99b96ffb3af8b62b20aeb5a6b3ba0cb` (`GOV-P2-3.4-C1-R3`)

## 3. Defects Corrected

1. **`C1-R4-01` — Exact PID Must Be Present in Inspection Evidence:**
   - `InspectWindowsProcess()` now requires the parsed `FOUND` JSON response to include an explicit integer `pid` (`obj["pid"] is long`) equal to the requested `pid` (`foundPid > 0 && foundPid == (long)pid`). Never substitutes the requested `pid` when omitted; missing, `null`, non-integer, or mismatched `pid` returns `INSPECTION_FAILED`.
2. **`C1-R4-02` — Both Bounds of Backend Creation Time Validated:**
   - `VerifyStrictBackendIdentity()` now requires a valid, non-empty `spawnedStartedAt` and enforces both bounds `[spawnDt - 5s, spawnDt + 5s]` on `proc.CreationDate` across both initial and pre-termination inspections, while preserving exact `CreationDate` equality between the two phases. The `±5s` tolerance accounts for spawn-to-metadata recording latency and WMI/CIM timestamp precision while rejecting pre-existing processes (`< -5s`) and PID reuse (`> +5s`).
3. **`C1-R4-03` — Drain Coordinator Output Before Early-Exit Cleanup:**
   - Replaced `Thread.Sleep(50)` with explicit bounded draining of `stdoutDoneEvent` and `stderrDoneEvent` (plus `proc.WaitForExit(...)`) before calling `CancelOutputRead()`/`CancelErrorRead()` and reading `spawnedServerPid`. `TryRecordSpawnedInfo()` also rejects duplicate `GOVERNANCE_LAUNCHER_SPAWNED` records.

## 4. Changed-File Inventory

- `implementation/owner-console/packaging/GovernanceLauncher.cs`
- `implementation/owner-console/packaging/dist/GovernanceLauncher.exe` (rebuilt)
- `implementation/owner-console/test/launcher.test.js`
- `reports/agentloop/GOV-P2-3.4-C1-R4.md`

## 5. Exact Test Commands & Exit Codes

- `node --test C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js` -> **Exit `0`**, **18/18 PASS**
- `node --test C:\PROJECT\Governance\implementation\extension-host\test\host.test.js` -> **Exit `0`**, **19/19 PASS**
- `node --test C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js` -> **Exit `0`**, **10/10 PASS**
- `node --test C:\PROJECT\Governance\implementation\broker\test\ef51.test.js` -> **Exit `0`**, **7/7 PASS**
- `node C:\PROJECT\Governance\implementation\broker\test\phase1.test.js` -> **Exit `0`**, **31/31 PASS**

## 6. Production-State Non-Modification Evidence

- Production `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), Edge HKCU Native Messaging registration, Edge profile, and pre-existing processes were not modified.
