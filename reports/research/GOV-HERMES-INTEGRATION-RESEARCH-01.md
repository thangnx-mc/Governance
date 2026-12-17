# GOV-HERMES-INTEGRATION-RESEARCH-01 — Hermes Agent Reuse & Governance Core Integration Feasibility

**Task ID:** `GOV-HERMES-INTEGRATION-RESEARCH-01`  
**Role:** Antigravity Desktop Agent — Researcher / Architect  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Governance Baseline Commit:** `0ce28dea6d64f1d99634c84ec312b149dd0ab829`  
**Upstream Audited Repository:** `https://github.com/NousResearch/hermes-agent` (`main`, commit `bdec71028897427c0ac284bfadabf0449737725c`, `2026-12-17T18:31:41Z`; latest release `v1.0.6`, `2026-12-16T23:03:13Z`)  
**Audit Date:** `2026-12-18`  
**Remediation Pass:** `GOV-HERMES-INTEGRATION-RESEARCH-01-R3` (Baseline: `d592ce7a90f02a7a7a4f68830cc848af77610c4b`; incorporates R1/R2)  
**Status:** `FINAL RESEARCH REPORT COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`

> [!IMPORTANT]
> **Evidence & Claim Discipline:** Throughout this report:
> - **`[FACT]`** denotes directly verified hardware/OS observations (`GOV-ENV-01`), `GOV-PA-RESEARCH-01` verified data, or upstream `NousResearch/hermes-agent` source/metadata inspected on `2026-12-18`.
> - **`[INFERENCE]`** denotes conclusions derived from verified source/observations, not yet executed at runtime.
> - **`[ESTIMATE]`** denotes engineering estimates (process RAM, token budgets, cold-start behavior, LOC).
> - **`[RECOMMENDATION]`** denotes proposed architectural, trust-boundary, lifecycle, or P2 roadmap decisions.
> - **`[UNKNOWN]`** / **`[REQUIRES PROTOTYPE]`** denotes unmeasured runtime behavior (no Hermes code was installed, cloned, or executed).

> [!NOTE]
> **Supersession Note (R1/R2):** **Section 11 (R1)** is authoritative for all corrected security-boundary, network-egress, Hermes import-feasibility, resource-admission, and maintenance-cost conclusions. Sections 2–10 preserve the original R0 research record for decision history; any superseded R0 estimate or claim is explicitly annotated as historical.

---

## 1. Executive Recommendation *(Updated in R1/R2)*

1. **`[RECOMMENDATION]` Conditional Reuse via Strategy B — Locked-Down Local Sidecar (Subject to `GOV-P2-3` Prototype Gate):** Reuse `NousResearch/hermes-agent` (`v1.0.6`, `MIT` License) **only** as a **separately managed, locked-down Python 3.14 local sidecar process** controlled by Governance Core over private stdio JSON-RPC (`governance_hermes_sidecar.py` wrapper importing pinned `AIAgent`, `run_conversation`, `context_compressor`, and a sealed `ToolRegistry`).
2. **Why NOT Full Platform Reuse:** `[FACT]` Hermes (`33,383` tree entries) ships its own terminal backends (`terminal_backends/local.py`), persistent Python code-execution kernel (`tools/code_execution_tool.py`), browser CDP harness (`browser-harness`), subagent spawning (`tools/delegate_task_tool.py`), cron scheduler (`cron/scheduler.py`), messaging gateway (`gateway/run.py`), `/yolo` approval bypass (`approval/yolo.py`), plugin loader (`plugins/plugin_loader.py`), and MCP server manager (`tools/mcp/manager.py`). Running Hermes unmodified would violate Governance's trust boundary and duplicate Governance Core.
3. **R1 Security Boundary & Import Side-Effect Correction:**
   - **Job Object is NOT a Sandbox:** `[FACT]` Windows Job Objects provide process lifecycle, child-tree cleanup, and resource caps only — **not** OS security isolation. A normal child process under the Owner's Windows SID shares same-user filesystem, network, and `CurrentUser` DPAPI authority (see Section 11.1–11.2).
   - **Import-Time Autodiscovery (`[FACT]`):** Source inspection of `run_agent.py` and `tools/schemas.py` at `bdec71028897427c0ac284bfadabf0449737725c` proves `import run_agent` unconditionally triggers `discover_builtin_tools()`, `discover_plugins()`, `load_hermes_dotenv()`, and `terminal_backends.lifecycle` at import time. Strategy B therefore requires pre-import interception (or a minimal upstream patch) + `ToolRegistry` sealing, raising the realistic wrapper/test effort from the historical R0 estimate to **`600–1,000+ LOC`** `[ESTIMATE]` (Section 11.3, 11.5).
4. **R1 Reassessed Resource Admission & Fallback Gate:** `[RECOMMENDATION]` All admission thresholds below are **`[ESTIMATE]` initial engineering thresholds** (not measured guarantees), pending empirical calibration in `GOV-P2-7`. Raise the fail-closed gates to:
   - **Full GPU Offload:** `>= 1,800 MiB` free physical RAM (`>= 2,400 MiB` healthy) and `>= 2,000 MiB` available commit headroom (`>= 2,500 MiB` healthy), plus `>= 2,000 MiB` free VRAM (`1.7B Q4_K_M`) or `>= 2,600 MiB` free VRAM (`1.7B Q8_0`).
   - **CPU Fallback (`-ngl 0`):** Requires **both** free physical RAM and commit headroom — **`>= 3,200 MiB`** free physical RAM and **`>= 3,200 MiB`** commit headroom (`>= 3,600 MiB` healthy) for `1.7B Q4_K_M`, or **`>= 4,000 MiB`** free physical RAM and **`>= 4,000 MiB`** commit headroom (`>= 4,400 MiB` healthy) for `1.7B Q8_0`.
   - Stopping the sidecar and `llama-server.exe` yields **`0 MB` active process private working set / CUDA VRAM allocation**, which does **not** imply zero Windows standby/file-cache retention or instantaneous OS page reclamation (Section 11.4).
5. **Fallback Decision Gate:** `[RECOMMENDATION]` If the bounded `GOV-P2-3` prototype reveals brittle monkeypatching, unhandled coupling when builtin tools are stubbed, or excessive Python sidecar RAM (`> 200 MiB`), pivot to a **minimal Governance-native OpenAI-compatible tool loop** against `llama-server.exe` (reusing Hermes prompt/`SKILL.md` patterns without importing `run_agent.py`).

---

## 2. Upstream Source Audit & Source Map (Research A)

