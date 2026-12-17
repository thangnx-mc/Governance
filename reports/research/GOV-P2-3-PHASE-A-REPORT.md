# GOV-P2-3 — Phase A Implementation Report: Resource Admission Controller & Runtime Supervision

**Task ID:** `GOV-P2-3` (Phase A Only)  
**Baseline SHA:** `83059bb371edacd78c8345d4871d1851917b045c` (R3 Remediation; R2: `4975a8d0fc894941076b66e8aee6e22f1f84e467`; R1: `8dbdebac7fd806861a03d82c3d7d9f7a3faa11d7`; Phase A Initial: `dbd9dc14f6a732d19bfc9fc5340208d9eb034cef`)  
**Approved Plan:** `reports/research/GOV-P2-3-PROTOTYPE-PLAN.md` (`R1`, `dbd9dc14f6a732d19bfc9fc5340208d9eb034cef`)  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Date:** `2026-12-18`  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`

---

## 1. Implemented Components & Files Changed

All Phase A code lives strictly inside the isolated GOV-specific directory `implementation/v2/assistant-prototype/` (zero edits to `implementation/v2/{core,mcp,desktop,cua-prototype}`, `implementation/broker/state/`, canonical `docs/`, or `PHASE-PLAN.md`):

- `implementation/v2/assistant-prototype/src/resource-telemetry.js` — 7-category Windows telemetry collector with `OBSERVED | UNKNOWN | ERROR` envelopes, freshness validation (`15s` default), strict `value: null` on `UNKNOWN`/`ERROR`, and WMI/DXGI semantic separation.
- `implementation/v2/assistant-prototype/src/resource-admission.js` — Resource Admission Controller implementing provisional R1 thresholds (`GPU_Q4`, `GPU_Q8`, `CPU_Q4`, `CPU_Q8`), separated health (`HEALTHY | WARNING | RESOURCE_BLOCKED`) vs admission outcome (`ADMITTED | DENIED`), CPU fallback gating, R1 report contract, and anti-oscillation hysteresis (`+300 MiB` RAM/commit, `+250 MiB` VRAM, 2 polls `5s` apart, `15s` cooldown).
- `implementation/v2/assistant-prototype/src/runtime-supervisor.js` — Governance-owned child process supervisor with `(pid, executablePath, startTimeUtc)` identity verification, Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) lifecycle cleanup, startup/timeout/cancellation/abnormal-exit handling, and pressure-triggered stop distinguishing `WORK_BLOCKED`, `GRACEFUL_STOP_REQUESTED`, `FORCED_TERMINATION`, `CLEANUP_VERIFIED`, `CLEANUP_FAILED`, and `IDENTITY_MISMATCH_REFUSED`.
- `implementation/v2/assistant-prototype/src/index.js` & `README.md` — Module exports and scope documentation.
- `implementation/v2/assistant-prototype/test/resource-telemetry.test.js`
- `implementation/v2/assistant-prototype/test/resource-admission.test.js`
- `implementation/v2/assistant-prototype/test/runtime-supervisor.test.js`
- `reports/research/GOV-P2-3-PHASE-A-REPORT.md` (this report).

---

## 2. Resource Metric Sources, Semantics & Limitations

| Metric | Primary Source | Fallback Source | Limitations / Semantics |
| :--- | :--- | :--- | :--- |
| `physicalAvailRam` (`MiB`) | `win32:GlobalMemoryStatusEx` (`ullAvailPhys`) | `wmi:Win32_OperatingSystem.FreePhysicalMemory` | Never includes pagefile; WMI fallback is KiB-rounded. |
| `commitLimit`, `commitTotal`, `commitHeadroom` (`MiB`) | `win32:GetPerformanceInfo` (`CommitLimit * PageSize`, `CommitTotal * PageSize`, `CommitLimit - CommitTotal`) | `wmi:Win32_OperatingSystem.VirtualMemory` | Validates `PageSize > 0` and underflow/overflow; WMI fallback tagged `wmi_approximate_not_exact_getperformanceinfo`. |
| `pagefileStatus` (`MiB`) | `wmi:Win32_PageFileUsage` | None (`UNKNOWN`) | `diagnosticOnly: true`; never added to physical RAM or commit headroom. |
| `dedicatedVramFree` (`MiB`) | `nvidia-smi` (`memory.total, used, free`) | DXGI `IDXGIAdapter3::QueryVideoMemoryInfo(LOCAL)` | DXGI budget is OS-managed, not physical total VRAM; DXGI fallback returns `UNKNOWN` (`DXGI_BUDGET_NOT_PHYSICAL_FREE_VRAM`) rather than fabricating free VRAM. |
| `sharedGpuMemory` (`MiB`) | `wmi:GPUAdapterMemory` (`SharedUsage`) | None (`UNKNOWN`) | `diagnosticOnly: true`; strictly separate from dedicated VRAM. |
| `processMemory` (`MiB`) | `win32:Get-Process` (`WorkingSet64`, `PrivateMemorySize64`, `Path`, `StartTime`) | `nvidia-smi --query-compute-apps` | Strictly separates Working Set from Private Bytes; tracked by verified PID. |

---

## 3. Admission Behavior & Provisional Threshold Table (`[ESTIMATE]`)

All thresholds remain provisional `[ESTIMATE]` engineering values pending Phase B empirical calibration:

| Profile | Hard Minimum (`RESOURCE_BLOCKED`) | Warning Range | Healthy Range |
| :--- | :--- | :--- | :--- |
| `GPU_Q4` | `< 2,000` VRAM OR `< 1,800` PhysRAM OR `< 2,000` Commit | `2,000–2,399` VRAM or `1,800–2,399` PhysRAM or `2,000–2,499` Commit | `>= 2,400` VRAM, `>= 2,400` PhysRAM, `>= 2,500` Commit |
| `GPU_Q8` | `< 2,600` VRAM OR `< 1,800` PhysRAM OR `< 2,000` Commit | `2,600–2,899` VRAM or `1,800–2,399` PhysRAM or `2,000–2,499` Commit | `>= 2,900` VRAM, `>= 2,400` PhysRAM, `>= 2,500` Commit |
| `CPU_Q4` | `< 3,200` PhysRAM OR `< 3,200` Commit | `3,200–3,599` PhysRAM or Commit | `>= 3,600` PhysRAM AND `>= 3,600` Commit |
| `CPU_Q8` | `< 4,000` PhysRAM OR `< 4,000` Commit | `4,000–4,399` PhysRAM or Commit | `>= 4,400` PhysRAM AND `>= 4,400` Commit |

---

## 4. Test & Build Verification Results

- **Phase A Tests (`implementation/v2/assistant-prototype/test/*.test.js`):** **`25/25` passed** (`7` suites, `0` failed, `0` skipped):
  - **Unit / Mocked (`21/21` passed):** Physical RAM & commit conversions, underflow/invalid API errors, WMI/DXGI semantic separation, `UNKNOWN`/`ERROR` `value: null` & stale timestamps, Working Set vs Private Bytes, GPU/CPU Q4/Q8 thresholds, CPU fallback gating, `WARNING` vs `allowOnWarning` policy separation, approximate WMI commit fail-closed rejection, hysteresis (`+300/+250 MiB`, 2 polls `5s` apart, `15s` cooldown), `ResumeThread` success / `0xFFFFFFFF` failure / cleanup failure (`RESUME_FAILED_CLEANUP_FAILED`), 3-state native inspection errors (nonexistent PID `87`, `ACCESS_DENIED` `5`, `INVALID_HANDLE` `6`, PowerShell `ENOENT`, malformed JSON), cleanup refusal on `INSPECTION_ERROR`, and exact creation-time identity verification (rejecting `+500 ms` and `+1 ms` within 2 seconds, exe mismatch, missing/invalid creation time).
  - **Windows Host Integration (`4/4` passed on Windows 11 Build 26300):**
    1. Live `collectWindowsTelemetry()` preferred primary `win32:GlobalMemoryStatusEx` and `win32:GetPerformanceInfo`, observed `Win32_PageFileUsage` in verified MiB matching `CommitLimit - PhysicalTotal`, `nvidia-smi`, `sharedGpuMemory`, and live `node.exe` PID memory.
    2. Live `collectWindowsTelemetry({ forcePrimaryMemoryFailure: true })` actually invoked `Win32_OperatingSystem` WMI fallback (`wmi:Win32_OperatingSystem.FreePhysicalMemory` and `wmi_approximate_not_exact_getperformanceinfo`).
    3. Native Win32 `defaultInspectProcessWindows()` (`InspectProcessNative` via `OpenProcess` + `GetExitCodeProcess`) distinguished self (`EXISTS` with `creationFileTimeTicks`), nonexistent PID `99999999` (`NOT_FOUND`, `win32Error: 87`), and System PID `4` (`INSPECTION_ERROR`, `ACCESS_DENIED`, `win32Error: 5`).
    4. Default `createRuntimeSupervisor()` spawned a real harmless `node` child via `createWindowsJobProcessLauncher()`, verified `jobObjectAttached: true`, `inJobVerified: true` (`IsProcessInJob`), verified `ResumeThread` + exact `creationFileTimeTicks`, refused handle-bound mismatch against an independent sibling, cleanly terminated only the owned child (`CLEANUP_VERIFIED` + `NOT_FOUND`), and left the sibling untouched (`EXISTS`).
- **Existing V2 Node Regressions:** **`59/59` passed** (`19` suites, `0` failed, `0` skipped) across `core-foundation.test.js`, `evidence-collector.test.js`, `mcp-gateway.test.js`, `desktop-bridge.test.js`, and `cua-proxy.test.js`.
- **`.NET 10` Desktop Build & Test (`dotnet test implementation/v2/desktop/Governance.V2.Desktop.sln --nologo`):** **`5/5` passed** (`0` failed, `0` skipped).

---

## 5. Observed Live Footprint & Snapshot (`2026-12-17T20:48:42Z`)

- **Controller Self-Footprint (Measured Live via `collectWindowsTelemetry` on `node.exe` PID `23180`):** **`35.4 MiB` Working Set / `19.4 MiB` Private Bytes**, `0` GPU VRAM.
- **Live Host Admission Evaluation (`GPU_Q4`):** Correctly returned **`RESOURCE_BLOCKED` (`DENIED`)** with `failedConditions: ["physicalAvailRam:789.1<1800MiB"]` (`commitHeadroom: 8304.1 MiB`, `dedicatedVramFree: 3067 MiB`, `pagefileStatus: 3235/18432 MiB diagnosticOnly`, `sharedGpuMemory: 1210.2 MiB diagnosticOnly`).

---

## 6. Boundary Confirmations, Limitations & Unresolved Risks

- **Zero Phase B Downloads / Installations:** Confirmed no Hermes, Python venv, `llama.cpp`, CUDA runtime, or AI models were downloaded, installed, or executed.
- **Data & Process Safety:** Confirmed `implementation/broker/state/` is intact and no unrelated processes or Owner applications were modified or terminated.
- **Known Limitations:**
  - Job Objects (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) manage lifecycle/cleanup only — **not** an OS security sandbox.
  - Telemetry collection spawns short-lived `powershell.exe` + `nvidia-smi` per on-demand check (~`2–4s` cold PowerShell/Add-Type overhead); continuous high-frequency polling is intentionally avoided.
  - All thresholds remain provisional `[ESTIMATE]` values until Phase B live inference calibration.

---

## 7. R1 Remediation Summary (Findings & Resolutions)

1. **Critical Fix A — Real Default Windows Job Object Integration:** Replaced the optional/mock-only `attachJobObjectFn` path with `createWindowsJobProcessLauncher()` as the default Windows launch path in `createRuntimeSupervisor()`. Spawns child `CREATE_SUSPENDED | CREATE_NO_WINDOW`, creates Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, calls `AssignProcessToJobObject` + `IsProcessInJob` before `ResumeThread`, retains `hJob` + `hProcess` for the complete lifecycle, and fails startup closed (`JOB_OBJECT_REQUIRED_FAILED`) if Job Object attachment fails.
2. **Critical Fix B — Fail-Closed 3-State Process Inspection & Handle-Bound Cleanup:** Implemented `PROCESS_INSPECT_STATUS` (`EXISTS | NOT_FOUND | INSPECTION_ERROR`). `defaultInspectProcessWindows()` preserves PowerShell unavailability, access denied, and malformed JSON as `INSPECTION_ERROR`. Startup fails closed (`IDENTITY_UNVERIFIED`) without fabricating `executablePath` or `startTimeUtc`. Cleanup reports `CLEANUP_VERIFIED` **only** on confirmed `NOT_FOUND` (reporting `CLEANUP_VERIFICATION_FAILED` on `INSPECTION_ERROR`), and `VerifyAndTerminateByPidHandle()` opens `hProcess` once and verifies both `QueryFullProcessImageNameW` and `GetProcessTimes` on that exact same handle before `TerminateProcess`.
3. **High Fix C — `Win32_PageFileUsage` Units Empirical Verification:** Verified against Microsoft Learn (`Win32_PageFileUsage`: CIM qualifier `units("megabytes")`) and live host telemetry (`CommitLimit 34,540.5 MiB - PhysicalTotal 16,108.5 MiB = 18,432.0 MiB == Win32_PageFileUsage.AllocatedBaseSize 18432`) that `Win32_PageFileUsage` properties are already in **MiB**, not KiB (unlike `Win32_OperatingSystem.FreePhysicalMemory` / `TotalVirtualMemorySize`, which are in KiB and divided by `1024`). Tagged `pagefileStatus` with `semantics: 'wmi_win32_pagefileusage_megabytes_verified'`, `diagnosticOnly: true`, and cross-checked it in a live Windows integration test.
4. **High Fix D — Live WMI Fallback Collection & Fail-Closed Approximate Commit:** Connected `Win32_OperatingSystem` WMI fallback (`FreePhysicalMemory`, `TotalVirtualMemorySize`, `FreeVirtualMemory`) inside `collectWindowsTelemetry()` when primary Win32 APIs fail (verified live via `forcePrimaryMemoryFailure: true`), preserving `wmi_approximate_not_exact_getperformanceinfo`, and updated `resource-admission.js` (`allowApproximateWmiCommit: false` default) to fail closed (`APPROXIMATE_WMI_COMMIT_NOT_AUTHORITATIVE`) on approximate WMI commit data.

---

## 8. R2 Targeted Runtime Supervisor Remediation

1. **Finding A — Verify `ResumeThread` Result:** Added `GovJobHelper.ResumeOrCleanup()` in `runtime-supervisor.js`, checking `ResumeThread(hThread) == 0xFFFFFFFF`, capturing `Marshal.GetLastWin32Error()`, terminating only the newly created child via `TerminateJobObject` + `TerminateProcess` + `WaitForSingleObject`, and reporting `RESUME_THREAD_FAILED` without emitting `STARTED` or entering `READY`. Added `verifyResumeThreadResult()` and `resumeFn` hook in `createRuntimeSupervisor()` to test success, `0xFFFFFFFF`, cleanup, and `RESUME_FAILED_CLEANUP_FAILED`.
2. **Finding B — Native Win32 Process Inspection:** Replaced `Get-Process -ErrorAction SilentlyContinue` in `defaultInspectProcessWindows()` with `GovJobHelper.InspectProcessNative(pid)` using `OpenProcess(0x1000)` + `GetExitCodeProcess` + `QueryFullProcessImageNameW` + `GetProcessTimes`. Positively distinguishes `NOT_FOUND` (`ERROR_INVALID_PARAMETER = 87` or `exitCode != 259`), `EXISTS` (`STILL_ACTIVE = 259`), and `INSPECTION_ERROR` (`ACCESS_DENIED = 5`, `INVALID_HANDLE = 6`, or other Win32 errors) — verified on Windows 11 host against `process.pid`, `99999999`, and System PID `4`.
3. **Finding C — Exact Creation-Time Identity Verification:** Removed the `2,000 ms` tolerance in `VerifyIdentityOnHandle()` and `identitiesMatch()`. `GovJobHelper.GetHandleCreationFileTimeTicks()` extracts the exact 64-bit `FILETIME` ticks from `GetProcessTimes` (`0` tick tolerance), and ISO `startTimeUtc` fallback requires exact UTC tick/millisecond equality (`0 ms` tolerance), rejecting `+500 ms` and `+1 ms` differences within 2 seconds.

---

## 9. R3 Targeted Remediation — Fail-Closed Incomplete Native Inspection

- **`GovJobHelper.InspectProcessNative(pid)` (`runtime-supervisor.js`):** Hardened so `OpenProcess` + `STILL_ACTIVE` alone never return `EXISTS`. `QueryFullProcessImageNameW` must succeed and return a non-empty path (otherwise `INSPECTION_ERROR` with `WIN32_QUERY_IMAGE_NAME_FAILED` + immediate `Marshal.GetLastWin32Error()` or `EMPTY_IMAGE_PATH`), and `GetProcessTimes` is called **once** to derive both `creationFileTimeTicks` and `startTimeUtc` from the same `FILETIME` (otherwise `INSPECTION_ERROR` with `WIN32_GET_PROCESS_TIMES_FAILED` + immediate `Marshal.GetLastWin32Error()` or `INVALID_CREATION_FILETIME`).
- **`normalizeNativeInspectionPayload()` (`runtime-supervisor.js`):** Enforces on the JS boundary that any `EXISTS` payload missing valid `pid`, non-empty `executablePath`, or creation time is reclassified to `INSPECTION_ERROR` (`INCOMPLETE_IDENTITY_FIELDS`) and never treated as `NOT_FOUND` or `CLEANUP_VERIFIED`.
- **Verification:** Phase A suite **`25/25` passed** (`21/21` unit/mocked + `4/4` Windows Host Integration), including new R3 regression assertions for incomplete `EXISTS` payloads, `WIN32_QUERY_IMAGE_NAME_FAILED`, `WIN32_GET_PROCESS_TIMES_FAILED`, and `WIN32_GET_EXIT_CODE_FAILED`.
