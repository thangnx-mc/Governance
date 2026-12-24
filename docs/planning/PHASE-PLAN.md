# Phase Plan

**Owner:** Project Owner  
**Purpose:** Authoritative phase breakdown, ordered MVP and proposed `P2` tasks, dependencies, verification status, and traceable hierarchy of nested research/prototype plans aligned with [Roadmap](ROADMAP.md).  
**Status:** `AUTHORITATIVE — PHASE 1 OPEN / NOT COMPLETE (IMPLEMENTATION COMPLETE / AUTOMATED VERIFICATION PASSED; DEPLOYMENT & CHATGPT RUNTIME VERIFICATION BLOCKED ON OWNER; OWNER ACCEPTANCE PENDING) / PHASE 2 ON HOLD (DEC-013)`  
**Last Updated:** `2026-12-23`

> [!NOTE]
> **Operating Model (`DEC-019`, `DEC-020`, `ADR-016`, `ADR-019`):** Major Phases are the primary unit of Owner approval and independent Architect review ([Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md)) and use **numeric-only Major Phase identifiers** (`Phase 1`, `Phase 2`, `Phase 3`, `Phase 4`). Consolidated Phase specifications live under `docs/planning/phases/` (`PHASE-1-SPEC.md`, `PHASE-2-SPEC.md`) and remain **`PROPOSED / NOT AUTHORIZED`** (or **`ON HOLD`** per `DEC-013`) until explicitly approved by the Owner.

---

## Major-Phase Master Structure & Execution Sequence