### 2.1 Version, License & Redistribution Obligations (`[FACT]`)
- **Repository:** `https://github.com/NousResearch/hermes-agent` (default branch `main`).
- **Audited Commit SHA:** `bdec71028897427c0ac284bfadabf0449737725c` (`2026-12-17T18:31:41Z`).
- **Latest Release:** `v1.0.6` (`Hermes Agent v1.0.6`, published `2026-12-16T23:03:13Z`), `33,383` total tree entries.
- **License & Notice (`LICENSE`):** **MIT License** (`Copyright (c) 2025 Nous Research`), permitting commercial/private reuse, modification, and redistribution with copyright/permission notice retention, **plus** a **`Third-Party Credentials and Fork Notice`** prohibiting forks/redistributions from reusing Nous Research's Google Cloud OAuth Client ID. (Governance uses local-only inference and must never include Nous Research OAuth credentials.)

### 2.2 Language, Frameworks, Dependencies & Runtime Requirements (`[FACT]`)
- **Python Requirement (`pyproject.toml`):** `requires-python = ">=3.11,<3.15"` with explicit comment that Hermes primarily targets **Python 3.14** (`3.11`–`3.13` kept only for updater compatibility). Host check verified **`Python 3.14.6`** and **`uv 0.11.16`** are already present on this Windows machine `[FACT]`.
- **Supply-Chain Pinning:** Every core dependency in `pyproject.toml` is exact-pinned (`==X.Y.Z`) to prevent unreviewed transitive/PyPI supply-chain pulls (`openai==2.54.0`, `httpx[socks]==0.28.1`, `truststore==0.10.5`, `ruamel.yaml==0.18.16`, `cryptography==50.0.2`, `aiohttp==3.14.5`, `psutil==7.2.2`, `websockets==15.0.1`, `browser-harness==0.1.13`, `fastapi>=0.104.0,<1`, `uvicorn>=0.31.0,<1`, etc.).
- **Windows Support:** Explicit Windows handling exists (`tzdata==2025.3; sys_platform == 'win32'`, `psutil==7.2.2`, `msvcrt` fallback in `cron/scheduler.py`, `windows_hide_flags` in `terminal_backends/local.py`, `setup-hermes.ps1`).
- **Node/TypeScript Workspace:** Also includes `package.json`, `pnpm-lock.yaml`, `ui-tui/`, `web/` — **not required** for Governance's Python sidecar.

### 2.3 Upstream Source Map (`[FACT]`)

| Subsystem | Exact Source Path(s) | Key Classes / Functions | Governance Relevance |
| :--- | :--- | :--- | :--- |
| **Agent Loop & Conversation** | `run_agent.py` (1,634 L)<br>`agent/conversation_loop.py` (1,982 L)<br>`agent/context_compressor.py`<br>`agent/message_sanitization.py` | `AIAgent`, `run_conversation()`, `_repair_tool_call_arguments()` | **Reuse core loop** for multi-turn tool calls, retries, and context compression inside bounded context. |
| **Tool Registry & Dispatch** | `tools/registry.py` (1,187 L)<br>`tools/schemas.py` (406 L)<br>`tools/calls.py` (508 L)<br>`model_tools.py` (21 L shim) | `ToolRegistry`, `ToolEntry`, `discover_builtin_tools()`, `get_tool_definitions()`, `handle_function_call()` | **Critical chokepoint:** Must bypass `discover_builtin_tools()` and seal `ToolRegistry` after registering only Governance tools. |
| **Skills** | `tools/skill_manager_tool.py` (990 L)<br>`tools/skills_ast_audit.py`<br>`tools/skill_linter.py` | `_create_skill()`, `_edit_skill()`, `_security_scan_skill()` | **Disable mutation in MVP:** Skills live in `~/.hermes/skills/` with optional `scripts/`; treat all skill content as untrusted prompt data. |
| **Memory & Persistence** | `persistence/`, `persistence_assembly.py`<br>`hermes_state.py` (655 L compat)<br>`agent/memory_manager.py` (995 L) | `_SessionDB`, `MemoryManager`, `redact_for_egress()` | **Do not duplicate:** Governance Core owns canonical Conversation Store & audit; run sidecar statelessly or Core-fed. |
| **Subagent Orchestration** | `tools/delegate_task_tool.py` (288 L)<br>`agent/subagents/spawn.py`<br>`agent/subagents/config.py` | `delegate_task()`, `_get_max_spawn_depth()`, `_get_orchestrator_enabled()` | **Disable:** Governance Core + Antigravity Desktop Agent own orchestration; Hermes must not spawn child agents. |
| **Messaging Gateway & Cron** | `gateway/run.py`, `gateway/run_inbound.py`<br>`cron/scheduler.py` (4,270 L)<br>`tools/cronjob_tools.py` | `tick()`, `CronPromptInjectionBlocked` | **Do not run:** Governance Core owns Telegram long polling; Governance forbids competing background schedulers. |
| **Model Provider & Local Inference** | `providers/base.py`<br>`agent/auxiliary_local_runtime.py`<br>`hermes_cli/local_runtime/endpoint.py` | `bare_llamacpp_endpoint()`, `LLAMACPP_ALIASES`, `resolve_llamacpp_endpoint()`, `_kick_managed_boot()` | **Reuse OpenAI client path:** Pass explicit loopback `base_url` to `AIAgent`; forbid Hermes from spawning `llama-server`. |
| **Security, Approval & Execution** | `approval/gate.py` (1,658 L)<br>`approval/yolo.py` (112 L)<br>`plugins/plugin_loader.py` (424 L)<br>`tools/mcp/manager.py` (1,143 L)<br>`terminal_backends/local.py` (1,831 L)<br>`tools/code_execution_tool.py` (958 L) | `check_all_command_guards()`, `enable_session_yolo()`, `load_plugin_module()`, `register_mcp_servers()` | **Disable / Exclude all:** `/yolo` can bypass Hermes's own approval gate; terminal, code kernel, plugins, and external MCP must be completely absent. |

---

## 3. Integration Strategy Comparison (Research B)

*(Historical R0 assessment preserved; superseded cells are annotated with authoritative R1 corrections from Section 11.)*

