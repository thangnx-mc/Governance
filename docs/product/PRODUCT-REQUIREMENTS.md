# Product Requirements

**Owner:** Project Owner  
**Purpose:** Canonical functional and non-functional requirements split cleanly between `P1` MVP Scope and Post-MVP Scope.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-23`

---

## 1. MVP Scope (`P1` — Immediate Priority)
- **MVP-01 Direct-Launch & Fast Desktop Workspace:** Governance is a single-user, personal desktop application. It MUST open directly into its usable main Workspace shell without requiring a Governance-specific account, login, default lock/unlock screen, or startup machine scan. Essential local Workspace state loads asynchronously; nonessential modules initialize lazily when opened or needed; Assistant/model runtime starts only when the Owner explicitly uses or enables it; and resource admission checks run strictly before resource-intensive AI/model launches (never as an application-startup gate). Do not introduce another account system or startup authentication workflow.
- **MVP-02 Project Registry:** Register projects by canonical absolute path without duplicating or moving source trees.
- **MVP-03 Docs, Kanban & Activity:** Basic document navigation, project context view, task list / simple Kanban status view, execution status, and recent activity.
- **MVP-04 Minimal MCP Gateway:** Standard-compatible HTTPS custom MCP (`Streamable HTTP /mcp` exposed via Cloudflare, Tailscale, or equivalent under Governance Core auth, independent of ChatGPT subscription tier per `ADR-018` / `DEC-020`; `GOV-P1-4` `PROPOSED — NOT AUTHORIZED`), alongside local stdio MCP (`mcp-stdio-server`, `GOV-P1-3` `OWNER APPROVED`) and optional `openai/tunnel-client`; exposes 8 read-only tools (registry, docs, approved source, tasks, reports, local evidence) and 1 write-only `submit_task_inbox` tool with strict schema validation.
- **MVP-05 Local Evidence Layer:** Explicit provenance-tracked collection distinguishing `PRESENT`, `ABSENT`, `UNKNOWN`, `STALE`, and `ERROR`.
- **MVP-06 Binding Executor:** Antigravity Desktop Agent remains the sole authorized development Executor, operating under the Phase-Based Orchestrator + Executor workflow ([Development Workflow](../operations/DEVELOPMENT-WORKFLOW.md)).

## 2. Post-MVP Scope (`P2`–`P4` — Proposed / Not Yet Authorized)
- **Proposed `P2` Local Personal Assistant (`PENDING OWNER APPROVAL`):** Built-in Governance Desktop Chat UI and optional Telegram long-polling channel backed by a shared canonical Conversation Store, on-demand local LLM runtime (`0 MB` active model/runtime allocation when disabled), Resource Admission Controller, and strict `Command Contract v1` against Governance Core (reusing `GOV-P2-3` Phase A telemetry/supervision).
- **Multi-Provider & Runtime `Orchestrator + Executor` Architecture (`ADR-017`):** Multi-provider AI conversations and configurable multi-agent role orchestration (`Orchestrator` + `Executor`, alongside `Planner`, `Researcher`, `Reviewer`, `Tester`, `Auditor`) under Governance Core as the sole authoritative control plane (Core owns task lifecycle, authorization, approvals, execution policy, evidence, and audit; `Orchestrator` and `Executor` cannot independently grant permissions or bypass Core; model/provider/agent implementations remain replaceable).
- Token, context, quota, and cost monitoring dashboards (`P3`, not authorized).
- Policy-based scheduler automation and optional wakeup-only Browser Extension (`P4`, not authorized).

## 3. Non-Functional Requirements
- **NFR-01 Single Canonical Root:** Governance source, docs, tasks, and managed records live under `C:\PROJECT\Governance`.
- **NFR-02 Secret Hygiene:** Zero plaintext secrets, DPAPI blobs, runtime locks, or caches committed to Git.
- **NFR-03 Transition Safety:** Frozen legacy v1 (`implementation/`) and `%LOCALAPPDATA%\Governance` production runtime remain untouched until replaced by an accepted release.
- **NFR-04 Startup Performance & Module Isolation:** Main window appearance MUST NOT wait for AI model loading/inference runtime, MCP Gateway connection, Telegram connection, resource telemetry/hardware scanning, external network calls, or project-wide indexing/full document scanning. Use asynchronous I/O, lazy module initialization, and background work; distinguish process/window launch, first usable Workspace readiness, Dashboard data readiness, individual module readiness, module RPC failure/timeout, and process exit vs. observation timeout; and ensure any unavailable module surfaces its status without blocking unrelated Workspace functions or being treated as proof that the entire application failed to launch.
