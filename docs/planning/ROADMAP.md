# Roadmap

**Owner:** Project Owner  
**Purpose:** Single authoritative strategic roadmap for Governance, prioritizing the MVP vertical slice (`P1`) and subsequent Local Personal Assistant & platform evolution (`P2`–`P4`).  
**Status:** `AUTHORITATIVE — P1 ACTIVE (GOV-P1-0 EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE) / P2 ON HOLD`  
**Last Updated:** `2026-12-22`

> [!NOTE]
> **Operating Model (`DEC-019`, `ADR-016`):** Governance executes under **Phase-Based Autonomous Execution** ([Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md)): major Phases are the primary unit of Owner approval and independent review, with Orchestrator + Executor managing internal tasks and pushing consolidated Phase results to `origin/main` only at Phase completion. Proposed backlog items live in [Future Implementation Backlog](FUTURE-IMPLEMENTATION-BACKLOG.md) and are not authorized until explicitly approved.

---

| Phase | Name | Goal | Status |
|---|---|---|---|
| **P0 / P0-C1** | **Reset, Complete Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`)** | Inventory repo/runtime (`b111a67`..`dc78c64`), reconstruct canonical `docs/`, freeze legacy `implementation/`, archive legacy docs/reports, establish `.gitignore` | `OWNER APPROVED & CLOSED` |
| **P1** | **MVP Architecture & Vertical Slice (Desktop MVP + Minimal MCP Gateway + Local Evidence)** | Project Registry & Task Inbox (`GOV-P1-1`), Local Evidence (`GOV-P1-2`), stdio MCP Gateway (`GOV-P1-3`), background-only CUA adapter (`GOV-CUA-INTEGRATION-01`), .NET 10 WPF Desktop MVP (`GOV-P1-5`), & ChatGPT Web Tunnel (`GOV-P1-0`/`GOV-P1-4`) | `ACTIVE (P1-1..3, CUA, & P1-5 OWNER ACCEPTED & CLOSED; P1-0 EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE; P1-4 & P1 EXIT REVIEW PENDING; P1-5-FAST-STARTUP PROPOSED POST-ACCEPTANCE ENHANCEMENT PENDING AUTHORIZATION)` |
| **P2** | **Local Personal Assistant, Resource Admission & Multi-Channel Control** | Assistant Core & Conversation Store (`P2-1`), `Command Contract v1` (`P2-2`), local `llama-server.exe` CUDA 12.4 adapter & tool loop (`P2-3`), Resource Admission integration & safe unload (`P2-4`), Desktop Chat UI (`P2-5`), Telegram long-polling (`P2-6`), live benchmark calibration (`P2-7`), and future multi-provider/role orchestration | `ON HOLD — NOT AUTHORIZED FOR IMPLEMENTATION` *(deferred per `DEC-013`, not cancelled; `Phase A` `74f8317` `OWNER APPROVED`; `Phase B` `497c232` `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`; selective Hermes concepts retained as future reference only per `DEC-014`)* |
| **P3** | **Token, Context, Quota & Cost Telemetry** | Usage aggregation, context-pressure alerts, quota/cost dashboards | `PLANNED — NOT AUTHORIZED` |
| **P4** | **Policy Automation & Optional Notification Extension** | Policy-gated automation, Owner approval rules, optional wakeup-only Browser Extension | `PLANNED — NOT AUTHORIZED` |

> [!NOTE]
> `C:\PROJECT\broker-test` remains untouched (`REMOVE_PENDING_OWNER_APPROVAL`; removal is **not** authorized). Unattended background Runner and `P3`/`P4` automation remain **not** authorized (`ADR-014`). Detailed task dependencies, nested research/prototype plans, and exit criteria live in [Phase Plan](PHASE-PLAN.md). Pre-reset `P0–P5` docs are archived under [docs/archive/legacy-v1/](../archive/legacy-v1/README.md).