| Criterion | A. Full Fork + Selective Reuse | B. Locked-Down Local Sidecar (`[CANDIDATE — CONDITIONAL ON GOV-P2-3 PROTOTYPE]`) | C. Direct In-Process Embedding | D. Selective Module Extraction |
| :--- | :--- | :--- | :--- | :--- |
| **Implementation Effort** | High — must strip/audit 33K-entry repo & maintain fork | **Medium (R1 Revised): `600–1,000+ LOC` `[ESTIMATE]`** *(supersedes historical R0 `Low–Medium` estimate)* — pre-import autodiscovery guards, stdio JSON-RPC bridge, loopback audit hook, Job Object supervisor, upgrade regression tests (§11.5) | Very High — `.NET 10 WPF` / `Node.js` cannot natively host Python 3.14 without fragile C-API/pythonnet | High — `run_agent.py` + `conversation_loop.py` + `tools/*` + `agent/*` are deeply coupled |
| **Long-Term Maintenance** | Poor — high merge conflict burden | **Conditional Good** — Governance owns thin sidecar wrapper & Core bridge, but must maintain pre-import/monkeypatch regression suite (§11.5) | Poor — cross-runtime FFI/GC/GIL debugging | Poor — becomes an unmaintainable shadow fork |
| **Upstream Update Compatibility** | Low — fork diverges rapidly | **Moderate–High** — pin upstream release/SHA in isolated `uv` venv; run Upgrade Regression Suite on every bump | Low | Very Low — upstream moves modules frequently (e.g., `model_tools.py`, `hermes_state.py` shims) |
| **Dependency & Runtime Overhead** | High (full repo + TUI/web/Node if unstripped) | **Bounded** — Python 3.14 `uv` venv (`~90–160 MiB` RAM `[ESTIMATE]` when active; **`0 MB` active process RAM/VRAM when off**, OS standby/file cache excluded; §11.4) | Moderate–High (permanent Python runtime in Desktop/Core memory even when disabled!) | Moderate — still needs `openai`, `httpx`, `ruamel.yaml`, etc. |
| **Windows Native Compatibility** | Good (Python 3.14 + `psutil`), but gateway/cron Unix assumptions surface if enabled | **Lifecycle Good / OS Isolation Unverified** — Windows Job Object (`KILL_ON_JOB_CLOSE`) manages process lifecycle and child-tree cleanup only — **NOT** an OS security sandbox (§11.1) | Fragile — WPF UI thread + Python GIL/async loop conflicts | Good, once decoupled |
| **Security Boundary** | Weak unless heavily stripped; large attack surface | **Application-Level Containment (R1 Revised)** *(supersedes historical R0 claim)* — separate child process with scrubbed env, pre-import autodiscovery block, sealed 9-tool registry, and Python loopback audit hook (defense-in-depth only); shares Owner Windows SID and has **no verified OS sandbox or OS-enforced network isolation** until `GOV-P2-3` verifies AppContainer/Restricted Token (§11.1–11.2) | Weakest — shared process address space with Desktop/Core | Moderate — still Python code inside Governance |
| **Testing & Debugging** | Complex | **Clean** — sidecar testable standalone over stdio JSON-RPC with mock LLM + mock Core | Very Hard | Hard |

**`[RECOMMENDATION]` Verdict:** **Strategy B (Locked-Down Local Sidecar)** is the leading candidate **conditional on passing the `GOV-P2-3` prototype gate**, not an approved implementation decision. If the spike exposes brittle coupling or excessive sidecar RAM, pivot to a Governance-native OpenAI-compatible tool loop (§1, §11.5).

---

## 4. Governance Trust-Boundary Analysis (Research C)

> [!CAUTION]
> **Hard Security Rule:** Prompt instructions and hiding tool schemas from the LLM are **NOT** security enforcement. Every model output, skill text, and external tool result is **untrusted input**. Application-level code containment is a **proposed mandatory implementation baseline** (not yet implemented or runtime-verified), while OS-level sandboxing remains `[REQUIRES PROTOTYPE]` (see §11.1).

### 4.1 Exhaustive Execution-Path Enforcement Table

| Hermes Execution Path | Upstream Location | Risk if Left Active | Proposed Code-Level Enforcement in Sidecar (Not Yet Implemented) |
| :--- | :--- | :--- | :--- |
| **1. Built-in Tools** | `tools/registry.py`, `tools/schemas.py` | Arbitrary `terminal`, `write_file`, `patch`, `browser_*`, `execute_code` | `[R1 Correction — §11.3]` `import run_agent` unconditionally invokes `tools/schemas.py::discover_builtin_tools()` and `discover_plugins()`. Sidecar must intercept/stub discovery **before** importing `run_agent` (or apply a minimal env guard) and register **only** Governance's 9 stdio-bridge tools. |
| **2. Dynamically Registered Tools** | `ToolRegistry.register()` | Runtime/imported module injects new tool handler | Seal `ToolRegistry` immediately after registering the 9 Governance tools (`_sealed = True`; any later `register()` raises `PermissionError`). |
| **3. Plugins** | `plugins/plugin_loader.py` | Arbitrary Python code execution via `load_plugin_module()` | Point `HERMES_HOME` to an empty, read-only/isolated temp dir AND monkeypatch/disable `load_plugin_module()` + `discover_plugins()` to fail closed. |
| **4. MCP Tools** | `tools/mcp/manager.py` | Spawning arbitrary external MCP servers or reading user `.mcp` configs | Do not call `register_mcp_servers()`; disable MCP discovery completely inside Hermes. Governance Core owns MCP. |
| **5. Skills** | `tools/skill_manager_tool.py` | Creating/editing `SKILL.md` + executing `scripts/` | `skill_manager` is unregistered in MVP. Even if read-only prompt skills are added later, no shell/code tool exists to execute `scripts/`, and skill text is treated as untrusted data. |
| **6. Subagents** | `tools/delegate_task_tool.py`, `agent/subagents/spawn.py` | Recursive autonomous agent spawning bypassing Core | Unregistered + force `max_spawn_depth = 0`, `orchestrator_enabled = False`. |
| **7. Terminal Backends & Code Kernel** | `terminal_backends/local.py`, `tools/code_execution_tool.py`, `approval/yolo.py` | Arbitrary shell/Python execution; `/yolo` bypasses Hermes approval gate | `[R1 Correction — §11.3]` `run_agent.py` imports `terminal_backends.lifecycle` at module load; neither terminal nor code-kernel tools are registered in `ToolRegistry`, and `approval/yolo.py` has zero execution tools to unlock. |
| **8. Scheduled Jobs & Gateway** | `cron/scheduler.py`, `tools/cronjob_tools.py`, `gateway/run.py` | Unsupervised background cron loops & competing messaging bots | Never started; `cronjob_tools` unregistered. |

