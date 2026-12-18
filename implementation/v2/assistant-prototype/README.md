# Governance V2 — `GOV-P2-3` Bounded Assistant Prototype (Phase A & Phase B)

Isolated prototype module (`implementation/v2/assistant-prototype/`) evaluating Windows Resource Admission, Job-Object runtime supervision, and locked-down Hermes Agent containment (`Command Contract v1`).

## Scope & Isolation Boundaries
- **Prototype-only:** Isolated from production Governance Core, MCP Gateway, Desktop UI, CUA, credentials, and `implementation/broker/state/`.
- **Runtime Artifacts:** Stored strictly under `%LOCALAPPDATA%\Governance\v2\assistant-prototype\` (`venv\`, `hermes-src\`, `hermes-home\`).
- **Job Objects are lifecycle/cleanup only** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), NOT an OS security sandbox.
- **Python `sys.addaudithook` is defense-in-depth only** and does not defend against same-SID native code compromise.
- **All admission thresholds are provisional `[ESTIMATE]` values** pending empirical calibration with live `llama-server.exe` when host physical RAM permits.

## Modules
### Phase A (Resource Admission & Supervision)
- `src/resource-telemetry.js`: 7-category Windows telemetry (`GlobalMemoryStatusEx`, `GetPerformanceInfo`, `Win32_PageFileUsage`, `nvidia-smi` / DXGI semantics, `GPUAdapterMemory` shared GPU memory, per-PID Working Set & Private Bytes) with strict `OBSERVED | UNKNOWN | ERROR` envelopes.
- `src/resource-admission.js`: Provisional `GPU_Q4`, `GPU_Q8`, `CPU_Q4`, `CPU_Q8` thresholds, separated health (`HEALTHY | WARNING | RESOURCE_BLOCKED`) vs admission outcome (`ADMITTED | DENIED`), fail-closed `UNKNOWN`/stale handling, CPU fallback gating, and anti-oscillation hysteresis.
- `src/runtime-supervisor.js`: Identity-verified (`pid + executablePath + exact FILETIME ticks`) child process lifecycle supervision with real Windows Job Object containment and verified `ResumeThread` handling.

### Phase B (Containment Bridge & Sidecar Runner)
- `src/mock-core-bridge.js`: Isolated `Command Contract v1` stdio JSON-RPC stub enforcing the 9-tool allowlist, canonical path-jail checks, `PENDING_APPROVAL`-only inbox submission with `idempotencyKey` deduplication, fail-closed rejection of `task.approve`/`terminal`/`execute_code`/malformed IPC, and durable `fsync` JSONL audit logging.
- `src/governance_hermes_sidecar.py`: Locked-down Python 3.14 wrapper enforcing loopback-only `base_url`, scrubbed env, isolated `HERMES_HOME`, `sys.addaudithook` loopback-only socket guard, pre-import autodiscovery/registry containment, sealed 9-tool `ToolRegistry`, and JSON-RPC turn loop.
- `src/sidecar-runner.js`: Wires `createRuntimeSupervisor()` to supervise `governance_hermes_sidecar.py` over loopback RPC and provides `evaluateWindowsOsIsolation()` (Windows Low-Integrity Restricted Token probe).

## Running Tests
Run test files sequentially to avoid parallel PowerShell `Add-Type` contention:
```powershell
Get-ChildItem implementation/v2/assistant-prototype/test/*.test.js | Sort-Object Name | ForEach-Object { node --test $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
```
