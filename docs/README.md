# Governance Canonical Documentation

**Owner:** Project Owner  
**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`  
**Date:** `2026-12-25`

---

## Product (`docs/product/`)
- [Product Constitution](product/PRODUCT-CONSTITUTION.md) — Mission, multi-provider identity, and constitutional boundaries.
- [Product Requirements](product/PRODUCT-REQUIREMENTS.md) — Complete functional (`REQ-PRD-001`–`038`) and non-functional (`REQ-NFR-001`–`012`) requirements.
- [UX & UI Design Principles](product/USER-EXPERIENCE-PRINCIPLES.md) — Chat-centric minimal UI, Split View, Settings-only provider/model config, progressive disclosure.
- [Non-Goals & Deferred Features](product/NON-GOALS-AND-DEFERRED.md) — Explicit exclusions and `DEF-01` (Internal AI Assistant DEFERRED).

## Architecture (`docs/architecture/`)
- [Target Architecture](architecture/TARGET-ARCHITECTURE.md) — Complete 20-component architecture, Mermaid topology/sequence diagrams, state machines, and operating scenarios.
- [Component Boundaries & Source Replacement Policy](architecture/COMPONENT-BOUNDARIES.md) — Modular boundaries and complete source-code replacement policy.
- [Provider Integration & Runtime Adapters](architecture/PROVIDER-AND-RUNTIME-INTEGRATION.md) — `IProviderAdapter`, capability discovery, CLI/API/MCP/Custom adapters.
- [Orchestrator & Executor Contract](architecture/ORCHESTRATOR-EXECUTOR-CONTRACT.md) — Role responsibilities, authority boundaries, `TaskAssignment` & `ExecutionReport`.
- [Session & Multi-Agent Communication](architecture/SESSION-AND-MULTI-AGENT-COMMUNICATION.md) — Root/nested/forked sessions, worktree groups, Split View real-time Event Bus routing.
- [Terminal & Process Supervision](architecture/TERMINAL-AND-PROCESS-SUPERVISION.md) — ConPTY, Windows Job Objects (`KILL_ON_JOB_CLOSE`), streaming, timeout/cancel.
- [Hybrid MCP Architecture & Contract](architecture/MCP-ARCHITECTURE-AND-CONTRACT.md) — Mode A (App-backed Request Broker) vs. Mode B (Direct MCP Tool Runtime).
- [Security & Permission Model](architecture/SECURITY-AND-PERMISSION-MODEL.md) — Least privilege, Owner approval matrix, prompt-injection defense, path/command policies.
- [Data & Storage Architecture](architecture/DATA-AND-STORAGE-ARCHITECTURE.md) — SQLite WAL, atomic JSON, DPAPI secrets, Git worktrees, crash recovery.
- [Event Streaming, Evidence & Observability](architecture/EVENT-AND-EVIDENCE-SPECIFICATION.md) — Audit log contract, structured execution evidence, correlation IDs, redaction.

## Engineering (`docs/engineering/`)
- [Development Workflow](engineering/DEVELOPMENT-WORKFLOW.md) — Phase-based execution, Independent Architect review, Owner acceptance, Git discipline.
- [Testing Strategy](engineering/TESTING-STRATEGY.md) — Unit, integration, security negative matrix, UI/E2E, and isolated test workspace rules.
- [Deployment & Operations](engineering/DEPLOYMENT-AND-OPERATIONS.md) — Local-first Windows packaging/rollback, Hybrid MCP deployment modes, zero hidden billing.
- [Configuration & Secrets Management](engineering/CONFIGURATION-AND-SECRETS-MANAGEMENT.md) — Non-sensitive settings vs DPAPI (`CurrentUser`) + owner-only NTFS ACL secrets.
- [Observability & Diagnostics](engineering/OBSERVABILITY-AND-DIAGNOSTICS.md) — End-to-end `correlationId`, stage timestamps, JSONL logs, and health diagnostics.
- [Requirements Traceability Matrix](engineering/REQUIREMENTS-TRACEABILITY.md) — Full `REQ-*` → Component → Phase → Verification mapping.

## Planning (`docs/planning/`)
- [Product Roadmap](planning/ROADMAP.md) — Greenfield milestones `M0`–`M6`.
- [Phase Plan](planning/PHASE-PLAN.md) — Greenfield `Phase 0`–`Phase 6` dependency graph & `ODD` gates.
- [Architecture Decision Records](planning/ARCHITECTURE-DECISION-RECORDS.md) — `ADR-01`–`ADR-20` (`OWNER DECIDED`: `ADR-15`, `ADR-18`–`20`; `ARCHITECT DELEGATED`: `ADR-16`–`17`; `PROPOSED`: `ADR-01`–`14`).
- [Design Decisions](planning/UNRESOLVED-DESIGN-DECISIONS.md) — `ODD-01`/`02`/`03`/`04` (`OWNER DECIDED`); `ODD-07`/`08` (`ARCHITECT DELEGATED`); `ODD-05`/`06` (`PENDING OWNER DECISION`; `Electron vs. Tauri` host open).
- [Risk Register](planning/RISK-REGISTER.md) — Architectural/security risks & mitigations.
- **Phase Specifications (`docs/planning/phases/` — MCP-First Sequence):**
  - [Phase 0: Foundation, Source Replacement & Shared Contracts](planning/phases/PHASE-0-SPEC.md)
  - [Phase 1: MCP Server, Direct Runtime, Direct Validation & Broker Contract](planning/phases/PHASE-1-SPEC.md)
  - [Phase 2: Provider Integration Layer & Runtime Adapters](planning/phases/PHASE-2-SPEC.md)
  - [Phase 3: Desktop Application Shell, Workspace & Session Engine](planning/phases/PHASE-3-SPEC.md)
  - [Phase 4: Execution Gateway, Orchestrator/Executor, Terminal & Live App-Backed MCP](planning/phases/PHASE-4-SPEC.md)
  - [Phase 5: Split View & Real-Time Multi-Agent Communication](planning/phases/PHASE-5-SPEC.md)
  - [Phase 6: Security Hardening, Integration Acceptance & Release Packaging](planning/phases/PHASE-6-SPEC.md)
