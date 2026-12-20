# Governance Decision Log

**Owner:** Project Owner  
**Purpose:** Chronological authoritative log distinguishing binding Owner-approved decisions from pending items and unapproved Architect recommendations.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-20`  
**Related:** [ADR Index](ADR-INDEX.md) | [Phase Plan](../planning/PHASE-PLAN.md) | [Roadmap](../planning/ROADMAP.md)

---

> [!IMPORTANT]
> **Decision Authority Rule:** Only the **Project Owner** makes binding decisions. An `INDEPENDENT REVIEW PASS` from the Architect/Reviewer or a recommendation in a research/prototype report does **not** become binding until explicitly approved by the Owner.

---

## 1. Binding Owner-Approved Decisions (`OWNER APPROVED`)

| Decision ID | Date | Topic & Binding Decision | Commit / Reference |
| :--- | :--- | :--- | :--- |
| **DEC-001** | `2026-12-17` | **Product Reset & Legacy Freeze (`GOV-RESET-P0` / `P0-C1`):** Reset Governance to a local-first Personal AI Operations Platform; freeze legacy `implementation/` in place; archive legacy v1 docs/reports; close `P0 / P0-C1`. | `b111a67`..`dc78c64` ([ADR-001](ADR-INDEX.md), [ADR-004](ADR-INDEX.md)) |
| **DEC-002** | `2026-12-17` | **Binding Executor & Git Channel:** **Antigravity Desktop Agent** remains the sole authorized Executor (do not replace with Antigravity CLI). **Git** (`C:\PROJECT\Governance`, `origin/main`) remains the official documentation and review exchange channel until ChatGPT Web connectivity (`GOV-P1-4`) and official Governance app readiness are verified (local stdio MCP Gateway `GOV-P1-3` is implemented and Owner-approved; remote connectivity is not yet verified). | [ADR-002](ADR-INDEX.md), [ADR-003](ADR-INDEX.md) |
| **DEC-003** | `2026-12-17` | **`broker-test` Preservation:** `C:\PROJECT\broker-test` remains untouched (`REMOVE_PENDING_OWNER_APPROVAL`; removal is NOT authorized). | [ADR-010](ADR-INDEX.md) |
| **DEC-004** | `2026-12-17` | **`GOV-P1-R6` MVP Architecture Approved:** Accelerate Minimal MCP Gateway + Local Evidence into `P1`; direct-launch Desktop MVP without mandatory login (`ADR-007`); prefer OpenAI Secure MCP Tunnel (`ADR-008`); 5-state Local Evidence (`ADR-009`); server-owned Task Inbox metadata (`ADR-011`); `GOV-P1-0` gates `GOV-P1-4` only. | `0e8f6f5` ([MVP Contracts](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)) |
| **DEC-005** | `2026-12-17` | **`GOV-P1-1` (`R1`–`R3`) Core Foundation Approved:** Core Local Store, Project Registry, Owner SID Bootstrap (`owner-policy.json`), and strict Task Inbox validator accepted. | `7074aee`..`2959ada` ([GOV-P1-1 Report](../../reports/p1/GOV-P1-1-CORE-FOUNDATION-REPORT.md)) |
| **DEC-006** | `2026-12-17` | **`GOV-P1-2` (`R1`–`R4`) Local Evidence Collector Approved:** 5-state provenance-tagged read-only evidence collector accepted. | `8141c95`..`36c5717` ([GOV-P1-2 Report](../../reports/p1/GOV-P1-2-LOCAL-EVIDENCE-REPORT.md)) |
| **DEC-007** | `2026-12-17` | **`GOV-P1-3` (`R1`–`R3`) Minimal MCP Gateway Approved:** Stdio MCP Gateway (8 read-only tools + `submit_task_inbox`, bounded traversal, path jail, `25s`/`30s` timeouts) accepted. | `a29a850`..`5b0e74c` ([GOV-P1-3 Report](../../reports/p1/GOV-P1-3-MCP-GATEWAY-REPORT.md)) |
| **DEC-008** | `2026-12-17` | **`GOV-CUA-INTEGRATION-01` (`R1`–`R5`) Approved:** Background-only CUA adapter (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver 0.76.7`) approved with strict fail-closed process identity, zero foreground activation, Owner approval controls blocked, and crash-safe audit recovery. | `7825121`..`04e0a5b` ([ADR-012](ADR-INDEX.md), [CUA Integration Report](../../reports/research/GOV-CUA-INTEGRATION-01-REPORT.md)) |
| **DEC-009** | `2026-12-18` | **`GOV-P2-3-PROTOTYPE-PLAN` (`R1`) Approved:** Time-boxed Strategy B Hermes sidecar prototype & Resource Admission Controller design authorized under strict isolation and explicit pivot criteria. | `b53be41`..`dbd9dc1` ([Prototype Plan](../../reports/research/GOV-P2-3-PROTOTYPE-PLAN.md)) |
| **DEC-010** | `2026-12-18` | **`GOV-P2-3` Phase A (`R1`–`R3`) Approved:** 7-category Windows Resource Telemetry, Resource Admission Controller (with provisional `[ESTIMATE]` thresholds), and Windows Job Object Runtime Supervisor accepted. | `8dbdeba`..`74f8317` ([ADR-013](ADR-INDEX.md), [Phase A Report](../../reports/research/GOV-P2-3-PHASE-A-REPORT.md)) |
| **DEC-011** | `2026-12-18` | **No Unattended Runner / P3 Automation:** Unattended background Runner and `P3`/`P4` policy automation remain **NOT AUTHORIZED**. | [ADR-014](ADR-INDEX.md), [Roadmap](../planning/ROADMAP.md) |
| **DEC-012** | `2026-12-19` | **`GOV-DOC-SYNC-01-R2` Approved:** Owner explicitly approved `GOV-DOC-SYNC-01-R2` after independent review (R2 baseline `bbfc8ec4d9195797a780e8cb2ff026679ee4f26b`, final commit `6ed33a2994b8f436a659c47e7b385fa6c7d683de`; scope: canonical documentation reconciliation and status synchronization; recorded in Git via `GOV-STATUS-SYNC-02`). | [Reconciliation Report](../../reports/GOV-DOC-SYNC-01-RECONCILIATION-REPORT.md) |
| **DEC-013** | `2026-12-19` | **`P2` Temporarily Shelved (`ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION`):** Owner temporarily shelved `P2` implementation (deferred, NOT cancelled) to prioritize completing `P1` in the authoritative Phase Plan order. Do not start `P2` implementation or download/install Hermes, native tool loop, `llama.cpp`, model weights, or other `P2` runtime components during this hold. Existing `P2` research and prototype evidence remain preserved. | [Phase Plan](../planning/PHASE-PLAN.md), [Roadmap](../planning/ROADMAP.md) |
| **DEC-014** | `2026-12-19` | **Selective Retention of Hermes Architectural Findings (Future Reference Only):** Owner accepted retaining five researched concepts as future architectural reference material for the Assistant/AI phase (after the basic app is complete): (1) agent conversation loop, (2) tool registry and dispatch, (3) context compression, (4) persistent memory concepts, and (5) skills / reusable procedural instructions. **Conditions:** Future architecture direction only — NOT authorization to integrate Hermes or implement `P2` now; Governance Core remains sole authority for policies, permissions, approvals, tasks, execution, and audit (no second independent task/policy authority); autonomous Skill creation/improvement decision is **explicitly deferred** until that phase. | [Hermes Research](../../reports/research/GOV-HERMES-INTEGRATION-RESEARCH-01.md), [Phase Plan](../planning/PHASE-PLAN.md) |
| **DEC-015** | `2026-12-19` | **`P1` Execution Priority:** Owner directed completing `P1` strictly in the existing Phase Plan order: next active task is **`GOV-P1-5` (Native Desktop Workspace MVP acceptance and independent review)**, followed by `GOV-P1-0` / `GOV-P1-4` per documented dependencies, then `P1` Exit Review (no reordering or bypassing dependencies). | [Phase Plan](../planning/PHASE-PLAN.md) |
| **DEC-016** | `2026-12-20` | **`GOV-P1-5: OWNER ACCEPTED — CLOSED`:** Owner explicitly accepted and closed **`GOV-P1-5` (Native Desktop Workspace MVP)** (`8772ebe`..`ac486384a612f7ce934dd0b115fdd6e8c9c6d0c3`, `R1`–`R11`; `11/11` xUnit, `76/76` sequential Node tests confined to controlled workspace, `R3`/`R6`/`R7` background-only CUA evidence, and `R10` independent Architect Review `PASS` based on review of committed code, report, and recorded evidence). **Scope:** Applies **exclusively to `GOV-P1-5`**; does **not** approve `GOV-P1-4`, `P1` Exit Review, or overall `P1` completion; `P2` remains `ON HOLD` (`DEC-013`). Next item in `DEC-015` order: `GOV-P1-0` (specification prepared, pending review & Owner approval). | [GOV-P1-5 Report](../../reports/p1/GOV-P1-5-NATIVE-DESKTOP-MVP-REPORT.md), [Phase Plan](../planning/PHASE-PLAN.md) |
| **DEC-017** | `2026-12-20` | **`GOV-P1-0` (`R3`) Approved for Execution Only:** Owner explicitly approved [GOV-P1-0 Task Spec (R3)](../planning/GOV-P1-0-TASK-SPEC.md) (`5a58a43b748f6beb12688143d39cfef33c887b6c`) and authorized execution of the bounded `GOV-P1-0` feasibility assessment **only** (does **not** authorize `GOV-P1-4`, tunnel creation, account changes, or `P2`). Subsequent execution (`4dd7796`) recorded deterministic outcome `UNKNOWN`, which remains pending independent Architect review and Owner acceptance. | [GOV-P1-0 Spec](../planning/GOV-P1-0-TASK-SPEC.md), [GOV-P1-0 Report](../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md) |

