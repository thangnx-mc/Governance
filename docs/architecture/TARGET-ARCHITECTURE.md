# Target Architecture

**Owner:** Project Owner  
**Purpose:** High-level target architecture for the Governance Personal AI Operations Platform (`[PROPOSED / NOT YET IMPLEMENTED]`).  
**Status:** `AUTHORITATIVE — TARGET ARCHITECTURE`  
**Last Updated:** `2026-12-17`

---

> [!IMPORTANT]
> This document describes the **target platform architecture**. It is **not** implemented yet. The current runnable system is the frozen v1 architecture documented in [Legacy Architecture Map](../reset/LEGACY-ARCHITECTURE-MAP.md).

## 1. Platform Layers

```text
+-------------------------------------------------------------------+
| Native Desktop Workspace (Windows)                                |
|  - Multi-provider conversations, Kanban/Phase view, Approvals     |
|  - Execution monitor, Token/Context/Quota/Cost telemetry          |
+---------------------------------+---------------------------------+
                                  | Authenticated Local IPC / API
+---------------------------------v---------------------------------+
| Governance Core & Orchestration Plane                             |
|  - Project & Task Store (requirements, plans, contracts, ADRs)    |
|  - Role & Policy Engine (Orchestrator/Planner/Executor/Reviewer)  |
|  - Agent Runtime Adapters (Antigravity Desktop, CLI/Desktop)      |
|  - Usage & Quota Aggregator                                       |
+----------------+---------------------------------+----------------+
                 |                                 |
+----------------v----------------+   +------------v----------------+
| MCP Gateway (Loopback / Auth)   |   | Optional Notification Bridge|
|  - Read-only Project/Docs/Tasks |   |  - Browser Extension        |
|  - Write-only Task Inbox        |   |    (wakeup/notify only)     |
+---------------------------------+   +-----------------------------+
```

## 2. Migration Boundary
- Legacy v1 (`implementation/`) is **frozen** and remains isolated from new platform modules until a dedicated implementation plan is approved by the Owner.
- Useful low-level primitives (e.g., DPAPI credential protection, Windows process identity verification) may be selectively reused after explicit design review.