### 4.2 Minimal Governance Tool Interface for Hermes (`Command Contract v1`)
Every tool registered in Hermes's sealed `ToolRegistry` is a thin proxy that emits a synchronous stdio JSON-RPC request to **Governance Core** and returns the Core-sanitized result:

| Bridge Tool Name | Core Action (`Command Contract v1`) | Access Mode | Core Enforcement & Audit |
| :--- | :--- | :--- | :--- |
| `gov_project_list` | `project.list` | Read-only | Returns registered projects from Core Project Registry. |
| `gov_project_summary` | `project.summary` | Read-only | Validated `projectId`; bounded metadata only. |
| `gov_doc_list` | `doc.list` | Read-only | Bounded traversal (`allowedReadRoots`); denies `.git/`, `.env*`, `*.dpapi.json`, `credentials/`, `state/`. |
| `gov_doc_read` | `doc.read` | Read-only | Canonical path-jail check + bounded excerpt (`25s` timeout). |
| `gov_task_list` | `task.list` | Read-only | Returns tasks/status from Core Task Inbox. |
| `gov_task_status` | `task.status` | Read-only | Returns single task status + audit ref. |
| `gov_evidence_status` | `evidence.status` | Read-only | Returns `PRESENT/ABSENT/UNKNOWN/STALE/ERROR` from Local Evidence Collector. |
| `gov_system_health` | `system.health` | Read-only | Returns Core/Desktop/runtime health (never raw secrets). |
| `gov_task_submit_inbox` | `task.submit_inbox` | Controlled Write | Strict schema + `idempotencyKey` dedup; creates `PENDING_APPROVAL` item **only** (never auto-approved or executed). |

- **`task.approve` / `task.reject` are NEVER exposed to Hermes.** Owner approval remains exclusively inside Governance Desktop (`owner-desktop` + explicit Owner confirmation).
- Every Core call is durably logged with `requestId`, `conversationId`, `channel`, `action`, `outcome`, and `auditEventId`.

---

## 5. Local-Only Model & Runtime Compatibility (Research D)

Using `GOV-PA-RESEARCH-01` as baseline (`llama.cpp` `llama-server.exe` `win-cuda-12.4-x64` + `cudart`, host `CUDA UMD 13.3`):

1. **Hermes + Local OpenAI-Compatible Inference (`[FACT]`):** `AIAgent(base_url="http://127.0.0.1:<port>/v1", api_key="no-key-required")` natively targets local OpenAI-compatible servers. `hermes_cli/local_runtime/endpoint.py` (`LLAMACPP_ALIASES`) also recognizes `llamacpp`, but Governance **must** pass an explicit `127.0.0.1` `base_url` and forbid `_kick_managed_boot()` so **only Governance Core** spawns and owns `llama-server.exe` (preventing duplicate model loading).
2. **Loopback Inference Validation vs. Network Egress Enforcement (R1 Clarified):** Sidecar validates that `base_url` is strictly loopback (`127.0.0.1` / `localhost`) and strips all cloud API keys from child environment variables. Python `sys.addaudithook` (`socket.connect` / `socket.getaddrinfo`) and custom `httpx` loopback-only transport provide **application-level defense-in-depth only**; Governance **must not claim full offline or OS-enforced network isolation** without a verified OS control (such as AppContainer or Windows Firewall enforcement; see §11.2).
3. **Model Fit (`4K` Context, `--parallel 1`, `Q8_0` KV Cache, `/no_think` Default):**
   - **`Qwen/Qwen3-1.7B-GGUF` (`Q8_0`, `1,749.4 MiB` disk, `Apache-2.0`) [Primary]:** `~2,223–2,323 MiB` total VRAM `[ESTIMATE]` (`~680–780 MiB` headroom in `3,005 MiB` free VRAM). Registering only 9 Governance tools keeps tool schema prompt overhead to `~600–900` tokens `[ESTIMATE]` (instead of Hermes's full default multi-thousand-token toolset), leaving `~3,100–3,400` tokens for Vietnamese conversation + tool results.
   - **`unsloth/Qwen3-1.7B-GGUF` (`Q4_K_M`, `1,056.1 MiB` disk, `Apache-2.0`) [Low-VRAM Alt]:** `~1,530–1,630 MiB` total VRAM `[ESTIMATE]` (`> 1,375 MiB` headroom).
   - **`Qwen/Qwen3-4B-GGUF` (`Q4_K_M`, `2,381.6 MiB` disk, `Apache-2.0`) [Conditional]:** `~2,920–3,020 MiB` VRAM with `Q8_0` KV (`288 MiB`); overflows `3,005 MiB` free VRAM if `FP16` KV (`576 MiB`) is used or other GPU apps contend.
   - **Vietnamese & Tool-Calling Accuracy:** `[UNKNOWN]` — must be empirically measured through the locked-down Hermes sidecar in `GOV-P2-7`.
4. **Additional Services:** None required. No Docker, Redis, Postgres, Node/pnpm, or cloud APIs are needed.

---

## 6. Resource Lifecycle & Reassessed Admission Thresholds (Research E)

### 6.1 Component Lifecycle & Memory Separation

| Component | Lifecycle Owner | When Started | Shutdown / Unload | Active Footprint `[ESTIMATE]` | Disabled Footprint |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Governance Desktop (WPF)** | Owner | Desktop launch | Owner closes app | `~70–130 MiB` RAM (incl. `~10–35 MiB` Assistant UI/store baseline) | `0 MB` when closed |
| **Governance Core (Node.js)** | Desktop Host | Desktop launch | Desktop exit | `~50–90 MiB` RAM | `0 MB` when closed |
| **Telegram Long Polling** | Governance Core | Assistant + TG enabled | Disable / Desktop exit | `~5–15 MiB` RAM (inside Core) | `0 MB` |
| **Conversation Store** | Governance Core | On-demand file I/O | N/A (disk JSON) | Negligible RAM; `< 50 MiB` disk | Disk only |
| **Hermes Sidecar (Python 3.14)** | Core (Job Object) | Lazy on 1st message / Warmup | `5 min` idle / Disable / Close (`3s` graceful → Job kill) | `~90–160 MiB` RAM, `0 MiB` VRAM | **`0 MB` active process RAM / VRAM** *(OS standby/file cache excluded; §11.4)* |
| **`llama-server.exe` (CUDA 12.4)** | Core (Job Object) | Lazy on 1st message / Warmup | `5 min` idle / Disable / Close (Job kill) | `~180–300 MiB` host RAM + `~1,530–2,323 MiB` VRAM (`1.7B`) | **`0 MB` active process RAM / VRAM** *(OS standby/file cache excluded; §11.4)* |

*Duplicate-loading & orphan prevention:* Single-instance lock in Core + Windows **Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)** binding both `llama-server.exe` and `governance_hermes_sidecar.py` to Core's lifetime. **Job Objects manage process lifecycle, child-tree cleanup, and optional resource caps only — they do NOT restrict filesystem or network access (§11.1).**

