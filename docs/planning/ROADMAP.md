# Roadmap

**Owner:** Project Owner  
**Purpose:** Single authoritative strategic roadmap for Governance, prioritizing the MVP vertical slice (`P1`) and subsequent Local Personal Assistant & platform evolution (`P2`–`P4`).  
**Status:** `AUTHORITATIVE — P1 ACTIVE (GOV-P1-0 EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE) / P2 ON HOLD`  
**Last Updated:** `2026-12-22`

> [!NOTE]
> **Operating Model (`DEC-019`, `ADR-016`):** Governance executes under **Phase-Based Autonomous Execution** ([Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md)): major Phases are the primary unit of Owner approval and independent review, with Orchestrator + Executor managing internal tasks and pushing consolidated Phase results to `origin/main` only at Phase completion. `GOV-PROCESS-REFORM-01` (`8cc2484005ff97ad827f9deba0c186d389258b99`) and `GOV-PHASE-PLAN-RESTRUCTURE-01` deliverables are **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`**. Consolidated Phase specifications under `docs/planning/phases/` and [Future Implementation Backlog](FUTURE-IMPLEMENTATION-BACKLOG.md) are **not authorized** until explicitly approved.

---

| Phase | Name | Goal | Status |
|---|---|---|---|
| **P0 / P0-C1** | **Reset, Complete Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`)** | Inventory repo/runtime (`b111a67`..`dc78c64`), reconstruct canonical `docs/`, freeze legacy `implementation/`, archive legacy docs/reports, establish `.gitignore` | `OWNER APPROVED & CLOSED` |
| **P1 / PHASE-P1-CLOSE** | **MVP Architecture & Vertical Slice** | Core (`P1-1`), Evidence (`P1-2`), stdio MCP (`P1-3`), CUA (`GOV-CUA-INTEGRATION-01`), Desktop MVP (`P1-5`); remaining closure: `GOV-P1-0` resolution, `GOV-P1-4` E2E, & `P1` Exit ([PHASE-P1-CLOSE-SPEC.md](phases/PHASE-P1-CLOSE-SPEC.md)) | `ACTIVE (P1-1..3, CUA, & P1-5 OWNER ACCEPTED & CLOSED; P1-0 EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE; PHASE-P1-CLOSE PROPOSED — NOT AUTHORIZED)` |
| **PHASE-P1B** | **Desktop Direct-Launch Fast Startup & Lazy Workspace** | Lazy module init, separated monotonic/diagnostic instrumentation & CUA UIA verification ([PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md](phases/PHASE-P1B-DESKTOP-FAST-STARTUP-SPEC.md)) | `PROPOSED — NOT AUTHORIZED` *(Independently gated from `PHASE-P1-CLOSE`; depends on accepted `GOV-P1-5` + Owner timeout/threshold decisions, not on `P1-0`/`P1-4`; displayed order is proposed sequence only)* |
| **P2 (P2A / P2B / P2C)** | **Local Personal Assistant, Resource Admission, Channels & Runtime `Orchestrator + Executor`** | `PHASE-P2A` (Core, `Command Contract v1`, runtime, Resource Admission), `PHASE-P2B` (Desktop Chat UI, Telegram, live calibration), `PHASE-P2C` (Runtime `Orchestrator + Executor` under Core control plane `ADR-017`) | `P2A & P2B: ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` (`DEC-013`, not cancelled; `Phase A` `74f8317` `OWNER APPROVED`; `Phase B` `497c232` `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`; selective Hermes concepts retained as future reference only per `DEC-014`); `P2C: PROPOSED — NOT AUTHORIZED` |
| **P3** | **Token, Context, Quota & Cost Telemetry** | Usage aggregation, context-pressure alerts, quota/cost dashboards | `PLANNED — NOT AUTHORIZED` |
| **P4** | **Policy Automation & Optional Notification Extension** | Policy-gated automation, Owner approval rules, optional wakeup-only Browser Extension | `PLANNED — NOT AUTHORIZED` |

> [!NOTE]
> `C:\PROJECT\broker-test` remains untouched (`REMOVE_PENDING_OWNER_APPROVAL`; removal is **not** authorized). Unattended background Runner and `P3`/`P4` automation remain **not** authorized (`ADR-014`). Detailed task dependencies, nested research/prototype plans, and exit criteria live in [Phase Plan](PHASE-PLAN.md). Pre-reset `P0–P5` docs are archived under [docs/archive/legacy-v1/](../archive/legacy-v1/README.md).
