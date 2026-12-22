# Phase Plan

**Owner:** Project Owner  
**Purpose:** Authoritative phase breakdown, ordered MVP and proposed `P2` tasks, dependencies, verification status, and traceable hierarchy of nested research/prototype plans aligned with [Roadmap](ROADMAP.md).  
**Status:** `AUTHORITATIVE — P1 ACTIVE (GOV-P1-0 EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE) / P2 ON HOLD`  
**Last Updated:** `2026-12-22`

> [!NOTE]
> **Operating Model (`DEC-019`, `ADR-016`):** Major Phases are the primary unit of Owner approval and independent Architect review ([Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md)). `GOV-PROCESS-REFORM-01` (`8cc2484005ff97ad827f9deba0c186d389258b99`) and `GOV-PHASE-PLAN-RESTRUCTURE-01` deliverables are **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`**. Consolidated future Major-Phase Specifications live under `docs/planning/phases/` and remain **`PROPOSED / NOT AUTHORIZED`** (or **`ON HOLD`** per `DEC-013`) until explicitly approved by the Owner.

---

## Major-Phase Master Structure & Execution Sequence

| Major Phase | Scope & Consolidated Items | Dependencies | Specification | Authorization & Current State |
|---|---|---|---|---|
| **P0 / P0-C1** | Reset, Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`) | — | Section 1 below | **`OWNER APPROVED & CLOSED`** (`b111a67`..`dc78c64`) |
| **P1 (Core & Desktop MVP)** | `GOV-P1-1` (Core), `P1-2` (Evidence), `P1-3` (Stdio MCP), `CUA-INTEGRATION-01`, `P1-5` (Desktop MVP) | `P0` | Section 2 below | **`OWNER ACCEPTED & CLOSED`** (`DEC-016`, `ac48638`) |
| **PHASE-P1-CLOSE** | `GOV-P1-0` (`4dd7796` `UNKNOWN`) resolution, `GOV-P1-4` (ChatGPT Web tunnel/fallback + E2E), & `P1` Exit Closure | `P1` Core/Desktop (`DEC-016`), Owner `P1-0` resolution | [PHASE-P1-CLOSE-SPEC.md](phases/PHASE-P1-CLOSE-SPEC.md) | **`PROPOSED — NOT AUTHORIZED`** *(P1 Exit remains `INCOMPLETE`)* |
| **PHASE-P1B** | Desktop Direct-Launch Fast Startup, Lazy Modules & Benchmark Instrumentation (consolidates `GOV-P1-5-FAST-STARTUP-SPEC.md` `R6` + R6/R7 findings; no separate `R7` task) | `GOV-P1-5` (`DEC-016`), Owner timeout/threshold decisions | [PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md](phases/PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md) | **`PROPOSED — NOT AUTHORIZED`** *(Pending Owner timeout & threshold gate)* |
| **PHASE-P2A** | Assistant Core (`P2-1`), `Command Contract v1` (`P2-2`), On-Demand Model Runtime (`P2-3`), Production Resource Admission (`P2-4`) | `P1` gate, `DEC-013` hold lifted, `Phase B` closure, `REC-001/002/004` | [PHASE-P2A-ASSISTANT-CORE-RUNTIME-SPEC.md](phases/PHASE-P2A-ASSISTANT-CORE-RUNTIME-SPEC.md) | **`ON HOLD — NOT AUTHORIZED`** (`DEC-013`) |
| **PHASE-P2B** | Desktop Chat UI (`P2-5`), Telegram Long-Polling (`P2-6`), Empirical Local Benchmark Calibration (`P2-7`) | `PHASE-P2A` accepted, `DEC-013` hold lifted, `REC-003` | [PHASE-P2B-CHANNELS-CALIBRATION-SPEC.md](phases/PHASE-P2B-CHANNELS-CALIBRATION-SPEC.md) | **`ON HOLD — NOT AUTHORIZED`** (`DEC-013`) |
| **PHASE-P2C** | Governance Runtime `Orchestrator + Executor` Foundation Under Authoritative Core Control Plane (`ADR-017`) | `P1` Core, `PHASE-P2A` (or Owner slice), `DEC-013` lifted | [PHASE-P2C-RUNTIME-ORCHESTRATOR-EXECUTOR-SPEC.md](phases/PHASE-P2C-RUNTIME-ORCHESTRATOR-EXECUTOR-SPEC.md) | **`PROPOSED — NOT AUTHORIZED`** |
| **P3** | Token, Context, Quota & Cost Telemetry | `P2` Assistant/Runtime foundation | [Roadmap](ROADMAP.md) | **`PLANNED — NOT AUTHORIZED`** (`ADR-014`) |
| **P4** | Policy Automation & Optional Wakeup-Only Notification Extension | `P3`, explicit Owner policy approval | [Roadmap](ROADMAP.md) | **`PLANNED — NOT AUTHORIZED`** (`ADR-014`) |