| Major Phase | Scope & Consolidated Items | Dependencies | Specification | Authorization & Current State |
|---|---|---|---|---|
| **Phase 0** | Reset, Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`) | — | Section 1 below | **`OWNER APPROVED & CLOSED`** (`b111a67`..`dc78c64`) |
| **Phase 1** | **Core & Desktop MVP Completion:** Accepted foundation (`GOV-P1-1..3`, `GOV-CUA-INTEGRATION-01`, `GOV-P1-5` `DEC-016`, `GOV-P1-0` `DEC-020`) + `GOV-P1-4` Cloudflare Workers Free + D1 Free MCP & Outbound Local Agent (`$0/month`), runtime acceptance gates (`GATE-P1-A`–`GATE-P1-G`), & `P1` Exit | `Phase 0`; `GOV-P1-0` accepted (`DEC-020`) | [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) | **`OPEN / NOT COMPLETE`** (`IMPLEMENTATION COMPLETE`; `AUTOMATED VERIFICATION PASSED` `124/124` Node + `11/11` xUnit; `FINDING-P1-RETRY-AFTER-01` `RESOLVED`; `DEPLOYMENT VERIFIED: BLOCKED ON OWNER`; `RUNTIME VERIFIED: BLOCKED ON OWNER`; `OWNER ACCEPTED: PENDING` per `DEC-021`/`DEC-022`; [Completion Report](../../reports/p1/PHASE-1-COMPLETION-REPORT.md)) |
| **Phase 2** | **Desktop Hardening & Assistant Runtime:** Consolidates `GOV-P1-5-FAST-STARTUP` (`R6`), Assistant Core (`GOV-P2-1`), `Command Contract v1` (`P2-2`), on-demand runtime (`P2-3`), Resource Admission (`P2-4`), Desktop Chat UI (`P2-5`), Telegram (`P2-6`), live calibration (`P2-7`), & runtime `Orchestrator + Executor` (`ADR-017`) | `Phase 1` Exit (`DEC-015`), `DEC-013` hold lifted, `Phase B` closure, `REC-001`–`REC-004`, `WP-2.1` timeout/threshold gate | [PHASE-2-SPEC.md](phases/PHASE-2-SPEC.md) | **`ON HOLD — PROPOSED / NOT AUTHORIZED`** (`DEC-013`) |
| **Phase 3** | **Resource, Token, Context, Quota & Cost Intelligence** | `Phase 2` consolidated runtime | [Roadmap](ROADMAP.md) | **`PLANNED — NOT AUTHORIZED`** (`ADR-014`) |
| **Phase 4** | **Policy Automation & Optional Wakeup-Only Notification Extension** | `Phase 3`, explicit Owner policy approval | [Roadmap](ROADMAP.md) | **`PLANNED — NOT AUTHORIZED`** (`ADR-014`, `DEC-011`) |

> [!NOTE]
> **`DEC-015` Execution Order & `GOV-P1-0` Reconciliation (`DEC-020`):** `DEC-015` directs completing `Phase 1` (`P1`) in Phase Plan order (`GOV-P1-5` → `GOV-P1-0`/`GOV-P1-4` → `P1` Exit Review) before `Phase 2` begins. With `GOV-P1-0` resolved (`FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`) and `GOV-P1-4` consolidated into [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md), `Phase 1` completion remains the next ordered Major Phase ahead of `Phase 2` (`ON HOLD` per `DEC-013`). Superseded alphabetic specs (`PHASE-P1-CLOSE`, `PHASE-P1B`, `PHASE-P2A`/`P2B`/`P2C`) are archived under [docs/archive/superseded-phase-specs/](../archive/superseded-phase-specs/README.md).

---

## Status Semantics Legend (Never Interchangeable)

- **`IMPLEMENTATION COMPLETE`:** Code implementation is complete.
- **`AUTOMATED VERIFICATION PASSED`:** Recorded automated unit, integration, SDK, and regression tests pass.
- **`INDEPENDENT REVIEW PASSED`:** Independent Architect/Reviewer verified committed code/evidence.
- **`DEPLOYMENT VERIFIED`:** Actual cloud deployment and public endpoints have been verified (`BLOCKED` until Owner deploys).
- **`RUNTIME VERIFIED`:** Actual ChatGPT Web MCP connector integration (all 9 tools) and runtime/soak behaviors are verified with live evidence.
- **`OWNER ACCEPTED`:** Explicit Owner acceptance exists in Git / `DECISION-LOG.md`.
- **`PHASE COMPLETE`:** Every required exit criterion (`GATE-P1-A`–`GATE-P1-G`) is evidenced and `OWNER ACCEPTED` exists.
- **`ON HOLD`:** Temporarily shelved by Owner decision (`DEC-013`); deferred, not cancelled, and not authorized for implementation.
- **`NOT AUTHORIZED` / `OPEN / NOT COMPLETE` / `BLOCKED` / `UNKNOWN`:** Not approved, incomplete, blocked on an external/Owner gate, or lacking evidence.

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
  - **Execution Priority (`DEC-015`–`DEC-022`):** Complete `Phase 1` (`P1`) in Phase Plan order without reordering or closing existing tasks prematurely. `GOV-P1-5` is **`OWNER ACCEPTED & CLOSED`** (`ac48638`, `DEC-016`). `GOV-P1-0` (historical `R3` execution `4dd7796` recorded `UNKNOWN`) is now **`FEASIBILITY APPROVED — OWNER ACCEPTED`** via `DEC-020`. `Phase 1` execution (`GOV-P1-4`) was authorized via `DEC-021` and migrated to the authoritative **Cloudflare Workers Free + D1 Free + Outbound-Only Windows Local Agent (`$0/month`)** architecture (`5627515`, `DEC-022`), superseding the earlier loopback + `cloudflared` tunnel path. `FINDING-P1-RETRY-AFTER-01` is **`RESOLVED — AUTOMATED VERIFIED`** (`124/124` Node across `12` suites, `11/11` `.NET 10`), and `Phase 1` remains **`OPEN / NOT COMPLETE`** until `GATE-P1-A`–`GATE-P1-G` (live deployment, 9-tool ChatGPT Web runtime verification, 24–72h soak, and explicit Owner acceptance) pass ([PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md)). `GOV-P1-5-FAST-STARTUP` (`DEC-018`) is consolidated into **`Phase 2`** (`WP-2.1` in [PHASE-2-SPEC.md](phases/PHASE-2-SPEC.md)), which remains **`ON HOLD — PROPOSED / NOT AUTHORIZED`** (`DEC-013`).
  - **CUA / `GOV-P1-5` Closure Note:** `GOV-CUA-INTEGRATION-01` (`R1`–`R5`, `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6`) is **`INDEPENDENT REVIEW PASS & OWNER APPROVED`**, and `GOV-P1-5` (`R1`–`R11`, `ac486384a612f7ce934dd0b115fdd6e8c9c6d0c3`) is **`OWNER ACCEPTED & CLOSED`** (`DEC-016`, `11/11` xUnit, `76/76` sequential Node, `R3`/`R6`/`R7` CUA verified, `R10` Architect Review `PASS` on committed code/report/evidence).

| Task ID | Scope | Dependencies | Final Commit | Status & Verification |
|---|---|---|---|---|
| **GOV-P1-0** | ChatGPT custom HTTPS MCP & host compatibility feasibility check (gates `P1-4` only; OpenAI Secure MCP Tunnel optional per `ADR-018`) | `GOV-P1-R6`, `GOV-P1-5` (`DEC-015`) | `4dd77969638e3c4cf9f97e078a06bbfe5c28ecef` (`R3` execution); `DEC-020` (`R4`/`R5` reconciliation) | **`FEASIBILITY APPROVED — OWNER ACCEPTED`** (`DEC-020`: `P1-0-A`: `NOT_APPLICABLE`, `P1-0-B`: `PASS`, `P1-0-C`: `NOT_APPLICABLE`, `P1-0-D`: `PASS`; historical `R3` `4dd7796` preserved; [Task Spec `R5`](GOV-P1-0-TASK-SPEC.md), [Feasibility Report](../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md)) |
| **GOV-P1-1** | Core Local Store (`%LOCALAPPDATA%\Governance\v2\`), Project Registry, Owner SID Bootstrap (`owner-policy.json`), & strict Task Inbox validator (`implementation/v2/core/`) | `GOV-P1-R6` | `2959ada705a7906b70bd57d58f71a5ed10b76921` (`R3`) | **`OWNER APPROVED`** (`core-foundation.test.js` 17/17, `extension.test.js` 13/13) |
| **GOV-P1-2** | Local Evidence Collector (`PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, `STALE` + SHA-256 provenance) | `GOV-P1-1` | `36c571754999f1dce959f545698e7b266902f9ba` (`R4`) | **`OWNER APPROVED`** (`evidence-collector.test.js` 13/13) |
| **GOV-P1-3** | Minimal Stdio MCP Gateway (8 read-only tools + `submit_task_inbox`, bounded traversal, path jail, `25s`/`30s` timeouts) | `GOV-P1-1`, `GOV-P1-2` | `5b0e74ceaebd4d3a7ea58cb3d3fb89c1a318df45` (`R3`) | **`OWNER APPROVED`** (`mcp-gateway.test.js` 11/11) |
| **GOV-P1-4** | Cloudflare Workers Free + D1 Free + `workers.dev` Remote MCP & Outbound-Only Windows Local Agent (`$0/month`, 9-tool allowlist) consolidated into [PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) | `GOV-P1-0` (`DEC-020`), `GOV-P1-3` | `HEAD` (`Phase 1` Runbook Hardening) | **`OPEN / NOT COMPLETE`** (`IMPLEMENTATION COMPLETE`; `124/124` Node, `11/11` xUnit; `FINDING-P1-RETRY-AFTER-01` `RESOLVED` + fail-closed persisted cooldown, race-safe autonomous recovery, concurrency guard & Local Agent token bootstrap; `DEPLOYMENT VERIFIED: BLOCKED ON OWNER`; `RUNTIME VERIFIED: BLOCKED ON OWNER`) |
| **GOV-P1-5** | Native Desktop Workspace MVP (`.NET 10` WPF direct launch, 7 modules + stdio Core Bridge, isolated two-phase V2 installer & controlled-workspace tests) | `GOV-P1-1`–`P1-3` | `ac486384a612f7ce934dd0b115fdd6e8c9c6d0c3` (`R11`) | **`OWNER ACCEPTED & CLOSED`** (`DEC-016`; `11/11` xUnit, `76/76` sequential Node, `R3`/`R6`/`R7` CUA verified, `R10` Architect Review `PASS`) |
| **GOV-P1-5-FAST-STARTUP** | Lazy module initialization (`WorkspaceViewModel.cs` / `MainWindow.xaml.cs`), separate time-to-usable-Workspace vs per-module startup benchmark instrumentation (`DEC-018`, `ADR-015`) | `GOV-P1-5`, `DEC-018` | — | **`CONSOLIDATED INTO PHASE 2 (WP-2.1) — ON HOLD / NOT AUTHORIZED`** (`DEC-013`, `DEC-020`; `R6` frozen baseline in [Fast Startup Spec](GOV-P1-5-FAST-STARTUP-SPEC.md) → [PHASE-2-SPEC.md](phases/PHASE-2-SPEC.md)) |
| **GOV-CUA-INTEGRATION-01** | Independent background-only CUA Adapter (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver 0.76.7` + `governance-cua-background` MCP) | `GOV-P1-5`, `CUA-RESEARCH-01/02` | `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6` (`R5`) | **`INDEPENDENT REVIEW PASS & OWNER APPROVED`** (`cua-proxy.test.js` 16/16, 14/14 Phase E acceptance, live MCP verified) |

- **Overall `P1` Exit Criteria Status:** **`OPEN / NOT COMPLETE`** — Foundation (`GOV-P1-1..3`, `GOV-CUA-INTEGRATION-01`, `GOV-P1-5` `DEC-016`), `GOV-P1-0` (`DEC-020`), and `GOV-P1-4` cloud migration (`124/124` Node across `12` suites, `11/11` xUnit, `FINDING-P1-RETRY-AFTER-01` `RESOLVED`, `wrangler deploy --dry-run` `PASS`) are implemented and automated-verified, **but** `DEPLOYMENT VERIFIED` (`GATE-P1-A`), `RUNTIME VERIFIED` (`GATE-P1-B`–`F` live 9-tool AI Web/ChatGPT + 24–72h soak), and `OWNER ACCEPTED` (`GATE-P1-G`) remain `BLOCKED ON OWNER` / `PENDING` ([PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md) §6.3).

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
