# Governance Canonical Documentation

**Owner:** Project Owner  
**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Rebaseline Date:** `2026-12-25`

---

## Source-of-Truth Rules

1. **Greenfield Clean Break (`DEC-G01`):** Active documentation below defines the **Governance Multi-Provider AI Agent Workspace** from a clean baseline. Obsolete pre-greenfield Phase 1/2 specs and legacy V1/V2 artifacts are archived and do **not** constrain the target architecture.
2. **Single Source of Truth:** Each topic has one authoritative document per [Documentation Governance](operations/DOCUMENTATION-GOVERNANCE.md).
3. **Immutable Archives:** Historical records under `docs/archive/`, `docs/reset/`, and `reports/` are preserved for traceability (`ARCHIVED / LEGACY / NOT PART OF CURRENT BASELINE`).

---

## Canonical Index (Tiers 1–5)

### Tier 1 — Product (`docs/product/`)
- [Product Constitution](product/PRODUCT-CONSTITUTION.md) — Mission, multi-provider identity, and constitutional boundaries.
- [Product Requirements](product/PRODUCT-REQUIREMENTS.md) — Complete functional (`REQ-PRD-001`–`035`) and non-functional (`REQ-NFR-001`–`012`) requirements.
- [UX & UI Design Principles](product/USER-EXPERIENCE-PRINCIPLES.md) — Chat-centric minimal UI, Split View, Settings-only provider/model config, progressive disclosure.
- [Non-Goals & Deferred Features](product/NON-GOALS-AND-DEFERRED.md) — Explicit exclusions and `DEF-01` (Internal AI Assistant DEFERRED).

### Tier 2 — Architecture (`docs/architecture/`)
- [Target Architecture](architecture/TARGET-ARCHITECTURE.md) — Complete 20-component architecture, Mermaid topology/sequence diagrams, state machines, and operating scenarios.
- [Component Boundaries & Legacy Migration](architecture/COMPONENT-BOUNDARIES.md) — Modular boundaries and deprecation/rewrite plan for legacy `implementation/`.
- [Provider Integration & Runtime Adapters](architecture/PROVIDER-AND-RUNTIME-INTEGRATION.md) — `IProviderAdapter`, capability discovery, CLI/API/MCP/Custom adapters.
- [Orchestrator & Executor Contract](architecture/ORCHESTRATOR-EXECUTOR-CONTRACT.md) — Role responsibilities, authority boundaries, `TaskAssignment` & `ExecutionReport`.
- [Session & Multi-Agent Communication](architecture/SESSION-AND-MULTI-AGENT-COMMUNICATION.md) — Root/nested/forked sessions, worktree groups, Split View real-time Event Bus routing.
- [Terminal & Process Supervision](architecture/TERMINAL-AND-PROCESS-SUPERVISION.md) — ConPTY, Windows Job Objects (`KILL_ON_JOB_CLOSE`), streaming, timeout/cancel.
- [Hybrid MCP Architecture & Contract](architecture/MCP-ARCHITECTURE-AND-CONTRACT.md) — Mode A (App-backed Request Broker) vs. Mode B (Direct MCP Tool Runtime).
- [Security & Permission Model](architecture/SECURITY-AND-PERMISSION-MODEL.md) — Least privilege, Owner approval matrix, prompt-injection defense, path/command policies.
- [Data & Storage Architecture](architecture/DATA-AND-STORAGE-ARCHITECTURE.md) — SQLite WAL, atomic JSON, DPAPI secrets, Git worktrees, crash recovery.
- [Event Streaming, Evidence & Observability](architecture/EVENT-AND-EVIDENCE-SPECIFICATION.md) — Audit log contract, structured execution evidence, correlation IDs, redaction.

### Tier 3 — Decisions (`docs/decisions/`)
- [ADR Index](decisions/ADR-INDEX.md) — Greenfield Architecture Decision Records (`ADR-G01`–`ADR-G12`).
- [Decision Log & Unresolved Design Decisions](decisions/DECISION-LOG.md) — `DEC-G01` + Owner decision gates (`ODD-01`–`ODD-06`).

### Tier 4 — Operations (`docs/operations/`)
- [Development Workflow](operations/DEVELOPMENT-WORKFLOW.md) | [Documentation Governance](operations/DOCUMENTATION-GOVERNANCE.md) | [Operating Rules](operations/OPERATING-RULES.md)
- [Agent Execution Policy](operations/AGENT-EXECUTION-POLICY.md) | [MCP Access Policy](operations/MCP-ACCESS-POLICY.md) | [Task Contract](operations/TASK-CONTRACT.md) | [Project Lifecycle](operations/PROJECT-LIFECYCLE.md)
- [Development & Testing Strategy](operations/DEVELOPMENT-AND-TESTING-STRATEGY.md) | [Deployment & Operations Strategy](operations/DEPLOYMENT-AND-OPERATIONS-STRATEGY.md)

### Tier 5 — Planning (`docs/planning/`)
- [Product Roadmap](planning/ROADMAP.md) — Strategic milestones `M0`–`M6`.
- [Phase Plan](planning/PHASE-PLAN.md) — Greenfield `Phase 0`–`Phase 6` dependency graph & `ODD` gates.
- [Requirements Traceability Matrix](planning/REQUIREMENTS-TRACEABILITY-MATRIX.md) — Full `REQ-*` → Component → Phase → Verification mapping.
- [Risk Register](planning/RISK-REGISTER.md) — Key architectural/security risks & mitigations.
- **Phase Specifications (`docs/planning/phases/`):**
  - [Phase 0: Foundation, Core Runtime & Security Baseline](planning/phases/PHASE-0-SPEC.md)
  - [Phase 1: Provider Integration Layer & Runtime Adapters](planning/phases/PHASE-1-SPEC.md)
  - [Phase 2: Desktop Application Shell, Workspace & Session Engine](planning/phases/PHASE-2-SPEC.md)
  - [Phase 3: Orchestrator, Executor & Terminal Supervision](planning/phases/PHASE-3-SPEC.md)
  - [Phase 4: Split View & Real-Time Multi-Agent Communication](planning/phases/PHASE-4-SPEC.md)
  - [Phase 5: Hybrid MCP Integration (Mode B Direct + Mode A App-Backed)](planning/phases/PHASE-5-SPEC.md)
  - [Phase 6: Security Hardening, Integration Acceptance & Release Packaging](planning/phases/PHASE-6-SPEC.md)

---

## Historical Archives (`ARCHIVED / LEGACY / NOT PART OF CURRENT BASELINE`)
- [Pre-Greenfield V2 Specs Archive](archive/legacy-v2-pre-greenfield/README.md)
- [Superseded Alphabetic Phase Specs Archive](archive/superseded-phase-specs/README.md)
- [Legacy V1 Docs Archive](archive/legacy-v1/README.md)
- [Reset Archaeology Inventories](reset/PROJECT-INVENTORY.md)
