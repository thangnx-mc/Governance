# GOV-P2-3 — Bounded Hermes Sidecar Prototype & Resource Admission Design Plan

**Task ID:** `GOV-P2-3` (Bounded Prototype & Resource Admission Design)  
**Owner Authorization:** `APPROVED — Strategy B time-boxed prototype, subject to independent review and explicit pivot criteria`  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Baseline Commit:** `39144ad40f31b3fd71bc2442d4ab67ab47d066dd`  
**Research Baselines:** `reports/research/GOV-HERMES-INTEGRATION-RESEARCH-01.md` (R3) & `reports/environment/GOV-ENV-01-LOCAL-AI-HARDWARE-AUDIT.md`  
**Date:** `2026-12-18`  
**Remediation Pass:** `GOV-P2-3-R1` (Baseline: `b53be41a5bb042b7707b6a3ebcd47ea80bf9cd65`)  
**Status:** `GOV-P2-3 PLAN R1 COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`

> [!IMPORTANT]
> **Planning-Only Deliverable:** This document defines the bounded execution plan for the `GOV-P2-3` spike. No prototype code was written, no Hermes environment or model was installed/downloaded, and no canonical `docs/`, `PHASE-PLAN.md`, or existing `implementation/v2/` modules were modified.

---

## 1. Scope, Boundaries & Non-Goals

- **Conditional Candidate:** `NousResearch/hermes-agent` (`bdec71028897427c0ac284bfadabf0449737725c`, `v1.0.6`, `MIT`) remains a **conditional Assistant runtime candidate**, not an approved production dependency.
- **Core & Executor Authority:** Governance Core remains the sole authority for policies, permissions, approvals, tasks, evidence, and audit. Antigravity Desktop Agent remains the sole Executor.
- **Explicit Non-Goals:**
  - Do **not** implement `P2-1`, `P2-2`, `P2-5` (Desktop UI), `P2-6` (Telegram), or deploy Hermes as the production Assistant.
  - Do **not** enable Hermes `terminal`, `code_execution`, `plugins`, external `MCP`, `browser`, `CUA`, `subagents`, `cron`, or `/yolo`.
  - Do **not** grant unrestricted filesystem or network access, modify `implementation/v2/{core,mcp,desktop,cua-prototype}`, or touch existing `%LOCALAPPDATA%\Governance` production/runtime state.

---

## 2. Canonical Documentation & Prerequisite Reconciliation (`P1` / `P2-1` / `P2-2`)

- **`[FACT]` Current `docs/planning/PHASE-PLAN.md` State:** `P1` is the active phase (`GOV-P1-1..3` approved; `GOV-P1-5` and `GOV-CUA-INTEGRATION-01` complete pending review; `GOV-P1-0`/`P1-4` not yet executed). `GOV-P2-1` (Assistant Foundation & Conversation Store) and `GOV-P2-2` (Command Contract `v1` Core Gateway) do **not** exist yet.
- **Prerequisite Decoupling Strategy:** To run the `GOV-P2-3` prototype cleanly without blocking on or prematurely implementing `P2-1`/`P2-2`:
  - The prototype uses an isolated **mock `Command Contract v1` stdio stub** (`mock-core-bridge.js`) implementing the exact 9-tool schema, fail-closed rejection of `task.approve`/`task.reject`/forbidden actions, and durable JSONL audit logging.
  - Production wiring into `Governance Core` remains strictly gated on `GOV-P2-1`, `GOV-P2-2`, and Owner sign-off on the prototype exit gate.
- **Proposed Future Canonical Doc Updates (`DRAFT — NOT APPLIED`):** Any update to `docs/planning/PHASE-PLAN.md` or `docs/architecture/TARGET-ARCHITECTURE.md` is deferred until after Independent Architect Review and Owner approval.

---

## 3. First-Class Resource Admission Controller Design

### 3.1 Mandatory 7-Category Telemetry Model (`OBSERVED | UNKNOWN | ERROR`)
Every telemetry sample MUST carry `{ value, unit, source, timestampUtc, status: "OBSERVED" | "UNKNOWN" | "ERROR", errorCode }`. Any unavailable metric MUST remain **`UNKNOWN`** — never fabricated or silently treated as `0`.