> [!NOTE]
> **Technical Independence vs. `DEC-015` Governance Execution Ordering (`[FACT]`):**
> 1. **Technical Dependency:** `PHASE-P1B` modifies only Desktop UI/startup instrumentation (`WorkspaceViewModel.cs`, `MainWindow.xaml.cs`, `App.xaml.cs`, `WorkspaceViewModelTests.cs`) and has **no technical dependency** on `PHASE-P1-CLOSE` (`GOV-P1-0`/`GOV-P1-4`/MCP tunnel).
> 2. **Governance / Execution Ordering (`DEC-015`):** `DEC-015` directs completing `P1` strictly in Phase Plan order (`GOV-P1-5` → `GOV-P1-0`/`GOV-P1-4` → `P1` Exit Review, with no reordering or bypassing dependencies) and does **not** explicitly permit `PHASE-P1B` to execute before `P1` Exit is completed. Technical independence does not override `DEC-015`. Therefore, `DEC-015` order is preserved (`PHASE-P1-CLOSE` / `P1` Exit first), and executing `PHASE-P1B` before `P1` Exit is **`PENDING EXPLICIT OWNER DECISION`**. Both Phases remain **`PROPOSED — NOT AUTHORIZED`**.

---

## Status Semantics Legend (Never Interchangeable)

- **`IMPLEMENTED`:** Source code exists in the repository.
- **`TESTED`:** Specific automated/smoke tests were executed and recorded.
- **`INDEPENDENT REVIEW PASS`:** Independent Architect/Reviewer verified the evidence.
- **`OWNER APPROVED`:** Explicit Owner approval exists in Git/Decision Log.
- **`COMPLETE`:** All defined acceptance criteria and exit gates are evidenced.
- **`ON HOLD`:** Temporarily shelved by Owner decision (`DEC-013`); deferred, not cancelled, and not authorized for implementation.
- **`NOT AUTHORIZED`:** Not approved for implementation or execution.
- **`UNKNOWN` / `NOT VERIFIED` / `PENDING REVIEW` / `PENDING OWNER APPROVAL`:** Evidence or approval is insufficient or awaiting action.

---

## 1. Closed Phase: `P0 / P0-C1 — Reset, Workspace Audit & Canonical Docs`

- **Status:** `OWNER APPROVED & CLOSED` (`GOV-RESET-P0` `b111a672bd1e768c731663a8165b08a500cca1e0`; `GOV-RESET-P0-C1/R1/R2` `0964420`..`dc78c64f67de9b2859b4b7886366cf62a5cf81fd`).
- **Invariants:** Legacy v1 `implementation/` frozen; `C:\PROJECT\broker-test` untouched (`REMOVE_PENDING_OWNER_APPROVAL`).

---

## 2. Active Phase: `P1 — MVP Architecture & Vertical Slice`

