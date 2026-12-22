# Roadmap

**Owner:** Project Owner  
**Purpose:** Single authoritative strategic roadmap for Governance, prioritizing the MVP vertical slice (`P1`) and subsequent Local Personal Assistant & platform evolution (`P2`–`P4`).  
**Status:** `AUTHORITATIVE — PHASE 1 ACTIVE (GOV-P1-0 ACCEPTED VIA DEC-020; GOV-P1-4 PROPOSED) / PHASE 2 ON HOLD (DEC-013)`  
**Last Updated:** `2026-12-23`

> [!NOTE]
> **Operating Model (`DEC-019`, `DEC-020`, `ADR-016`, `ADR-019`):** Governance executes under **Phase-Based Autonomous Execution** ([Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md)) with **numeric-only Major Phases** (`Phase 1`, `Phase 2`, `Phase 3`, `Phase 4`). Consolidated Phase specifications under `docs/planning/phases/` (`PHASE-1-SPEC.md`, `PHASE-2-SPEC.md`) and [Future Implementation Backlog](FUTURE-IMPLEMENTATION-BACKLOG.md) are **not authorized** until explicitly approved by the Owner.

---

| Phase | Name | Goal | Status |
|---|---|---|---|
| **Phase 0** | **Reset, Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`)** | Inventory repo/runtime (`b111a67`..`dc78c64`), reconstruct canonical `docs/`, freeze legacy `implementation/`, archive legacy docs/reports, establish `.gitignore` | `OWNER APPROVED & CLOSED` |
| **Phase 1** | **Core & Desktop MVP Completion** | Accepted foundation: Project Registry & Task Inbox (`GOV-P1-1`), Local Evidence (`GOV-P1-2`), stdio MCP (`GOV-P1-3`), background-only CUA (`GOV-CUA-INTEGRATION-01`), .NET 10 WPF Desktop MVP (`GOV-P1-5`), & `GOV-P1-0` (`DEC-020`). Remaining scope: `GOV-P1-4` standard HTTPS custom MCP, security/E2E verification & `P1` Exit ([PHASE-1-SPEC.md](phases/PHASE-1-SPEC.md)) | `ACTIVE (P1-1..3, CUA, P1-5, & P1-0 OWNER ACCEPTED; GOV-P1-4 & P1 EXIT PROPOSED — NOT AUTHORIZED)` |
| **Phase 2** | **Desktop Hardening & Assistant Runtime** | Consolidates `GOV-P1-5-FAST-STARTUP` (`R6`), Assistant Core (`GOV-P2-1`), `Command Contract v1` (`P2-2`), on-demand local runtime (`P2-3`), Resource Admission (`P2-4`), Desktop Chat UI (`P2-5`), Telegram (`P2-6`), live calibration (`P2-7`), & runtime `Orchestrator + Executor` (`ADR-017`) ([PHASE-2-SPEC.md](phases/PHASE-2-SPEC.md)) | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` *(deferred per `DEC-013`, not cancelled; `Phase A` `74f8317` `OWNER APPROVED`; `Phase B` `497c232` `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`; selective Hermes concepts retained as future reference only per `DEC-014`)* |
| **Phase 3** | **Resource, Token, Context, Quota & Cost Intelligence** | Usage aggregation, context-pressure alerts, quota/cost dashboards (depends on consolidated `Phase 2`) | `PLANNED — NOT AUTHORIZED` |
| **Phase 4** | **Policy Automation** | Policy-gated automation, Owner approval rules, optional wakeup-only Browser Extension (unattended Runner/automation prohibited per `DEC-011` / `ADR-014`) | `PLANNED — NOT AUTHORIZED` |

> [!NOTE]
> `C:\PROJECT\broker-test` remains untouched (`REMOVE_PENDING_OWNER_APPROVAL`; removal is **not** authorized). Unattended background Runner and `P3`/`P4` automation remain **not** authorized (`ADR-014`). Detailed task dependencies, nested research/prototype plans, and exit criteria live in [Phase Plan](PHASE-PLAN.md). Pre-reset `P0–P5` docs are archived under [docs/archive/legacy-v1/](../archive/legacy-v1/README.md).
