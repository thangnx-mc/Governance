# Roadmap

**Owner:** Project Owner  
**Purpose:** Single authoritative strategic roadmap for Governance, prioritizing the MVP vertical slice (`P1`: Desktop Workspace + Minimal MCP Gateway + Local Evidence).  
**Status:** `AUTHORITATIVE — P1 ACTIVE`  
**Last Updated:** `2026-12-17`

---

| Phase | Name | Goal | Status |
|---|---|---|---|
| **P0 / P0-C1** | **Reset, Complete Workspace Audit & Canonical Docs (`GOV-RESET-P0`, `GOV-RESET-P0-C1/R1/R2`)** | Inventory repo/runtime (`b111a67`..`dc78c64`), reconstruct canonical `docs/`, freeze legacy `implementation/`, archive legacy docs/reports, establish `.gitignore` | `APPROVED & CLOSED` |
| **P1** | **MVP Architecture & Vertical Slice (Desktop MVP + Minimal MCP Gateway + Local Evidence)** | Direct-launch Desktop MVP, Project Registry, Task Inbox (server-derived `submissionSource`/`approvedPrincipal`, Configured Owner SID approval), Local Evidence (`OBSERVED`/`NOT_OBSERVED`/`UNKNOWN`/`STALE`/`ERROR`), stdio MCP Gateway + OpenAI Secure MCP Tunnel (preferred; `GOV-P1-0` gates `GOV-P1-4` ChatGPT Web E2E only, not local Core/Registry/Inbox/Evidence/Gateway/Desktop MVP) or HTTPS fallback | `ACTIVE (GOV-P1-R5 ARCHITECTURE)` |
| **P2** | **Multi-Provider AI Workspace & Role Orchestration** | Multi-provider conversations, configurable roles (`Orchestrator`, `Planner`, `Researcher`, `Executor`, `Reviewer`, `Tester`, `Auditor`), CLI/Desktop adapters | `PLANNED` |
| **P3** | **Token, Context, Quota & Cost Telemetry** | Usage aggregation, context-pressure alerts, quota/cost dashboards | `PLANNED` |
| **P4** | **Policy Automation & Optional Notification Extension** | Policy-gated automation, Owner approval rules, optional wakeup-only Browser Extension | `PLANNED` |

> [!NOTE]
> `C:\PROJECT\broker-test` remains untouched (`REMOVE_PENDING_OWNER_APPROVAL`; removal is **not** authorized). Pre-reset `P0–P5` docs are archived under [docs/archive/legacy-v1/](../archive/legacy-v1/README.md).