- **Architecture Spec:** `GOV-P1-R6` (`0e8f6f5e67fb548cdd02997b4caa307351eba6e8`, `OWNER APPROVED` — [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)).
- **Dependency Graph:**
  - `GOV-P1-1` (`OWNER APPROVED`) → `GOV-P1-2` (`OWNER APPROVED`) → `GOV-P1-3` (`OWNER APPROVED`) → `GOV-P1-5` (`OWNER ACCEPTED & CLOSED`, `DEC-016`).
  - `GOV-P1-0` gates **`GOV-P1-4` only** (does not block `P1-1`–`P1-3`, `P1-5`). Local MCP Gateway (`GOV-P1-3`) does **not** prove ChatGPT Web connectivity (`GOV-P1-4`).
  - **Execution Priority (`DEC-015`–`DEC-018`):** Complete `P1` in the existing Phase Plan order without reordering or closing existing tasks prematurely. `GOV-P1-5` is **`OWNER ACCEPTED & CLOSED`** (`ac48638`, `DEC-016`). `GOV-P1-0` (`R3` approved via `DEC-017`) has been executed (`4dd7796`) with deterministic outcome **`UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`** (awaiting review/acceptance or non-secret Owner account confirmations before `GOV-P1-4` can be authorized). `GOV-P1-4` and `P1` Exit Review remain **`PENDING`**, and `P2` remains **`ON HOLD`** (`DEC-013`). Separately, `GOV-P1-5-FAST-STARTUP` (`DEC-018`) is a proposed post-acceptance enhancement pending independent review and Owner authorization.
  - **CUA / `GOV-P1-5` Closure Note:** `GOV-CUA-INTEGRATION-01` (`R1`–`R5`, `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6`) is **`INDEPENDENT REVIEW PASS & OWNER APPROVED`**, and `GOV-P1-5` (`R1`–`R11`, `ac486384a612f7ce934dd0b115fdd6e8c9c6d0c3`) is **`OWNER ACCEPTED & CLOSED`** (`DEC-016`, `11/11` xUnit, `76/76` sequential Node, `R3`/`R6`/`R7` CUA verified, `R10` Architect Review `PASS` on committed code/report/evidence).