| Metric Category | Primary Windows API / Tool | Fallback Source | Strict Rules |
| :--- | :--- | :--- | :--- |
| **1. Physical Available RAM (`MiB`)** | `GlobalMemoryStatusEx` (`ullAvailPhys`) | `Win32_OperatingSystem.FreePhysicalMemory` | Never substituted by virtual memory or pagefile capacity. |
| **2. Commit Limit & Commit Charge (`MiB`)** | `GetPerformanceInfo` (`CommitLimit * PageSize`, `CommitTotal * PageSize`) | `Win32_OperatingSystem` (`TotalVirtualMemorySize`, `FreeVirtualMemory`) | Explicit separate fields (`commitLimitMiB`, `commitTotalMiB`). |
| **3. Commit Headroom (`MiB`)** | Derived: `CommitLimit - CommitTotal` | `UNKNOWN` if either input is not `OBSERVED` | Used alongside Physical Available RAM, never instead of it. |
| **4. Pagefile Status** | `Win32_PageFileUsage` (`AllocatedBaseSize`, `CurrentUsage`, `PeakUsage`) | `Win32_PageFileSetting` (`InitialSize`, `MaximumSize`) | Diagnostic/pressure signal only; never treated as physical RAM. |
| **5. Dedicated GPU VRAM (`MiB`)** | `nvidia-smi --query-gpu=memory.total,memory.used,memory.free --format=csv,noheader,nounits` | DXGI `IDXGIAdapter3::QueryVideoMemoryInfo(LOCAL)` | Dedicated VRAM only. |
| **6. Shared GPU Memory (`MiB`)** | `Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory` (`SharedUsage`) | DXGI `QueryVideoMemoryInfo(NON_LOCAL)` | **Reported separately; NEVER added to dedicated VRAM.** |
| **7. Process-Attributable Memory** | `GetProcessMemoryInfo` / `Get-Process` (Working Set + Private Bytes) for Governance, Hermes PID, `llama-server` PID | `nvidia-smi --query-compute-apps=pid,used_gpu_memory` | Tracked only for verified Governance-owned PIDs. |

**Strict Memory-Separation Rules:**
- Physical RAM must never include pagefile capacity.
- Commit Charge and Commit Limit must be reported and evaluated separately from physical RAM.
- Pagefile allocation and usage must remain diagnostic metrics only.
- Dedicated VRAM and Shared GPU Memory must remain strictly separate.
- **No aggregated RAM number** (e.g., physical RAM + pagefile, or dedicated VRAM + shared GPU memory) may be used for admission decisions.

### 3.2 Fail-Closed Rules for `UNKNOWN` Metrics
- If `physicalAvailRamMiB` or `commitHeadroomMiB` is `UNKNOWN`/`ERROR` → fail closed (`RESOURCE_BLOCKED`, `METRIC_UNAVAILABLE`).
- If `dedicatedVramFreeMiB` is `UNKNOWN`/`ERROR` → block GPU offload (`GPU_VRAM_UNAVAILABLE`); permit CPU fallback only if CPU RAM + commit headroom gates are `OBSERVED` and pass.

### 3.3 Provisional `[ESTIMATE]` Thresholds & Hysteresis Policy
All numeric thresholds below are **`[ESTIMATE]` initial engineering thresholds (NOT measured guarantees)** pending empirical calibration in Step P4:

| Mode / Quant | Hard Minimum (Below = `RESOURCE_BLOCKED`) | Warning Range | Healthy Range |
| :--- | :--- | :--- | :--- |
| **GPU Q4 (`1.7B Q4_K_M`, 4K Q8 KV)** | `< 2,000 MiB` free VRAM OR `< 1,800 MiB` phys RAM OR `< 2,000 MiB` commit headroom | `2,000–2,399 MiB` VRAM or `1,800–2,399 MiB` phys RAM or `2,000–2,499 MiB` commit headroom | `>= 2,400 MiB` VRAM, `>= 2,400 MiB` phys RAM, `>= 2,500 MiB` commit |
| **GPU Q8 (`1.7B Q8_0`, 4K Q8 KV)** | `< 2,600 MiB` free VRAM OR `< 1,800 MiB` phys RAM OR `< 2,000 MiB` commit headroom | `2,600–2,899 MiB` VRAM or `1,800–2,399 MiB` phys RAM or `2,000–2,499 MiB` commit headroom | `>= 2,900 MiB` VRAM, `>= 2,400 MiB` phys RAM, `>= 2,500 MiB` commit |
| **CPU Q4 (`-ngl 0`, `1.7B Q4_K_M`)** | `< 3,200 MiB` phys RAM OR `< 3,200 MiB` commit headroom | `3,200–3,599 MiB` phys RAM or commit | `>= 3,600 MiB` phys RAM AND `>= 3,600 MiB` commit |
| **CPU Q8 (`-ngl 0`, `1.7B Q8_0`)** | `< 4,000 MiB` phys RAM OR `< 4,000 MiB` commit headroom | `4,000–4,399 MiB` phys RAM or commit | `>= 4,400 MiB` phys RAM AND `>= 4,400 MiB` commit |

