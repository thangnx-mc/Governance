# Governance V2 — `GOV-P2-3` Phase A: Resource Admission & Runtime Supervision

Phase A implements the Windows Resource Admission Controller, R1 Admission Report Contract, and Governance-owned child process supervisor inside an isolated prototype module (`implementation/v2/assistant-prototype/`).

## Scope Boundaries (Phase A Only)
- **No Hermes / Python / llama.cpp / GGUF downloads or installations.**
- **No live AI inference.**
- **Job Objects are lifecycle/cleanup only** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), NOT an OS security sandbox.
- **All admission thresholds are provisional `[ESTIMATE]` values** pending empirical calibration in Phase B.

## Modules
- `src/resource-telemetry.js`: 7-category Windows telemetry (`GlobalMemoryStatusEx`, `GetPerformanceInfo`, `Win32_PageFileUsage`, `nvidia-smi` / DXGI semantics, `GPUAdapterMemory` shared GPU memory, per-PID Working Set & Private Bytes) with strict `OBSERVED | UNKNOWN | ERROR` envelopes.
- `src/resource-admission.js`: Provisional `GPU_Q4`, `GPU_Q8`, `CPU_Q4`, `CPU_Q8` thresholds, separated health (`HEALTHY | WARNING | RESOURCE_BLOCKED`) vs admission outcome (`ADMITTED | DENIED`), fail-closed `UNKNOWN`/stale handling, CPU fallback gating, and anti-oscillation hysteresis (`+300 MiB` RAM/commit, `+250 MiB` VRAM, 2 polls 5s apart, 15s cooldown).
- `src/runtime-supervisor.js`: Identity-verified (`pid + executablePath + startTimeUtc`) child process lifecycle supervision, startup/timeout/cancellation/abnormal-exit handling, and pressure-triggered stop without touching unrelated processes.

## Running Tests
```powershell
node --test implementation/v2/assistant-prototype/test/*.test.js
```