| Task ID | Scope | Dependencies | Final Commit | Status & Verification |
|---|---|---|---|---|
| **GOV-P1-0** | ChatGPT Plan/Workspace (`Create plugins with MCPs`) & OpenAI Platform Org (`Tunnels Read + Manage/Use`) feasibility check (gates `P1-4` only) | `GOV-P1-R6`, `GOV-P1-5` (`DEC-015`) | `4dd77969638e3c4cf9f97e078a06bbfe5c28ecef` (`R3` execution) | **`EXECUTED (OUTCOME: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE)`** ([Task Spec `R3` `OWNER APPROVED`](GOV-P1-0-TASK-SPEC.md), [Feasibility Report](../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md)) |
| **GOV-P1-1** | Core Local Store (`%LOCALAPPDATA%\Governance\v2\`), Project Registry, Owner SID Bootstrap (`owner-policy.json`), & strict Task Inbox validator (`implementation/v2/core/`) | `GOV-P1-R6` | `2959ada705a7906b70bd57d58f71a5ed10b76921` (`R3`) | **`OWNER APPROVED`** (`core-foundation.test.js` 17/17, `extension.test.js` 13/13) |
| **GOV-P1-2** | Local Evidence Collector (`PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, `STALE` + SHA-256 provenance) | `GOV-P1-1` | `36c571754999f1dce959f545698e7b266902f9ba` (`R4`) | **`OWNER APPROVED`** (`evidence-collector.test.js` 13/13) |
| **GOV-P1-3** | Minimal Stdio MCP Gateway (8 read-only tools + `submit_task_inbox`, bounded traversal, path jail, `25s`/`30s` timeouts) | `GOV-P1-1`, `GOV-P1-2` | `5b0e74ceaebd4d3a7ea58cb3d3fb89c1a318df45` (`R3`) | **`OWNER APPROVED`** (`mcp-gateway.test.js` 11/11) |
| **GOV-P1-4** | Connectivity Adapter (`openai/tunnel-client` `run --mcp.command` preferred; Cloudflare/Tailscale fallback) & live ChatGPT Web E2E | `GOV-P1-0`, `GOV-P1-3` | — | **`NOT VERIFIED / PENDING GOV-P1-0`** *(never inferred from `P1-3`)* |
| **GOV-P1-5** | Native Desktop Workspace MVP (`.NET 10` WPF direct launch, 7 modules + stdio Core Bridge, isolated two-phase V2 installer & controlled-workspace tests) | `GOV-P1-1`–`P1-3` | `ac486384a612f7ce934dd0b115fdd6e8c9c6d0c3` (`R11`) | **`OWNER ACCEPTED & CLOSED`** (`DEC-016`; `11/11` xUnit, `76/76` sequential Node, `R3`/`R6`/`R7` CUA verified, `R10` Architect Review `PASS`) |
| **GOV-P1-5-FAST-STARTUP** | Lazy module initialization (`WorkspaceViewModel.cs` / `MainWindow.xaml.cs`), separate time-to-usable-Workspace vs per-module startup benchmark instrumentation (`DEC-018`, `ADR-015`) | `GOV-P1-5`, `DEC-018` | — | **`SPEC PREPARED — PENDING REVIEW & OWNER AUTHORIZATION`** ([Fast Startup Spec](GOV-P1-5-FAST-STARTUP-SPEC.md)) |
| **GOV-CUA-INTEGRATION-01** | Independent background-only CUA Adapter (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver 0.76.7` + `governance-cua-background` MCP) | `GOV-P1-5`, `CUA-RESEARCH-01/02` | `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6` (`R5`) | **`INDEPENDENT REVIEW PASS & OWNER APPROVED`** (`cua-proxy.test.js` 16/16, 14/14 Phase E acceptance, live MCP verified) |

- **Overall `P1` Exit Criteria Status:** **`INCOMPLETE`** — `GOV-P1-5` is **`OWNER ACCEPTED & CLOSED`** (`DEC-016`), while `GOV-P1-0`, `GOV-P1-4` live ChatGPT Web E2E verification (or documented fallback if `GOV-P1-0` blocks ChatGPT Web), and `P1` Exit Review remain **`PENDING`**.

---

## 3. Shelved Phase: `P2 — Local Personal Assistant, Resource Admission & Multi-Channel Control` (`ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION`)

> [!WARNING]
> **Hold Status (`DEC-013`):** `P2` is **`ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION`** (temporarily shelved/deferred, **not** cancelled) while `P1` is completed in order. Do **not** start `P2` implementation or download/install Hermes, the proposed native tool loop, `llama.cpp`, model weights, or other `P2` runtime components during this hold. Existing `P2` research and prototype evidence remain preserved untouched (`Phase A` `74f8317` `OWNER APPROVED`; `Phase B` `497c232` `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`).

### 3.1 Reconciled `P2` Task Breakdown (Deferred — `ON HOLD`)

| Task ID | Reconciled Scope & Boundary | Reusable Prototype Assets | Dependencies | Status |
|---|---|---|---|---|
| **GOV-P2-1** | **Assistant Core Foundation, State Machine & Canonical Conversation Store:** Lifecycle state machine (`DISABLED..UNAVAILABLE`), canonical conversation persistence under `%LOCALAPPDATA%\Governance\v2\assistant\`, shared Assistant identity across Desktop & Telegram, and settings schema (`Governance Core` sole authority). | — | `P1` acceptance / Owner authorization | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` |
| **GOV-P2-2** | **Versioned `Command Contract v1` & Production Core Tool Gateway:** Strict JSON validator, 9-tool allowlist (`project.*`, `doc.*`, `task.*`, `evidence.*`, `system.health`), idempotency store, `25s` timeout / `OUTCOME_UNKNOWN`, and durable Core audit (replaces Phase B `mock-core-bridge.js`). | Phase B `mock-core-bridge.js` contract schema | `GOV-P2-1`, `GOV-P1-1..3` | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` |
| **GOV-P2-3** | **Local Model Runtime Adapter (`llama-server.exe` CUDA 12.4) & Tool Loop:** Supervises on-demand `llama-server.exe` inside Windows Job Object, SHA-256 binary/GGUF verification, `/health` probe, `/no_think` default, GBNF/JSON schema client, and tool-call execution loop.<br>• **Subphase `GOV-P2-3A` (Phase A):** Resource Telemetry, Admission Controller & Windows Job Object Supervisor (`74f8317`, `OWNER APPROVED`).<br>• **Subphase `GOV-P2-3B` (Phase B):** Bounded Hermes sidecar prototype (`497c232`, `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`).<br>• **Proposed Subtask `GOV-P2-3C`:** Minimal Governance-native OpenAI-compatible tool loop (`[ESTIMATE] ~150 LOC`, `PROPOSED — NOT APPROVED`) if Owner accepts Phase B pivot recommendation. | `runtime-supervisor.js` (Phase A) | `GOV-P2-1`, Owner decision on `GOV-P2-3B` pivot | `ON HOLD — PROTOTYPE SUBPHASES PRESERVED; PRODUCTION ADAPTER NOT AUTHORIZED` |
| **GOV-P2-4** | **Production Resource Admission Integration, Policy Wiring & Safe Unload:** **Reuses** Phase A `resource-telemetry.js`, `resource-admission.js`, and `runtime-supervisor.js` without re-implementing them; wires telemetry/admission into production Governance Core, surfaces Desktop UI reporting contract (`OBSERVED`/`UNKNOWN`/`ERROR`), and enforces `5 min` idle unload + immediate disable unload (`<= 5s`). | `resource-telemetry.js`, `resource-admission.js`, `runtime-supervisor.js` (Phase A) | `GOV-P2-3A` (`74f8317`), `GOV-P2-3` | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` |
| **GOV-P2-5** | **Governance Desktop Chat UI & Mode Controls:** WPF Chat module, explicit `Enable/Disable` switch, `DESKTOP / TELEGRAM / AUTO` selector, status badge, and pending-approval deep links (Core operates normally when Assistant is disabled). | `GOV-P1-5` WPF workspace | `GOV-P2-1`, `GOV-P2-2` | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` |
| **GOV-P2-6** | **Telegram Long-Polling Adapter (`getUpdates`), DPAPI Secret & Owner Pairing:** DPAPI bot token storage, one-time pairing + `userId/chatId` allowlist, `offset` persistence, deduplication, and `15 min` offline staleness guard (shares canonical Conversation Store & Assistant identity). | — | `GOV-P2-1`, `GOV-P2-2` | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` |
| **GOV-P2-7** | **Live Local Benchmark Execution & Model/Threshold Calibration:** Execute empirical evaluation on `i5-12500H` + `RTX 3050 Ti 4 GB` (`Qwen3-1.7B` Q8_0 / Q4_K_M, conditional `Qwen3-4B` Q4_K_M, `Qwen2.5-0.5B` smoke fallback) and calibrate Phase A provisional `[ESTIMATE]` thresholds. | `GOV-P2-3`, `GOV-P2-4` | `GOV-P2-3`, `GOV-P2-4` | `ON HOLD — NOT YET PERFORMED` |

*Note: Multi-provider AI workspace and configurable multi-agent role orchestration (`Orchestrator`, `Planner`, `Researcher`, `Executor`, `Reviewer`, `Tester`, `Auditor`) remain part of the broader `P2` roadmap vision ([Roadmap](ROADMAP.md)) once the local Assistant foundation (`P2-1`–`P2-7`) is established.*

### 3.2 Hermes Prototype Findings vs. Approval State (`GOV-P2-3`)

- **What Hermes Demonstrated (`[FACT]`):** Functioning agent conversation/tool-call loop and registry dispatch against isolated `mock-core-bridge.js`, single-use authenticated RPC (`--rpc-auth-file`), strict NTFS Owner+`SYSTEM` ACL enforcement, fail-closed `PERSISTENT` JSONL mock audit, Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) cleanup, and Low-Integrity (`S-1-16-4096`) + `NO_WRITE_UP` verification (`40/40` prototype tests pass).
- **Verified Limitations (`[FACT]`):** Required 5 invasive import/plugin/lazy-load containment workarounds; post-turn Working Set reached `211.8 MiB` (`215.9 MiB` with `uv` stub, exceeding `200 MiB` budget); isolated disk footprint was `471.47 MiB` (`87` packages); Python `sys.addaudithook` is not a native OS security boundary; Low-IL verification does not prove network egress isolation; mock Core bridge only; **no live `llama.cpp` inference or GGUF model download occurred** (`GPU_Q4` live admission returned `RESOURCE_BLOCKED` at `1,239.6 MiB < 1,800 MiB`).
- **Separated Approval States:**
  - `GOV-HERMES-INTEGRATION-RESEARCH-01` (`39144ad`): Research complete & independently reviewed.
  - `GOV-P2-3 Phase A` (`74f8317`): Independently reviewed PASS & **Owner-approved**.
  - `GOV-P2-3 Phase B` (`497c232`): Independently reviewed PASS; **Owner approval/closure pending**.
  - Minimal Governance-native OpenAI-compatible tool loop (`GOV-P2-3C`): **Architect recommendation only** — **not** implemented or Owner-approved.
  - Live model/runtime benchmark (`GOV-P2-7`): **Not yet performed**.