---

## 2. Reviewed / Implemented Items Pending Owner Decision (`PENDING OWNER APPROVAL`)

| Item ID | Current State | Baseline / Commit | Pending Owner Decision |
| :--- | :--- | :--- | :--- |
| **`GOV-P2-3` Phase B (`R1`–`R4`)** | `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL` *(P2 `ON HOLD` per `DEC-013`)* | `e781b43`..`497c232` | Accept/close Phase B prototype (mock Core bridge only; no live `llama.cpp` inference; no GGUF weights downloaded) and decide on the Pivot recommendation when `P2` resumes. |
| **`GOV-P1-0` & `GOV-P1-4`** | `GOV-P1-0 EXECUTED (OUTCOME: UNKNOWN) — PENDING REVIEW & OWNER ACCEPTANCE; GOV-P1-4 NOT VERIFIED / PENDING GOV-P1-0` | `4dd7796` | Review and accept `GOV-P1-0` feasibility report (`UNKNOWN`: `P1-0-D` `PASS`, `P1-0-A..C` unverified without Owner/admin inspection), or provide non-secret `P1-0-A..C` confirmations before authorizing `GOV-P1-4` or fallback. |
| **`GOV-PA-RESEARCH-01` Decisions** | `RESEARCH COMPLETE — PENDING OWNER DECISIONS` *(P2 `ON HOLD` per `DEC-013`)* | `0ce28de` | Approve or modify runtime, model, channel routing, and reconciled `P2` task breakdown proposals (see Section 3) when `P2` resumes. |

