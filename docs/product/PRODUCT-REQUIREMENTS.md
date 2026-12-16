# Product Requirements

**Owner:** Project Owner  
**Purpose:** Canonical functional and non-functional requirements for the Governance Personal AI Operations Platform (target state; not yet implemented).  
**Status:** `AUTHORITATIVE — TARGET SPECIFICATION`  
**Last Updated:** `2026-12-17`

---

## 1. Functional Requirements
- **FR-01 Multi-Provider AI Workspace:** Unified local conversations supporting multiple AI providers with explicit model/provider selection.
- **FR-02 Configurable Agent Roles:** Support for `Orchestrator`, `Planner`, `Researcher`, `Executor`, `Reviewer`, `Tester`, and `Auditor` roles with role-scoped instructions and tool boundaries.
- **FR-03 Multi-Agent Orchestration & CLI/Desktop Integration:** Coordinate local CLI and Desktop agents (with Antigravity Desktop Agent remaining the binding Executor for Governance itself until official basic release).
- **FR-04 Project Knowledge & Lifecycle Store:** Manage project context, requirements, architecture, plans, decisions, and audit trails under `C:\PROJECT\Governance`.
- **FR-05 Structured Task Intake & Validation:** Validate incoming tasks against [Task Contract](../operations/TASK-CONTRACT.md) (project, phase, scope, dependencies, deliverables, acceptance criteria).
- **FR-06 Controlled MCP Gateway:** Provide read-only project access and write-only Task Inbox access for ChatGPT Web (see [MCP Access Policy](../operations/MCP-ACCESS-POLICY.md)).
- **FR-07 Execution Monitoring & Controls:** Live visibility into active agent runs with Owner start, pause, stop, and approval controls.
- **FR-08 Token, Context, Quota & Cost Monitoring:** Track usage, context pressure, quotas, and estimated cost per provider/session.
- **FR-09 Policy-Based Automation & Approvals:** Enforce Owner-defined policies with explicit approval gates for high-impact operations.
- **FR-10 Optional Notification/Wakeup Extension:** Future lightweight Browser Extension strictly for notifications/wakeup, never core orchestration.

## 2. Non-Functional Requirements
- **NFR-01 Single Canonical Root:** All project source, docs, tasks, and managed local data live under `C:\PROJECT\Governance`.
- **NFR-02 Secret Hygiene:** Zero plaintext secrets, DPAPI blobs, runtime locks, or caches committed to Git.
- **NFR-03 Transition Safety:** Frozen legacy v1 (`implementation/`) remains intact until replaced by an accepted release.