### 6.2 Reassessment of `1.0 GB` Free-RAM Admission Threshold (`[RECOMMENDATION]` — Aligned with §11.4)
- `GOV-ENV-01` observed only **`1.05 GB` free physical RAM** (with `1,405.6 MiB` `Memory Compression` active) when Roblox + Opera + Antigravity were open.
- With Hermes Sidecar (`~90–160 MiB`) + `llama-server.exe` host RAM (`~180–300 MiB`) + transient JSON/HTTP buffers (`~100–150 MiB`), total host RAM demand is **`~370–610 MiB`** `[ESTIMATE]`. A `1,000 MiB` gate would leave `< 400–630 MiB` free physical RAM, risking severe paging/stutter.
- **Revised Fail-Closed Admission Gates (`[ESTIMATE]` initial engineering thresholds, NOT measured guarantees — see §11.4 for full Healthy/Warning/Blocked table):**
  1. **Full GPU Offload (`Qwen3-1.7B Q4_K_M`, `4K` Q8_0 KV):** Hard minimum **`>= 2,000 MiB` free VRAM**, **`>= 1,800 MiB` free physical RAM** (`>= 2,400 MiB` healthy; warn `1,800–2,399 MiB`), and **`>= 2,000 MiB` commit headroom** (`>= 2,500 MiB` healthy).
  2. **Full GPU Offload (`Qwen3-1.7B Q8_0`, `4K` Q8_0 KV):** Hard minimum **`>= 2,600 MiB` free VRAM** (`>= 2,900 MiB` healthy), **`>= 1,800 MiB` free physical RAM** (`>= 2,400 MiB` healthy), and **`>= 2,000 MiB` commit headroom** (`>= 2,500 MiB` healthy).
  3. **CPU Fallback (`-ngl 0`):**
     - `1.7B Q4_K_M`: Hard minimum **`>= 3,200 MiB` free physical RAM** and **`>= 3,200 MiB` commit headroom** (Warning `3,200–3,599 MiB`; Healthy `>= 3,600 MiB` RAM & commit headroom).
     - `1.7B Q8_0`: Hard minimum **`>= 4,000 MiB` free physical RAM** and **`>= 4,000 MiB` commit headroom** (Warning `4,000–4,399 MiB`; Healthy `>= 4,400 MiB` RAM & commit headroom).

---

## 7. Governance Capability Preservation Map (Research F)

| Existing Governance Capability | Hermes Counterpart | Decision | Boundary Rule |
| :--- | :--- | :--- | :--- |
| **Project Registry** (`GOV-P1-1`) | None (Hermes uses raw CWD/paths) | **KEEP IN CORE** | Sole source of registered projects & `allowedReadRoots`. |
| **Task Inbox** (`GOV-P1-1`) | `tools/todo_tool.py`, `cron/inbox.py` | **KEEP IN CORE** | Hermes only submits `PENDING_APPROVAL` items via `gov_task_submit_inbox`. |
| **Command Contract** (`GOV-PA-RESEARCH-01`) | `tools/calls.py`, `tools/schemas.py` | **INTEGRATE VIA BRIDGE** | Hermes drafts tool calls; Core validates schema, scope, and policy. |
| **Evidence Collector** (`GOV-P1-2`) | None | **KEEP IN CORE** | Hermes reads `evidence.status` read-only; never fabricates states. |
| **MCP Gateway** (`GOV-P1-3`) | `tools/mcp/manager.py` | **KEEP IN CORE** | Disable Hermes's internal MCP manager; Core owns ChatGPT/external MCP. |
| **Agent Execution Policy** | `approval/gate.py`, `approval/yolo.py` | **KEEP IN CORE** | `/yolo` and Hermes terminal/code execution are completely excluded. |
| **Owner Approval** (`GOV-P1-1` / `ADR-007`) | `approval/prompt.py` | **KEEP IN CORE (Desktop UI)** | Never exposed to Hermes or LLM; Desktop explicit confirmation only. |
| **Audit Log** | `hermes_logging.py`, `hermes_state.py` | **KEEP IN CORE** | Core records authoritative audit events for every Command Contract call. |
| **Antigravity Desktop Agent Executor** | `tools/delegate_task_tool.py` | **KEEP ANTIGRAVITY** | Hermes `delegate_task` disabled; Antigravity remains sole Executor. |
| **CUA Integration** (`GOV-CUA-INTEGRATION-01`) | `tools/browser_*` (`browser-harness`) | **KEEP IN CUA PROXY** | Hermes browser/CUA tools excluded; zero CUA access from Assistant. |
| **Future Agent Adapters** (`P2`–`P4`) | `agent/acp_client.py`, `acp_adapter/` | **PROHIBITED DUPLICATION** | Governance Core remains orchestrator; Hermes is Assistant runtime only. |

---

## 8. Dependency Inventory (`[FACT]` from `pyproject.toml`)

- **Host Prerequisites (Already Installed `[FACT]`):** `Python 3.14.6`, `uv 0.11.16`.
- **Included in Isolated Sidecar `uv` Venv (Pinned to Audited SHA `bdec71028897427c0ac284bfadabf0449737725c`):** Core Python runtime pins from `pyproject.toml` (`openai==2.54.0`, `httpx[socks]==0.28.1`, `certifi==2026.10.19`, `truststore==0.10.5`, `python-dotenv==1.2.4`, `ruamel.yaml==0.18.16`, `psutil==7.2.2`, `tzdata==2025.3`, `cryptography==50.0.2`, `urllib3>=2.8.0,<3`, etc.).
- **Explicitly Excluded / Disabled:** `package.json` / `pnpm` / `ui-tui/` / `web/`, optional cloud provider extras (`anthropic`, `firecrawl-py`, `exa-py`, `fal-client`, `edge-tts`, `parallel-web`), `gateway/`, `cron/`, `terminal_backends/`, `tools/code_execution_tool.py`, `plugins/plugin_loader.py`, `tools/mcp/manager.py`, and `browser-harness` execution.

---

## 9. Migration & Integration Roadmap + Proposed P2 Task Updates (`DRAFT — NOT YET APPLIED`)