- **Anti-Oscillation Hysteresis:** Once `RESOURCE_BLOCKED`, recovery to `ADMITTED` requires meeting `Hard Minimum + recovery buffer (+300 MiB phys RAM, +300 MiB commit headroom, +250 MiB VRAM)` across **2 consecutive polls (`5s` apart)** after a **`15s` minimum cooldown**.

### 3.4 Runtime Enforcement Lifecycle
1. **Pre-Launch Check:** Run before spawning `llama-server.exe` or `governance_hermes_sidecar.py`; return `RESOURCE_BLOCKED` with measured snapshot and exact failed conditions.
2. **Mid-Startup Recheck:** Run after model weights + KV cache load and before declaring `READY`; if breached, abort cleanly and terminate **only** Governance-owned Job Object children (verified by PID + start time + executable path). **Never terminate or suspend Owner applications.**
3. **Active Operation Guard:** Recheck before each inference turn; reject new work (`RESOURCE_BLOCKED_ACTIVE`) and cleanly unload Governance-owned children if safety floors breach.
4. **Reclamation Honesty:** Stopping processes frees active private working sets and CUDA allocations, without claiming immediate reclamation of Windows Standby List / file-system cache.

### 3.5 UI & Reporting Contract
Every Resource Admission Controller evaluation and UI/diagnostic payload MUST emit structured, non-aggregated telemetry using the contract below:

- **Per-Metric Envelope:** `{ value: number | null, unit: "MiB" | "pct" | "bool", source: string, timestampUtc: string, status: "OBSERVED" | "UNKNOWN" | "ERROR", errorCode: string | null, diagnosticOnly: boolean }`
  - `value` MUST be `null` whenever `status` is `UNKNOWN` or `ERROR` (never fabricated or coerced to `0`).
- **Admission Report Envelope:** `{ decision: "HEALTHY" | "WARNING" | "RESOURCE_BLOCKED", profile: string, evaluatedAtUtc: string, metrics: { physicalAvailRam, commitLimit, commitTotal, commitHeadroom, pagefileStatus, dedicatedVramFree, sharedGpuMemory, processMemory }, failedConditions: string[], warningConditions: string[] }`
  - `pagefileStatus` and `sharedGpuMemory` MUST carry `diagnosticOnly: true`.
  - UI views and JSON reports MUST render physical RAM, commit limit/charge/headroom, pagefile, dedicated VRAM, and shared GPU memory as distinct labeled fields and MUST NOT combine them into an aggregated RAM or VRAM total.

---

## 4. Prototype Folder Layout, Material Download Gate & Time-Boxed Steps

