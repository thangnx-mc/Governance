# Product Requirements

**Owner:** Project Owner  
**Purpose:** Canonical functional and non-functional requirements split cleanly between `P1` MVP Scope and Post-MVP Scope.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-19`

---

## 1. MVP Scope (`P1` — Immediate Priority)
- **MVP-01 Direct-Launch Desktop Workspace:** Launch directly into the Governance Desktop application without a mandatory login or default unlock screen (optional app lock may be added later as an Owner-controlled setting).
- **MVP-02 Project Registry:** Register projects by canonical absolute path without duplicating or moving source trees.
- **MVP-03 Docs, Kanban & Activity:** Basic document navigation, project context view, task list / simple Kanban status view, execution status, and recent activity.
- **MVP-04 Minimal MCP Gateway:** Primary stdio MCP (`mcp-stdio-server`) spawned by `openai/tunnel-client` (`run --mcp.command`), with Streamable HTTP `/mcp` + OAuth 2.1 + PKCE as conditional fallback only; exposes 8 read-only tools (registry, docs, approved source, tasks, reports, local evidence) and 1 write-only `submit_task_inbox` tool with strict schema validation.
- **MVP-05 Local Evidence Layer:** Explicit provenance-tracked collection distinguishing `PRESENT`, `ABSENT`, `UNKNOWN`, `STALE`, and `ERROR`.
- **MVP-06 Binding Executor:** Antigravity Desktop Agent remains the sole Executor.

## 2. Post-MVP Scope (`P2`–`P4` — Proposed / Not Yet Authorized)
- **Proposed `P2` Local Personal Assistant (`PENDING OWNER APPROVAL`):** Built-in Governance Desktop Chat UI and optional Telegram long-polling channel backed by a shared canonical Conversation Store, on-demand local LLM runtime (`0 MB` active model/runtime allocation when disabled), Resource Admission Controller, and strict `Command Contract v1` against Governance Core (reusing `GOV-P2-3` Phase A telemetry/supervision).
- Multi-provider AI conversations and configurable multi-agent role orchestration (`Orchestrator`, `Planner`, `Researcher`, `Executor`, `Reviewer`, `Tester`, `Auditor`) (`P2` broader vision).
- Token, context, quota, and cost monitoring dashboards (`P3`, not authorized).
- Policy-based scheduler automation and optional wakeup-only Browser Extension (`P4`, not authorized).

## 3. Non-Functional Requirements
- **NFR-01 Single Canonical Root:** Governance source, docs, tasks, and managed records live under `C:\PROJECT\Governance`.
- **NFR-02 Secret Hygiene:** Zero plaintext secrets, DPAPI blobs, runtime locks, or caches committed to Git.
- **NFR-03 Transition Safety:** Frozen legacy v1 (`implementation/`) and `%LOCALAPPDATA%\Governance` production runtime remain untouched until replaced by an accepted release.