> [!WARNING]
> **Authoritative Docs Untouched:** No file under `docs/` or `implementation/` was modified. Below are **draft proposals** for Owner/Architect review.

1. **Stage 1 (`GOV-P2-1`, `GOV-P2-2`):** Build Core Assistant State Machine, canonical Conversation Store, and `Command Contract v1` Gateway (unchanged from `GOV-PA-RESEARCH-01`).
2. **Stage 2 (`GOV-P2-3` — Updated):** Implement `llama-server.exe` (CUDA 12.4) supervisor **plus** a **time-boxed prototype spike** for the locked-down Python 3.14 `governance_hermes_sidecar.py` wrapper (pre-import autodiscovery guard, sealed 9-tool `ToolRegistry`, `sys.addaudithook` loopback guard, Job Object lifecycle, OS isolation check; with explicit pivot criteria to a Governance-native OpenAI-compatible tool loop if brittle/heavy).
3. **Stage 3 (`GOV-P2-4` — Updated):** Implement Resource Monitor with **revised `>= 1,800 MiB` free physical RAM + `>= 2,000 MiB` commit headroom** initial admission gates and coordinated dual-process (`llama-server` + Hermes sidecar) unload (`<= 5s`).
4. **Stage 4 (`GOV-P2-5`, `GOV-P2-6`):** Wire Governance Desktop Chat UI (`DESKTOP` / `TELEGRAM` / `AUTO`) and Core-owned Telegram long polling + DPAPI secret + Owner pairing (unchanged).
5. **Stage 5 (`GOV-P2-7` — Updated):** Execute separate evaluation suites through the locked-down Hermes sidecar (`Qwen3-1.7B Q8_0`/`Q4_K_M` vs `Qwen3-4B Q4_K_M`) and empirically calibrate admission thresholds:
   - **Functional Benchmark:** Vietnamese conversation quality, structured JSON output, and Governance tool-call accuracy.
   - **Security Tests:** Unauthorized tool registration, unauthorized tool dispatch, path escape, network egress, prompt injection, malformed IPC, and attempts to bypass Core approval — reported strictly as tested cases, pass/fail outcomes, coverage, and known limitations (finite tests never prove zero possible bypasses).

---

## 10. Risks, Unknowns, Decision Gates & Sources *(Updated in R2)*

### 10.1 Risks & Unverified Unknowns
- **Upstream Churn & Import-Side-Effect Risk:** `NousResearch/hermes-agent` is fast-moving (`33,383` entries), and `import run_agent` triggers `discover_builtin_tools()`, `discover_plugins()`, `load_hermes_dotenv()`, and `terminal_backends.lifecycle` at import time (§11.3). *Mitigation:* Pin exact commit SHA/tag, apply pre-import guards (or minimal upstream env guard), and run an automated Upgrade Regression Suite on every bump.
- **Same-User SID & Non-OS-Enforced Network Residual Risk:** Application-level containment (`ToolRegistry` seal, `sys.addaudithook`, scrubbed env) defends against LLM prompt injection, **not** arbitrary native-code compromise under the same Owner SID (§11.1–11.2).
- **Python 3.14 Dependency Surface:** Core `pyproject.toml` pulls `fastapi`/`uvicorn`/`browser-harness` even when unused. *Mitigation:* Audit transitive footprint during `GOV-P2-3` prototype and keep modules unimported.
- **`[UNKNOWN]` / `[REQUIRES PROTOTYPE]`:** **Source inspection is NOT runtime verification.** OS-level isolation (AppContainer / Restricted Token with Python 3.14), Hermes `AIAgent` / `ContextCompressor` stability under stubbed autodiscovery, actual sidecar RSS/cold-start latency, and `Qwen3-1.7B` Vietnamese tool-call accuracy all remain unverified until the `GOV-P2-3` prototype and `GOV-P2-7` benchmark.

### 10.2 Owner Decision Gates
1. Authorize a **time-boxed `GOV-P2-3` prototype spike** for conditional candidate **Strategy B (Locked-Down Hermes Sidecar)** — with explicit pivot criteria to a minimal Governance-native OpenAI-compatible tool loop if import coupling or RSS (`> 200 MiB`) proves unacceptable.
2. Acknowledge the **MVP trust boundary & residual risks** (application-level containment + Job Object lifecycle; no OS sandbox or OS-enforced network isolation claimed until verified in `GOV-P2-3`).
3. Approve **initial `[ESTIMATE]` admission thresholds (`>= 1,800 MiB` free physical RAM + `>= 2,000 MiB` commit headroom)** subject to `GOV-P2-7` empirical calibration.
4. Approve keeping **Conversation Store, Telegram polling, Approval Gate, and Audit** strictly inside Governance Core, and approve updated `GOV-P2-1`..`GOV-P2-7` draft scope before authorizing implementation.

### 10.3 Sources (Accessed `2026-12-18`)
1. `NousResearch/hermes-agent`: `https://github.com/NousResearch/hermes-agent` (commit `bdec71028897427c0ac284bfadabf0449737725c`, release `v1.0.6`).
2. Inspected upstream files: `LICENSE`, `pyproject.toml`, `run_agent.py`, `agent/agent_init.py`, `agent/conversation_loop.py`, `agent/context_compressor.py`, `agent/memory_manager.py`, `agent/auxiliary_local_runtime.py`, `agent/auxiliary_openai_url.py`, `tools/registry.py`, `tools/schemas.py`, `tools/calls.py`, `tools/skill_manager_tool.py`, `tools/delegate_task_tool.py`, `tools/code_execution_tool.py`, `tools/mcp/manager.py`, `tools/plugin_guard.py`, `plugins/plugin_loader.py`, `approval/gate.py`, `approval/yolo.py`, `terminal_backends/local.py`, `hermes_cli/local_runtime/endpoint.py`, `hermes_state.py`, `cron/scheduler.py`, `model_tools.py`.
3. Local baseline reports: `reports/environment/GOV-ENV-01-LOCAL-AI-HARDWARE-AUDIT.md` and `reports/research/GOV-PA-RESEARCH-01-REPORT.md`.

---

## 11. R1 — Independent Architecture Review Remediation (`2026-12-18`)

*Note: Sections 2–10 above are preserved as the R0 research record. Section 11 records the R1 corrections requested by Independent Architecture Review.*

### 11.1 P1 — Corrected Security Boundary & OS Isolation Analysis

Strategy B separates four distinct control layers rather than conflating process lifecycle with OS sandboxing:

