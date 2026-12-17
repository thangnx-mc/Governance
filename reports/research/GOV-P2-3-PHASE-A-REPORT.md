# GOV-P2-3 — Phase A Implementation Report: Resource Admission Controller & Runtime Supervision

**Task ID:** `GOV-P2-3` (Phase A Only)  
**Baseline SHA:** `dbd9dc14f6a732d19bfc9fc5340208d9eb034cef`  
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

- **Phase A Tests (`implementation/v2/assistant-prototype/test/*.test.js`):** **`16/16` passed** (`5` suites, `0` failed, `0` skipped):
  - **Unit / Mocked (`14/14` passed):** Physical RAM & commit conversions, underflow/invalid API errors, WMI/DXGI semantic separation, `UNKNOWN`/`ERROR` `value: null` & stale timestamps, Working Set vs Private Bytes, GPU/CPU Q4/Q8 thresholds, CPU fallback gating, `WARNING` vs `allowOnWarning` policy separation, hysteresis (`+300/+250 MiB`, 2 polls `5s` apart, `15s` cooldown), startup/timeout/cancellation/abnormal exit, identity-mismatch refusal, cleanup failure & pressure work-blocking.
  - **Windows Host Integration (`2/2` passed on Windows 11 Build 26300):**
    1. Live `collectWindowsTelemetry()` observed `win32:GlobalMemoryStatusEx`, `win32:GetPerformanceInfo`, `wmi:Win32_PageFileUsage`, `nvidia-smi`, `sharedGpuMemory`, and live `node.exe` PID memory.
    2. Live `createRuntimeSupervisor` spawned a harmless `node` child, verified live Windows PID identity, cleanly terminated only the owned child (`CLEANUP_VERIFIED`), and left an independent non-owned sibling process untouched.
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
