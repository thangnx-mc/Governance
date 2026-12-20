# Governance Canonical Documentation

**Owner:** Project Owner  
**Purpose:** Authoritative documentation index and source-of-truth rules for the Governance Personal AI Operations Platform.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-20`

---

## Source-of-Truth Rules

1. **Single Source of Truth:** Each topic has one authoritative document below. Do not duplicate requirements, architecture, or roadmaps across multiple files.
2. **Git Exchange Channel:** Until `GOV-P1-4` (ChatGPT Web MCP connectivity) and official app readiness are verified, **Git** is the official documentation and review exchange channel between Owner, ChatGPT Architect/Planner/Reviewer, and Antigravity Desktop Agent. Chat messages are not authoritative project state.
3. **Update In Place:** Living documents are updated in place when Owner decisions change. Historical pre-reset docs live under [docs/archive/legacy-v1/](archive/legacy-v1/README.md) and are **not authoritative**.

---

## Canonical Index

### Product
- [Product Constitution](product/PRODUCT-CONSTITUTION.md) — Mission, identity, and non-negotiable product boundaries.
- [Product Requirements](product/PRODUCT-REQUIREMENTS.md) — Functional and non-functional requirements for the target platform.
- [User Experience Principles](product/USER-EXPERIENCE-PRINCIPLES.md) — Consumer-grade UX standards and control principles.

### Architecture
- [Target Architecture](architecture/TARGET-ARCHITECTURE.md) — High-level platform topology and component responsibilities.
- [MVP Contracts & Connectivity](architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) — `P1` schemas, MCP Gateway allowlist, Local Evidence provenance, and ChatGPT Web connectivity.
- [Component Boundaries](architecture/COMPONENT-BOUNDARIES.md) — Strict isolation between UI, orchestration, MCP Gateway, providers, and frozen legacy v1.
- [Data and Storage Architecture](architecture/DATA-AND-STORAGE-ARCHITECTURE.md) — Local-first persistence, project records, secrets, and ignore boundaries.
- [Security and Permission Model](architecture/SECURITY-AND-PERMISSION-MODEL.md) — Loopback isolation, DPAPI, policy-gated automation, and least privilege.

### Operations
- [Operating Rules](operations/OPERATING-RULES.md) — Binding rules for Owner, Architect/Reviewer, and Executor.
- [Agent Execution Policy](operations/AGENT-EXECUTION-POLICY.md) — Binding Antigravity Desktop Agent executor rule and role separation.
- [MCP Access Policy](operations/MCP-ACCESS-POLICY.md) — Current Git-only boundary and target ChatGPT Web MCP Gateway permissions.
- [Task Contract](operations/TASK-CONTRACT.md) — Mandatory fields, scope discipline, and acceptance criteria for every task.
- [Project Lifecycle](operations/PROJECT-LIFECYCLE.md) — Kanban task flow, Scrum-style phases, and Owner change impact analysis.

### Planning & Decisions
- [Roadmap](planning/ROADMAP.md) — Long-term strategic phases from Reset (`P0`) to Personal AI Operations Platform.
- [Phase Plan](planning/PHASE-PLAN.md) — Current phase breakdown, entry/exit criteria, dependencies, and traceable nested-plan hierarchy.
- [GOV-P1-0 Feasibility Task Specification](planning/GOV-P1-0-TASK-SPEC.md) — Bounded pre-implementation ChatGPT/Platform Org feasibility gate specification (`R3 OWNER APPROVED — EXECUTION AUTHORIZED`, `DEC-017`; feasibility check only, does not authorize `GOV-P1-4`).
- [GOV-P1-5 Fast Startup Specification](planning/GOV-P1-5-FAST-STARTUP-SPEC.md) — Bounded Direct Launch & Fast Workspace implementation & benchmark specification (`PROPOSED — PENDING REVIEW & OWNER AUTHORIZATION`, `DEC-018`).
- [ADR Index](decisions/ADR-INDEX.md) — Index of binding Architecture Decision Records (`ADR-001`–`ADR-015`).
- [Decision Log](decisions/DECISION-LOG.md) — Chronological Owner-approved decisions (`DEC-001`–`DEC-018`), pending items, and unapproved Architect recommendations.

### Reset & Legacy Reference (`GOV-RESET-P0` / `GOV-RESET-P0-C1`)
- [Complete Workspace Inventory](reset/COMPLETE-WORKSPACE-INVENTORY.md) & [WORKSPACE-INVENTORY.json](reset/WORKSPACE-INVENTORY.json) — Full file/folder classification manifest (`C:\PROJECT\Governance`, `broker-test`, `%LOCALAPPDATA%\Governance`).
- [Project Inventory](reset/PROJECT-INVENTORY.md) — High-level archaeology inventory.
- [Legacy Architecture Map](reset/LEGACY-ARCHITECTURE-MAP.md) — Frozen v1 runtime/source map and test commands.
- [Repository Cleanup Plan](reset/REPOSITORY-CLEANUP-PLAN.md) — Auditable cleanup actions, intentionally skipped items, and rollback plan.

### Research, Environment & Prototype Reports
- [GOV-CUA-RESEARCH-01 Report](../reports/research/GOV-CUA-RESEARCH-01-REPORT.md) — Computer Use (`trycua/cua` `cua-driver 0.76.7`) feasibility, security assessment, and isolated WPF prototype ([implementation/v2/cua-prototype/](../implementation/v2/cua-prototype/README.md)).
- [GOV-CUA-RESEARCH-02 Occlusion Report](../reports/research/GOV-CUA-RESEARCH-02-OCCLUSION-REPORT.md) — Background UIA, per-window `PrintWindow`/`WGC` capture, and whole-desktop capture verification under maximized static and video-playing Opera GX occlusion.
- [GOV-CUA-INTEGRATION-01 Report](../reports/research/GOV-CUA-INTEGRATION-01-REPORT.md) — Background-only CUA integration, OS process-identity policy enforcement, crash-safe audit recovery (`R1`–`R5`), and 14-test acceptance verification (`OWNER APPROVED`).
- [GOV-ENV-01 Hardware Audit](../reports/environment/GOV-ENV-01-LOCAL-AI-HARDWARE-AUDIT.md) — Read-only local AI hardware/RAM/VRAM/CUDA readiness audit (`i5-12500H`, `16 GB` RAM, `RTX 3050 Ti 4 GB`, `CUDA UMD 13.3`).
- [GOV-PA-RESEARCH-01 Report](../reports/research/GOV-PA-RESEARCH-01-REPORT.md) — Local Personal Assistant model (`Qwen3-1.7B`), runtime (`llama.cpp` CUDA 12.4 vs `Ollama`), Telegram/Desktop architecture, and proposed `P2` breakdown (`PENDING OWNER DECISIONS`).
- [GOV-HERMES-INTEGRATION-RESEARCH-01 Report](../reports/research/GOV-HERMES-INTEGRATION-RESEARCH-01.md) — Upstream `NousResearch/hermes-agent@bdec710` (`v1.0.6`) audit, Strategy B sidecar boundary, and import-coupling findings (`R1`–`R3`).
- [GOV-P2-3 Prototype Plan](../reports/research/GOV-P2-3-PROTOTYPE-PLAN.md) — Approved bounded Hermes sidecar prototype & 7-category Resource Admission Controller design (`R1`).
- [GOV-P2-3 Phase A Report](../reports/research/GOV-P2-3-PHASE-A-REPORT.md) — Resource Telemetry, Admission Controller & Windows Job Object Supervisor (`R1`–`R3`, `OWNER APPROVED`).
- [GOV-P2-3 Phase B Report](../reports/research/GOV-P2-3-PHASE-B-REPORT.md) — Locked-down Hermes sidecar prototype, security/ACL/isolation tests, and native-loop pivot recommendation (`R1`–`R4`, `INDEPENDENT REVIEW PASS — PENDING OWNER APPROVAL`).
- [GOV-P1-0 Feasibility Report](../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md) — Bounded `GOV-P1-0` (`R3`) feasibility execution (`P1-0-D` `OSArchitecture=X64` & `443` `PASS`; `P1-0-A..C` `UNKNOWN`, fail-closed outcome `UNKNOWN`, `PENDING REVIEW & OWNER ACCEPTANCE`).
- [GOV-P1-5 Native Desktop MVP Report](../reports/p1/GOV-P1-5-NATIVE-DESKTOP-MVP-REPORT.md) — `.NET 10` WPF Desktop MVP acceptance, background-only CUA verification (`R3`/`R6`/`R7`), two-phase installer hardening (`R4`/`R5`), and controlled-workspace test consolidation (`R8`–`R11`, `OWNER ACCEPTED & CLOSED` via `DEC-016`).
- [GOV-DOC-SYNC-01 Reconciliation Report](../reports/GOV-DOC-SYNC-01-RECONCILIATION-REPORT.md) — Comprehensive documentation audit and plan synchronization report (`OWNER APPROVED`, `6ed33a2`, `DEC-012`).
- [GOV-STATUS-SYNC-03 Reconciliation Report](../reports/GOV-STATUS-SYNC-03-RECONCILIATION-REPORT.md) — Canonical documentation synchronization recording `GOV-P1-5` Owner acceptance (`DEC-016`) and preparing `GOV-P1-0` (`PENDING REVIEW & OWNER APPROVAL`).
- [Direct Launch & Fast Workspace Reconciliation](../reports/GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md) — Impact analysis, exact target source files, startup benchmark methodology & baseline measurements (`DEC-018`, `ADR-015`).