1. **Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) — Lifecycle Only:**
   - Enforces deterministic process-tree termination on Core exit/crash, optional memory/CPU limits, and orphan prevention.
   - **NOT an OS security sandbox.** It does not restrict filesystem reads/writes, registry access, network sockets, or same-user IPC.
2. **Application-Level Restrictions — Defends Against LLM Prompt Injection & Model Misbehavior:**
   - Pre-import autodiscovery block (`discover_builtin_tools`, `discover_plugins`), sealed 9-tool `ToolRegistry`, zero terminal/code-kernel/plugin/external-MCP/subagent/cron/`yolo` tools, `skip_memory=True` / `skip_context_files=True` / `skip_background_review=True`, and Governance Core validation/audit on every state-changing call.
3. **OS-Level Isolation Feasibility on Windows 11 Home (`Build 26300`):**
   - **AppContainer (`CreateAppContainerProfile` + `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`):** Native Windows OS sandbox (isolates filesystem, registry, and network unless capabilities are granted). However, it requires explicit ACL grants on the Python 3.14 + `uv` venv, a `LoopbackExempt` exemption for `127.0.0.1` `llama-server.exe`, and has **unverified Python 3.14 / `psutil` / `truststore` runtime compatibility** (`[REQUIRES PROTOTYPE]`).
   - **Restricted Token (`CreateRestrictedToken` + Low Integrity Level `S-1-16-4096`):** Preserves inherited stdio pipes and `127.0.0.1` loopback without `LoopbackExempt` and blocks writes to Medium-integrity user files/registry, **but** does not block outbound sockets by itself and requires Python 3.14 compatibility verification (`[REQUIRES PROTOTYPE]`).
   - **Windows Firewall Per-App Outbound Rules:** Managing firewall rules requires Administrator elevation (unavailable to a non-admin desktop app) and targeting a shared `python.exe` would affect unrelated Python tools unless bound to an isolated venv binary.
4. **Same-User Trust Boundary (Residual Risk):**
   - `[FACT]` Consistent with `SECURITY-AND-PERMISSION-MODEL.md`, a normal child process running under the Owner's Windows SID shares the Owner's user-level filesystem, network, and `CurrentUser` DPAPI authority. Neither a Windows Job Object nor DPAPI protects against arbitrary code execution inside a same-user process.
5. **Minimum Defensible MVP Security Design (`[RECOMMENDATION]`):**
   - **Mandatory MVP Baseline:** Application-level containment (`Command Contract v1` + sealed 9-tool `ToolRegistry` + pre-import autodiscovery block) + Job Object lifecycle + scrubbed child environment + isolated `HERMES_HOME` + Python `sys.addaudithook` loopback-only socket guard.
   - **OS Sandbox Gate:** Evaluate Low-Integrity Restricted Token or AppContainer in a bounded `GOV-P2-3` prototype; **do not claim OS-level process sandboxing** until that mechanism is implemented and verified.

### 11.2 P1 — Network Egress Policy & Enforcement Reality

| Component | Permitted Network Surface | Prohibited Surface | Enforceable Mechanism & Residual Risk |
| :--- | :--- | :--- | :--- |
| **Hermes Sidecar (Python 3.14)** | `127.0.0.1:<ephemeral-port>` (`llama-server.exe`) + inherited stdio pipes to Core | All external Internet / LAN HTTP & raw sockets | **App-level:** Loopback `base_url` validation + stripped cloud API keys + `sys.addaudithook` blocking non-loopback `socket.connect` / `getaddrinfo` + loopback-only `httpx` transport. **Residual Risk:** Native C extensions or arbitrary code exec can bypass Python hooks unless AppContainer/Firewall is enforced (`[REQUIRES PROTOTYPE]`). |
| **`llama-server.exe`** | `--host 127.0.0.1 --port <ephemeral>` loopback server only | All outbound network connections | Bound to loopback by CLI flag; no outbound client code used. |
| **Governance Core (Node.js)** | Outbound HTTPS to `api.telegram.org` (only when Assistant + Telegram enabled) + approved `tunnel-client` | Unapproved external endpoints | Core-owned explicit allowlisted HTTP clients; DPAPI-protected bot token. |

*Explicit Claim Boundary:* Without verified OS-level firewall/AppContainer enforcement, Governance **must not claim full OS-enforced offline isolation** for the Hermes sidecar.

### 11.3 P1 — Verified Hermes API Integration Feasibility (`bdec71028897427c0ac284bfadabf0449737725c`)

Direct inspection of `run_agent.py`, `tools/schemas.py`, `agent/agent_init.py`, `agent/conversation_loop.py`, `agent/context_compressor.py`, `tools/registry.py`, and `tools/calls.py` establishes the following:

1. **Verified Import-Time Side Effects (`[FACT]`):**
   - `run_agent.py:11` imports `hermes_bootstrap`.
   - `run_agent.py:21-24` runs `hermes_cli._early_recovery.restore_interrupted_pull()` unless `"hermes_cli.main" in sys.modules`.
   - `run_agent.py:96-97` calls `load_hermes_dotenv(hermes_home=_hermes_home, project_env=Path(project_root_str()) / '.env')` at module import time.
   - `run_agent.py:103` imports `from tools.schemas import get_toolset_for_tool`, which **unconditionally executes `discover_builtin_tools()` (`tools/schemas.py:32`) and `hermes_cli.plugins.discover_plugins()` (`tools/schemas.py:44-45`)** at module import time!
   - `run_agent.py:104` imports `from terminal_backends.lifecycle import cleanup_vm, get_active_env`.
2. **Verified Entry Signatures & Coupling (`[FACT]`):**
   - `AIAgent.__init__` (`run_agent.py:238-296`) accepts ~60 kwargs (`base_url`, `api_key`, `model`, `enabled_toolsets`, `skip_context_files=True`, `skip_memory=True`, `skip_background_review=True`, `session_db=None`, `persistence=None`) and delegates to `agent.agent_init.init_agent()` + `hermes_cli.profiles_run_elsewhere.require_home_runs_here()`.
   - `run_conversation` (`agent/conversation_loop.py`) imports `agent.turn_context`, `agent.turn_finalizer`, `agent.voice_turn_route`, and `tools.vision_tools_history_budget`.
   - `ContextCompressor` (`agent/context_compressor.py`) imports `agent.auxiliary_client`, `agent.context_engine`, `persistence.core.errors`, `tools.todo_tool`, and `tools.builtin.files.v4a`.
   - `run_agent.py:297-311` (`_get_session_db_for_recall`) lazily opens `persistence_assembly.open_persistence()` unless `_persist_disabled=True` or `host_feature_enabled("session_recall")` is False.