- **Selectively Retained Architectural Concepts (`DEC-014` — Future Reference Only):** When `P2` / Assistant work is revisited after the basic app is complete, Governance retains five researched Hermes concepts as architectural reference material: (1) agent conversation loop, (2) tool registry and dispatch, (3) context compression, (4) persistent memory concepts, and (5) skills / reusable procedural instructions. Governance Core remains the sole authority for policies, permissions, approvals, tasks, execution, and audit (no second independent task/policy authority). Any decision on autonomous Skill creation/improvement is **explicitly deferred** until that phase.

---

## 4. Traceable Hierarchy of Nested Research & Prototype Plans

**Traceability Chain:** `Governance Roadmap → Phase Plan → Phase Task → Research/Architecture Plan → Implementation Subphase → Verification Report → Owner Decision`

| Plan / Subphase | Parent Task | Purpose & Scope | Status | Baseline → Final Commit | Review Status | Owner Decision | Deliverables & Evidence | Remaining Work / Next Gate |
|---|---|---|---|---|---|---|---|---|
| **[GOV-CUA-RESEARCH-01](../../reports/research/GOV-CUA-RESEARCH-01-REPORT.md)** & **[02](../../reports/research/GOV-CUA-RESEARCH-02-OCCLUSION-REPORT.md)** | `GOV-P1-5` | Evaluate `cua-driver 0.76.7` UIA, per-window capture, and Opera GX occlusion safety | `COMPLETE` | `8772ebe` → `d61f1e6` / `5ef473a` | Reviewed in integration baseline | Authorized `GOV-CUA-INTEGRATION-01` | Isolated `cua-prototype`, occlusion logs, screenshots | Closed into `GOV-CUA-INTEGRATION-01` |
| **[GOV-CUA-INTEGRATION-01](../../reports/research/GOV-CUA-INTEGRATION-01-REPORT.md)** (`R1`–`R5`) | `GOV-P1-5` | Production-safe background-only CUA MCP proxy (`--mode background-only`) & crash-safe audit recovery | `COMPLETE` | `5ef473a` → `04e0a5b` | `INDEPENDENT REVIEW PASS` | **`OWNER APPROVED`** (`DEC-008`, `ADR-012`) | `governance-cua-mcp-proxy.js`, `16/16` proxy tests, `14/14` acceptance, live MCP | None (complete; unblocks `P1-5` acceptance) |
| **[GOV-ENV-01](../../reports/environment/GOV-ENV-01-LOCAL-AI-HARDWARE-AUDIT.md)** | `P2` Pre-Research | Read-only hardware/RAM/VRAM/CUDA readiness audit (`i5-12500H`, `16 GB` RAM, `RTX 3050 Ti 4 GB`, `CUDA UMD 13.3`) | `COMPLETE` | `04e0a5b` → `3dd636a` | Verified hardware baseline | Read-only audit accepted as `PA-RESEARCH` input | Hardware audit report (`1.05 GB` free RAM, `3,005 MiB` free VRAM) | Feeds `GOV-PA-RESEARCH-01` & `GOV-P2-3` |
| **[GOV-PA-RESEARCH-01](../../reports/research/GOV-PA-RESEARCH-01-REPORT.md)** | `P2` Architecture | Model (`Qwen3-1.7B` Q8_0/Q4_K_M), runtime (`llama.cpp` CUDA 12.4 vs `Ollama`), Telegram/Desktop architecture & proposed `P2-1..P2-7` | `RESEARCH COMPLETE` | `3dd636a` → `0ce28de` | Reviewed in `P2` planning | **`PENDING OWNER DECISIONS`** (`REC-002..004`) | Feasibility report (no models/runtimes installed) | Owner sign-off on model/runtime/routing/`P2` plan |
| **[GOV-HERMES-INTEGRATION-RESEARCH-01](../../reports/research/GOV-HERMES-INTEGRATION-RESEARCH-01.md)** (`R1`–`R3`) | `GOV-P2-3` | Audit `NousResearch/hermes-agent@bdec710` (`v1.0.6`), Strategy B sidecar boundary & import coupling | `COMPLETE` | `0ce28de` → `39144ad` | `INDEPENDENT REVIEW PASS` (`R3`) | Authorized bounded `GOV-P2-3` prototype | Research report (`R0`–`R3`) | Closed into `GOV-P2-3-PROTOTYPE-PLAN` |
| **[GOV-P2-3-PROTOTYPE-PLAN](../../reports/research/GOV-P2-3-PROTOTYPE-PLAN.md)** (`R1`) | `GOV-P2-3` | Define 7-category Resource Admission Controller, Windows Job Object supervision & Strategy B pivot criteria | `APPROVED PLAN` | `39144ad` → `dbd9dc1` | `INDEPENDENT REVIEW PASS` (`R1`) | **`OWNER APPROVED`** (`DEC-009`) | Bounded prototype plan (`R1`) | Executed via Phase A (`74f8317`) & Phase B (`497c232`) |
| **[GOV-P2-3 Phase A](../../reports/research/GOV-P2-3-PHASE-A-REPORT.md)** (`R1`–`R3`) | `GOV-P2-3` | Implement `resource-telemetry.js`, `resource-admission.js`, `runtime-supervisor.js` in `assistant-prototype/` | `COMPLETE` | `dbd9dc1` → `74f8317` | `INDEPENDENT REVIEW PASS` | **`OWNER APPROVED`** (`DEC-010`, `ADR-013`) | `25/25` Phase A tests + real Win32 Job Object & inspection tests | Thresholds remain provisional `[ESTIMATE]` until `P2-7` |
| **[GOV-P2-3 Phase B](../../reports/research/GOV-P2-3-PHASE-B-REPORT.md)** (`R1`–`R4`) | `GOV-P2-3` | Implement locked-down Hermes sidecar, mock Core bridge, authenticated RPC, NTFS ACLs, Low-IL probe & pivot evaluation | `IMPLEMENTED & TESTED` | `74f8317` → `497c232` | `INDEPENDENT REVIEW PASS` | **`PENDING OWNER APPROVAL`** | `40/40` prototype tests, `59/59` V2 Node, `5/5` .NET 10; `0` live inference/GGUF | Owner decision on Phase B closure & `REC-001` native-loop pivot |