---

## 3. Architect / Research Recommendations (`NOT YET OWNER-APPROVED`)

> [!WARNING]
> None of the items below are binding ADRs or authorized implementation tasks. `P2` implementation is **`ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION`** (`DEC-013`), and autonomous Skill creation/improvement is explicitly **DEFERRED** (`DEC-014`).

| Rec ID | Source | Recommendation | Why Not Yet Binding |
| :--- | :--- | :--- | :--- |
| **REC-001** | [Phase B Report](../../reports/research/GOV-P2-3-PHASE-B-REPORT.md) | **Pivot from Hermes Sidecar to Minimal Governance-Native OpenAI-Compatible Tool Loop (`[ESTIMATE] ~150 LOC`):** Empirical execution triggered Pivot Criteria #1 (5 hidden import/plugin leaks), #4 (`211.8`/`215.9 MiB` > `200 MiB` budget), and #5 (`471.47 MiB` disk / high containment complexity). Reuse Phase A Resource Admission & Job Object Supervisor directly. | `PENDING OWNER APPROVAL` (Phase B reviewed PASS; pivot decision awaits Owner). |
| **REC-002** | [GOV-PA-RESEARCH-01](../../reports/research/GOV-PA-RESEARCH-01-REPORT.md) | **Primary Local Runtime & Model Target:** `llama.cpp` (`llama-server.exe` `win-cuda-12.4-x64`) with `Ollama` fallback; `Qwen/Qwen3-1.7B-GGUF` (`Q8_0` official, `Q4_K_M` low-VRAM alt, `/no_think` default), conditional `Qwen3-4B-GGUF` (`Q4_K_M`), `Qwen2.5-0.5B` smoke fallback only. | `PENDING OWNER APPROVAL` — live benchmark (`GOV-P2-7`) not yet performed; no model/runtime downloaded. |
| **REC-003** | [GOV-PA-RESEARCH-01](../../reports/research/GOV-PA-RESEARCH-01-REPORT.md) | **Channel Routing & Telegram Guard:** Deterministic `AUTO` reply-to-origin routing and `15 min` Telegram offline staleness confirmation rule. | `PENDING OWNER APPROVAL`. |
| **REC-004** | [Phase Plan](../planning/PHASE-PLAN.md) | **Reconciled `GOV-P2-1`..`P2-7` Breakdown:** Eliminates Phase A duplication from `GOV-P2-4`, separates proposed `GOV-P2-3C` (native tool loop) under `P2-3`, and keeps `P2-7` for live model/threshold calibration. | `PROPOSED — PENDING OWNER APPROVAL`. |