3. **Import / Dependency Graph:**
```text
governance_hermes_sidecar.py
  ├── [PRE-IMPORT GUARDS] stub tools.registry.discover_builtin_tools & hermes_cli.plugins.discover_plugins
  └── import run_agent
        ├── hermes_cli._early_recovery (unless hermes_cli.main in sys.modules)
        ├── load_hermes_dotenv() ──► mutates os.environ from .env
        ├── tools.schemas ──► discover_builtin_tools() + discover_plugins() + TOOLSET_REQUIREMENTS
        ├── terminal_backends.lifecycle
        └── AIAgent.__init__ ──► agent.agent_init.init_agent ──► ContextCompressor, model_metadata, etc.
```
4. **Compatibility Classification:**
   - **Verified Source-Level (`[FACT]`):** `AIAgent` supports loopback `base_url`, `skip_memory`/`skip_context_files`/`skip_background_review`, and `ToolRegistry.register/deregister`; `import run_agent` triggers builtin/plugin discovery & dotenv loading at import time.
   - **Inferred (`[INFERENCE]`):** Pre-importing `tools.registry` and `hermes_cli.plugins` to stub autodiscovery before `import run_agent`, setting an isolated `HERMES_HOME`, and sealing `ToolRegistry` will prevent builtin/plugin registration.
   - **Unverified Runtime (`[REQUIRES PROTOTYPE]`):** Whether `AIAgent` + `run_conversation` + `ContextCompressor` execute cleanly without `KeyError`/`AttributeError` when builtin tools are stubbed and `session_db=None` against local `llama-server.exe`.

### 11.4 P2 — Reassessed Resource Admission & Memory Terminology

Memory components are explicitly separated (all numeric thresholds below are **`[ESTIMATE]` initial engineering thresholds, NOT measured guarantees**):

1. **Host & OS Metrics:** (a) **Physical Available RAM** (`ullAvailPhys`), (b) **Windows Commit Headroom** (`CommitLimit - CommitTotal`), (c) **Dedicated VRAM Availability** (`nvidia-smi` / DXGI).
2. **Active Assistant Allocations (`[ESTIMATE]`):** (d) **Model Weights** (`1,056.1 MiB` `1.7B Q4_K_M` or `1,749.4 MiB` `1.7B Q8_0`), (e) **KV Cache** (`~224 MiB` `4K Q8_0`), (f) **`llama-server.exe` Host Allocations** (`~180–300 MiB` RAM + `~250–350 MiB` CUDA buffers), (g) **Python 3.14 Hermes Sidecar** (`~90–160 MiB` RAM), (h) **Transient Buffers** (`~100–150 MiB` RAM).

| Admission Tier | Full GPU (`1.7B Q4_K_M`) | Full GPU (`1.7B Q8_0`) | CPU Fallback (`-ngl 0`, `1.7B Q4_K_M`) | CPU Fallback (`-ngl 0`, `1.7B Q8_0`) | System Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Healthy Operating Range** | `>= 2,400 MiB` free VRAM<br>`>= 2,400 MiB` free RAM<br>`>= 2,500 MiB` commit headroom | `>= 2,900 MiB` free VRAM<br>`>= 2,400 MiB` free RAM<br>`>= 2,500 MiB` commit headroom | `>= 3,600 MiB` free RAM<br>`>= 3,600 MiB` commit headroom | `>= 4,400 MiB` free RAM<br>`>= 4,400 MiB` commit headroom | Normal `STARTING → READY` |
| **Warning State** | `2,000–2,399 MiB` VRAM or `1,800–2,399 MiB` RAM | `2,600–2,899 MiB` VRAM or `1,800–2,399 MiB` RAM | `3,200–3,599 MiB` free RAM | `4,000–4,399 MiB` free RAM | Admit with UI warning (close heavy tabs/games recommended) |
| **Hard Minimum (Below = `RESOURCE_BLOCKED`)** | `< 2,000 MiB` VRAM or `< 1,800 MiB` RAM or `< 2,000 MiB` commit | `< 2,600 MiB` VRAM or `< 1,800 MiB` RAM or `< 2,000 MiB` commit | `< 3,200 MiB` free RAM or `< 3,200 MiB` commit | `< 4,000 MiB` free RAM or `< 4,000 MiB` commit | **Fail-closed `RESOURCE_BLOCKED`** (never force heavy paging; Core remains unaffected) |

*Reclamation Honesty Clause:* Stopping the Hermes sidecar and `llama-server.exe` results in **`0 MB` active process private working set and `0 MB` CUDA VRAM allocation**, which does **not** imply zero Windows OS Standby List / file-system cache for GGUF/Python files or instantaneous synchronous OS page reclamation.

### 11.5 P2 — Reassessed Integration & Maintenance Cost

- **Revised Wrapper LOC (`[ESTIMATE]`):** Replace the superseded historical R0 wrapper estimate with **`600–1,000+ LOC`** across: pre-import guard & sidecar bootstrap, stdio JSON-RPC loop, 9-tool Core bridge proxies, `sys.addaudithook` loopback guard, Core dual-process Job Object supervisor, and upgrade regression tests.
- **API Stability Surface:**
  - *Relatively Stable:* `AIAgent(...)` OpenAI-compatible `base_url` usage, `run_conversation()`, `ToolRegistry.register/deregister/dispatch`.
  - *Internal / Fragile:* `tools.registry.discover_builtin_tools`, `hermes_cli.plugins.discover_plugins`, `hermes_cli._early_recovery`, `run_agent._persist_disabled`, `tools.schemas._tool_defs_cache`.
- **Lowest-Maintenance Strategy (`[RECOMMENDATION]`):**
  1. Pin exact upstream release tag + commit SHA + `uv.lock` hash in an isolated venv outside Governance's main tree.
  2. Prefer a **single minimal env guard** (e.g., `HERMES_DISABLE_AUTODISCOVERY=1` in `tools/schemas.py` as a tiny 3-line patch if pre-import stubbing is brittle) rather than a deep fork.
  3. Require an automated **Upgrade Regression Suite** on every upstream bump (verifying zero builtin/plugin tools, post-seal `PermissionError`, loopback socket block, and zero writes outside `HERMES_HOME`).
  4. **Time-Boxed `GOV-P2-3` Spike Gate:** Run a 1–2 day prototype first; if Hermes import coupling or sidecar RSS (`> 200 MiB`) proves too heavy for a 9-tool local assistant, pivot to a **zero-monkeypatch Governance-native OpenAI-compatible tool loop** against `llama-server.exe`.
