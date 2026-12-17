# Roadmap

**Owner:** Project Owner  
**Purpose:** Single authoritative strategic roadmap for Governance, prioritizing the MVP vertical slice (`P1`: Desktop Workspace + Minimal MCP Gateway + Local Evidence).  
**Status:** `AUTHORITATIVE — P1 ACTIVE`  
**Last Updated:** `2026-12-17`

---

| Phase | Name | Goal | Status |
|---|---|---|---|
| **P0 / P0-C1** | **Reset, Complete Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`)** | Inventory repo/runtime (`b111a67`..`dc78c64`), reconstruct canonical `docs/`, freeze legacy `implementation/`, archive legacy docs/reports, establish `.gitignore` | `APPROVED & CLOSED` |
| **P1** | **MVP Architecture & Vertical Slice (Desktop MVP + Minimal MCP Gateway + Local Evidence)** | Direct-launch .NET 10 WPF Desktop MVP (`GOV-P1-5`), background-only CUA test adapter (`GOV-CUA-INTEGRATION-01`), Project Registry & Task Inbox (`GOV-P1-1`), Local Evidence (`PRESENT`/`ABSENT`/`UNKNOWN`/`STALE`/`ERROR`, `GOV-P1-2`), stdio MCP Gateway (`GOV-P1-3`) + OpenAI Secure MCP Tunnel (`GOV-P1-0`/`GOV-P1-4`) | `ACTIVE (GOV-P1-R6 APPROVED)` |
| **P2** | **Multi-Provider AI Workspace & Role Orchestration** | Multi-provider conversations, configurable roles (`Orchestrator`, `Planner`, `Researcher`, `Executor`, `Reviewer`, `Tester`, `Auditor`), CLI/Desktop adapters | `PLANNED` |
| **P3** | **Token, Context, Quota & Cost Telemetry** | Usage aggregation, context-pressure alerts, quota/cost dashboards | `PLANNED` |
| **P4** | **Policy Automation & Optional Notification Extension** | Policy-gated automation, Owner approval rules, optional wakeup-only Browser Extension | `PLANNED` |

> [!NOTE]
> `C:\PROJECT\broker-test` remains untouched (`REMOVE_PENDING_OWNER_APPROVAL`; removal is **not** authorized). Pre-reset `P0–P5` docs are archived under [docs/archive/legacy-v1/](../archive/legacy-v1/README.md).