### 4.1 Isolated GOV-Specific Folders
- **Repository Prototype Folder:** `C:\PROJECT\Governance\implementation\v2\assistant-prototype\`
  - `src/resource-admission.js`, `src/job-object-supervisor.js`, `src/mock-core-bridge.js`, `src/governance_hermes_sidecar.py`
  - `test/resource-admission.test.js`, `test/sidecar-security.test.js`, `test/prototype-lifecycle.test.js`, `README.md`
- **Isolated Local Runtime Folder:** `%LOCALAPPDATA%\Governance\v2\assistant-prototype\` (`venv\`, `hermes-home\`, `llama-cpp\`, `models\`).

### 4.2 Two-Stage Material Download / Installation Gate
- **Phase A (Zero Downloads, Zero Installs):** Implement and unit-test `resource-admission.js`, `job-object-supervisor.js`, and `mock-core-bridge.js` using existing Node.js + live Windows telemetry (`0 MiB` disk).
- **Phase B (Requires Separate Explicit Owner Go-Ahead Before Any Download/Install):**
  - Isolated Python `3.14` `uv` venv + pinned `hermes-agent@bdec71028897427c0ac284bfadabf0449737725c`: `[ESTIMATE] ~250–450 MiB` disk.
  - Prebuilt `llama.cpp` `b13435` `win-cuda-12.4-x64` (`372.4 MiB` zip) + `cudart-llama-bin-win-cuda-12.4-x64` (`373.3 MiB` zip): `~1.1–1.4 GiB` extracted.
  - Test GGUF: `unsloth/Qwen3-1.7B-GGUF` (`Q4_K_M`, `1,056.1 MiB`) and/or `Qwen/Qwen3-1.7B-GGUF` (`Q8_0`, `1,749.4 MiB`).
  - Total Phase B disk: `~2.5–3.6 GiB` (out of `148.14 GiB` free on `C:`).

### 4.3 Time-Boxed Prototype Steps (`<= 2 Engineering Days`) & Acceptance Criteria

| Step | Scope | Exact Acceptance Criteria |
| :--- | :--- | :--- |
| **P1: Resource Admission Controller** | Telemetry collector (`GlobalMemoryStatusEx`, `GetPerformanceInfo`, `Win32_PageFileUsage`, `nvidia-smi`/DXGI, per-PID memory), `UNKNOWN` fail-closed logic, hysteresis state machine. | All 7 categories emit `{value, unit, source, timestampUtc, status}`; shared GPU memory never added to dedicated VRAM; `UNKNOWN` fails closed; hysteresis prevents oscillation in unit tests. |
| **P2: Hermes Import Containment & 9-Tool Bridge** | Pre-import autodiscovery stub (`discover_builtin_tools`, `discover_plugins`), sealed `ToolRegistry`, `governance_hermes_sidecar.py` + `mock-core-bridge.js`. | Zero builtin/plugin tools registered; post-seal `register()` raises `PermissionError`; `AIAgent` + `run_conversation` complete 9-tool mock turns over loopback HTTP + stdio JSON-RPC. |
| **P3: Job Object Lifecycle, Loopback Guard & OS Isolation Spike** | Windows Job Object (`KILL_ON_JOB_CLOSE`), `sys.addaudithook` loopback guard, separate evaluation of Low-Integrity Restricted Token / AppContainer. | Normal shutdown and forced parent crash leave zero orphan `llama-server`/`python` PIDs; `sys.addaudithook` blocks external sockets in tests; OS isolation result documented honestly (`PASS`/`FAIL`/`INCOMPATIBLE`). |
| **P4: Live `llama-server` Inference & Empirical Telemetry** | Live `Qwen3-1.7B` (`Q4_K_M`/`Q8_0`) inference via `llama-server.exe` CUDA 12.4 + Hermes sidecar; record real RAM, commit headroom, VRAM, shared GPU memory, and unload delta. | Empirical measurements recorded across idle, startup, active turn, and post-unload; final calibrated thresholds proposed (never claiming immediate standby-cache reclamation). |

---

## 5. Test Matrix, Rollback Plan & Explicit Pivot Criteria

### 5.1 Prototype Test Matrix
*(All test results will be reported strictly as tested cases, pass/fail, coverage, and known limitations; finite tests never prove zero possible bypasses.)*

| Suite | Tested Cases | Known Limitations |
| :--- | :--- | :--- |
| **Resource Admission** | `UNKNOWN` RAM/commit/VRAM fail-closed; shared vs dedicated VRAM separation; Q4/Q8 GPU & CPU thresholds; hysteresis cooldown & consecutive-poll recovery; mid-startup abort killing Governance PIDs only. | Simulated pressure tests cannot replicate all Windows page-compression dynamics. |
| **Sidecar Security** | Post-seal `ToolRegistry.register()` rejection; forbidden tool dispatch (`terminal`, `execute_code`, `delegate_task`, `task.approve`); path escape via `gov_doc_read`; non-loopback `socket.connect`; prompt injection in mocked doc/tool output; malformed JSON-RPC IPC. | Python-level `sys.addaudithook` is defense-in-depth only and does not defend against same-SID native code compromise. |
| **Lifecycle & Cleanup** | Normal idle unload (`<= 5s`); disable-toggle abort; forced parent `SIGKILL` Job Object cleanup; duplicate-load prevention. | OS Standby List / file-cache pages remain managed by Windows after process exit. |
| **Live Telemetry (Phase B)** | Real `llama-server` + Hermes sidecar RSS, commit charge delta, VRAM, shared GPU memory, and post-unload memory delta on RTX 3050 Ti. | Single-machine measurements (`i5-12500H`, `16 GB RAM`, `4 GB VRAM`). |

### 5.2 Rollback Plan
- Delete `implementation/v2/assistant-prototype/` and `%LOCALAPPDATA%\Governance\v2\assistant-prototype\`. Zero changes to `GOV-P1-1..5`, CUA, credentials, or production data.

### 5.3 Explicit Pivot Criteria (Stop Time-Box & Switch to Governance-Native Tool Loop)
Recommend pivoting away from Hermes to a minimal Governance-native OpenAI-compatible tool loop against `llama-server.exe` if **any** of the following holds:
1. Import-time coupling in `run_agent.py` cannot be reliably contained without brittle/invasive patches.
2. Sealed 9-tool registration/dispatch cannot be demonstrated cleanly.
3. Core approval or audit boundaries cannot be maintained.
4. Combined sidecar + runtime resource use exceeds budget (`sidecar RSS > 200 MiB` or causes unacceptable contention on the Owner's `16 GB RAM / 4 GB VRAM` laptop).
5. Maintenance/monkeypatch complexity is disproportionate to the value Hermes provides.
