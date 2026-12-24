# Governance Canonical Documentation

**Owner:** Project Owner  
**Purpose:** Authoritative documentation index and source-of-truth rules for the Governance Personal AI Operations Platform.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-23`

---

## Source-of-Truth Rules

1. **Single Source of Truth (7-Tier Hierarchy):** Each topic has one authoritative document per [Documentation Governance](operations/DOCUMENTATION-GOVERNANCE.md). Do not duplicate requirements, architecture, or roadmaps across multiple files.
2. **Phase-Based Workflow & Git Exchange Channel:** Development follows [Development Workflow](operations/DEVELOPMENT-WORKFLOW.md) (`DEC-019`, `ADR-016`) with Phase-end-only remote Git pushes. Until `GOV-P1-4` (ChatGPT Web MCP connectivity) and official app readiness are verified, **Git** is the official documentation and review exchange channel. Chat messages are not authoritative project state.
3. **Update In Place & Preserve History:** Living documents (Tiers 1–6) are updated in place when Owner decisions change. Historical reports (Tier 7) and pre-reset docs under [docs/archive/legacy-v1/](archive/legacy-v1/README.md) are preserved as immutable historical records.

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
- [Development Workflow](operations/DEVELOPMENT-WORKFLOW.md) — Phase-Based Autonomous Execution, Orchestrator + Executor model, escalation, and Phase-end-only Git push policy (`DEC-019`, `ADR-016`).
- [Documentation Governance](operations/DOCUMENTATION-GOVERNANCE.md) — 7-tier canonical documentation hierarchy, quality standards, status labels, and archival/supersession rules (`DEC-019`, `ADR-016`).
- [Operating Rules](operations/OPERATING-RULES.md) — Binding rules for Owner, Architect/Reviewer, and Orchestrator/Executor.
- [Agent Execution Policy](operations/AGENT-EXECUTION-POLICY.md) — Binding Antigravity Desktop Agent rule and separation of dev-time workflow vs. runtime multi-agent model.
- [MCP Access Policy](operations/MCP-ACCESS-POLICY.md) — Current Git-only boundary and target ChatGPT Web MCP Gateway permissions.
- [Task Contract](operations/TASK-CONTRACT.md) — Mandatory fields, scope discipline, and acceptance criteria for Phases and internal tasks.
- [Project Lifecycle](operations/PROJECT-LIFECYCLE.md) — 8-step major-Phase lifecycle, internal Kanban flow, and Owner change impact analysis.

### Planning & Decisions
- [Roadmap](planning/ROADMAP.md) — Long-term strategic phases from Reset (`P0`) to Personal AI Operations Platform.
- [Phase Plan](planning/PHASE-PLAN.md) — Current phase breakdown, entry/exit criteria, dependencies, and traceable nested-plan hierarchy.
- [Future Implementation Backlog](planning/FUTURE-IMPLEMENTATION-BACKLOG.md) — Proposed backlog items, R6/R7 fast-startup reconciliations, unresolved decisions, and Phase consolidation plan (`PROPOSED — NOT AUTHORIZED`).
- **Consolidated Numeric Major Phase Specifications (`docs/planning/phases/` — `ADR-019`, `DEC-020`):**
  - [PHASE-1-SPEC.md](planning/phases/PHASE-1-SPEC.md) — `Phase 1: Core & Desktop MVP Completion` (`DEC-021`/`DEC-022`; **`OPEN / NOT COMPLETE`** — `IMPLEMENTATION COMPLETE`, `AUTOMATED VERIFICATION PASSED` `124/124` Node + `11/11` xUnit, `FINDING-P1-RETRY-AFTER-01` `RESOLVED`, `DEPLOYMENT VERIFIED: BLOCKED ON OWNER`, `RUNTIME VERIFIED: BLOCKED ON OWNER`, `OWNER ACCEPTED: PENDING`).
  - [PHASE-2-SPEC.md](planning/phases/PHASE-2-SPEC.md) — `Phase 2: Desktop Hardening & Assistant Runtime` (consolidates `GOV-P1-5-FAST-STARTUP`, `GOV-P2-1`–`GOV-P2-7`, & `ADR-017` runtime `Orchestrator + Executor`; `ON HOLD — NOT AUTHORIZED` per `DEC-013`).
  - [Superseded Alphabetic Phase Specs Archive](archive/superseded-phase-specs/README.md) — Archived historical `PHASE-P1-CLOSE`/`P1B`/`P2A`/`P2B`/`P2C` specs (`SUPERSEDED`).
- [GOV-P1-0 Feasibility Task Specification](planning/GOV-P1-0-TASK-SPEC.md) — Custom MCP & host feasibility assessment (`R5`: closed & `FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`).
- [GOV-P1-5 Fast Startup Specification](planning/GOV-P1-5-FAST-STARTUP-SPEC.md) — Bounded Direct Launch & Fast Workspace specification (`R6` frozen baseline; consolidated into [PHASE-2-SPEC.md](planning/phases/PHASE-2-SPEC.md)).
- [ADR Index](decisions/ADR-INDEX.md) — Index of binding Architecture Decision Records (`ADR-001`–`ADR-019`).
- [Decision Log](decisions/DECISION-LOG.md) — Chronological Owner-approved decisions (`DEC-001`–`DEC-022`), pending items, and unapproved Architect recommendations.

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
- [GOV-P1-0 Feasibility Report](../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md) — Bounded `GOV-P1-0` (`R3`) execution + `2026-12-23` Owner acceptance (`DEC-020`: `FEASIBILITY APPROVED — OWNER ACCEPTED`, Free-account custom HTTPS MCP verified).
- [GOV-P1-5 Native Desktop MVP Report](../reports/p1/GOV-P1-5-NATIVE-DESKTOP-MVP-REPORT.md) — `.NET 10` WPF Desktop MVP acceptance, background-only CUA verification (`R3`/`R6`/`R7`), two-phase installer hardening (`R4`/`R5`), and controlled-workspace test consolidation (`R8`–`R11`, `OWNER ACCEPTED & CLOSED` via `DEC-016`).
- [Phase 1 Completion Report](../reports/p1/PHASE-1-COMPLETION-REPORT.md) — Consolidated `Phase 1` historical local-tunnel E2E & exit evidence (**reconciled by `GOV-P1-MCP-DOCUMENTATION-REBASELINE-01`: `Phase 1` remains `OPEN / NOT COMPLETE` pending `GATE-P1-A`–`GATE-P1-G`**).
- [GOV-MCP-FREE-CLOUD-MIGRATION-01](../reports/p1/GOV-MCP-FREE-CLOUD-MIGRATION-01.md) — Cloudflare Workers Free + D1 Free (`$0/month`) Remote MCP + Outbound Local Agent migration (`IMPLEMENTATION COMPLETE`, `DEPLOYMENT BLOCKED`, `CHATGPT RUNTIME VERIFICATION: BLOCKED`).
- [GOV-MCP-FREE-CLOUD-MIGRATION-REMEDIATION-02](../reports/p1/GOV-MCP-FREE-CLOUD-MIGRATION-REMEDIATION-02.md) — Service lifecycle integration, metadata/inbox sync, and 24h Free-tier request budget (`IMPLEMENTATION COMPLETE`, `109/109` Node, `11/11` xUnit, `PASS` review).
- [GOV-P1-MCP-DOCUMENTATION-REBASELINE-01](../reports/p1/GOV-P1-MCP-DOCUMENTATION-REBASELINE-01.md) — Canonical Phase 1 architecture, status semantics, `Retry-After` finding, and MCP Runtime Acceptance Gate (`GATE-P1-A`–`GATE-P1-G`) reconciliation.
- [GOV-P1-FINAL-SPEC-CONSISTENCY-01](../reports/p1/GOV-P1-FINAL-SPEC-CONSISTENCY-01.md) — Final end-to-end consistency reconciliation of `PHASE-1-SPEC.md` (§1–§9), `REQ-P1-*` to `GATE-P1-*` traceability, and Execution Readiness Review (`PHASE 1 OPEN / NOT COMPLETE`).
- [GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01](../reports/p1/GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01.md) — Authoritative AI Web MCP client installation, 6-layer acceptance distinction, 9-tool live runtime test & evidence requirements, and `FINDING-P1-RETRY-AFTER-01` closure criteria.
- [GOV-PHASE-1-END-TO-END-COMPLETION-01](../reports/p1/GOV-PHASE-1-END-TO-END-COMPLETION-01.md) — Execution & traceability matrix, `FINDING-P1-RETRY-AFTER-01` resolution, `111/111` Node + `11/11` `.NET 10` verification (`413b1c3`, updated to `113/113` in post-implementation remediation), Wrangler dry-run preflight, and remaining Owner-controlled gates (`GATE-P1-A`–`G`).
- [GOV-P1-POSTIMPLEMENTATION-REMEDIATION-01](../reports/p1/GOV-P1-POSTIMPLEMENTATION-REMEDIATION-01.md) — Post-implementation remediation of `413b1c3`: restart-persisted quota cooldown, `runOnce()` concurrency guard, deterministic single-scheduler test, `113/113` Node + `11/11` `.NET 10` verification, and canonical doc reconciliation.
- [GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01](../reports/p1/GOV-P1-QUOTA-PERSISTENCE-FAILURE-REMEDIATION-01.md) — Fail-closed quota persistence hardening (`QUOTA_PERSISTENCE_DEGRADED`, startup storage readiness check, explicit `quotaPersistenceHealthy`/`quotaCooldownDurable`, 10 fault-injection tests, `116/116` Node + `11/11` `.NET 10`).
- [GOV-P1-QUOTA-PERSISTENCE-AUTO-RECOVERY-01](../reports/p1/GOV-P1-QUOTA-PERSISTENCE-AUTO-RECOVERY-01.md) — Autonomous bounded-backoff storage recovery (`5s–300s`, exclusive timers, `stop()` cancellation, Scenarios A–E, `121/121` Node + `11/11` `.NET 10`).
- [GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01](../reports/p1/GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01.md) — Race-safe deferred recovery scheduling fix (`pendingRecoveryRetry` + `.finally()`), Scenarios F & G (`123/123` Node + `11/11` `.NET 10`).
- [GOV-PHASE-1-CLOUD-MCP-LIVE-DEPLOYMENT-AND-RUNTIME-ACCEPTANCE-01](../reports/p1/GOV-PHASE-1-CLOUD-MCP-LIVE-DEPLOYMENT-AND-RUNTIME-ACCEPTANCE-01.md) — Live Cloudflare deployment readiness audit (`GATE-P1-A` blocked on Owner `wrangler login`), hardened Owner deployment & [`bootstrap-local-agent-token.js`](../implementation/v2/mcp/packaging/bootstrap-local-agent-token.js) runbook, 11-step Owner Execution Checklist, `124/124` Node + `11/11` `.NET 10` + `wrangler deploy --dry-run` `PASS` (`PHASE 1 OPEN / NOT COMPLETE`).
- [GOV-MCP-PUBLIC-REFERENCE-RESEARCH-AND-RUNTIME-REMEDIATION-02](../reports/p1/GOV-MCP-PUBLIC-REFERENCE-RESEARCH-AND-RUNTIME-REMEDIATION-02.md) — Public MCP reference research, 15-dimension comparison matrix, root-cause analysis of ChatGPT `"The tool failed internally."`, SDK-aligned `initialize` header/diagnostic fixes, and 9-tool multi-layer verification (`REMEDIATION COMPLETE — CHATGPT RUNTIME VERIFICATION BLOCKED`).
- [GOV-MCP-ALWAYS-ON-OPERATIONS-INVESTIGATION-AND-REMEDIATION-01](../reports/p1/GOV-MCP-ALWAYS-ON-OPERATIONS-INVESTIGATION-AND-REMEDIATION-01.md) — Shutdown root-cause investigation, always-on Windows Scheduled Task + detached service runner, DPAPI Named Tunnel token store, zombie-tunnel watchdog, multi-dimensional health/stale detection, and 17-scenario failure-injection tests (`REMEDIATION COMPLETE — CHATGPT RUNTIME VERIFICATION BLOCKED`).
- [GOV-DOC-SYNC-01 Reconciliation Report](../reports/GOV-DOC-SYNC-01-RECONCILIATION-REPORT.md) — Comprehensive documentation audit and plan synchronization report (`OWNER APPROVED`, `6ed33a2`, `DEC-012`).
- [GOV-STATUS-SYNC-03 Reconciliation Report](../reports/GOV-STATUS-SYNC-03-RECONCILIATION-REPORT.md) — Canonical documentation synchronization recording `GOV-P1-5` Owner acceptance (`DEC-016`) and preparing `GOV-P1-0` (`PENDING REVIEW & OWNER APPROVAL`).
- [Direct Launch & Fast Workspace Reconciliation](../reports/GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md) — Impact analysis, exact target source files, startup benchmark methodology & baseline measurements (`DEC-018`, `ADR-015`).
- [GOV-PROCESS-REFORM-01 Documentation Inventory & Reconciliation Report](../reports/GOV-PROCESS-REFORM-01-DOC-INVENTORY-REPORT.md) — Full documentation inventory, conflict/gap audit, and disposition table (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`, `8cc2484`).
- [GOV-PROCESS-REFORM-01 Phase Completion Report](../reports/GOV-PROCESS-REFORM-01-COMPLETION-REPORT.md) — Consolidated completion report for Phase-Based Autonomous Execution & Documentation Standardization (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`, `8cc2484`).
- [GOV-PHASE-PLAN-RESTRUCTURE-01 State, Coverage & Decision Reconciliation Report](../reports/GOV-PHASE-PLAN-RESTRUCTURE-01-STATE-AND-COVERAGE-REPORT.md) — Consolidated project-state, Phase-spec coverage matrix, and `DEC-019`/`8cc2484` status reconciliation (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`).
- [GOV-PHASE-PLAN-RESTRUCTURE-01 Phase Completion Report](../reports/GOV-PHASE-PLAN-RESTRUCTURE-01-COMPLETION-REPORT.md) — Consolidated completion report with requirement-to-result traceability matrix (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`).
- [GOV-PHASE-PLAN-RESTRUCTURE-01-R2 Evidence Completeness Report](../reports/GOV-PHASE-PLAN-RESTRUCTURE-01-R2-COMPLETION-REPORT.md) — `R2` evidence completeness, protected-state limitation, and `P1-CLOSE`/`P1B` independence remediation (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`).
- [GOV-PHASE-PLAN-RESTRUCTURE-01-R3 Final Remediation Report](../reports/GOV-PHASE-PLAN-RESTRUCTURE-01-R3-COMPLETION-REPORT.md) — `R3` `DEC-015` ordering, reproducible verification script, and Tier 5 canonical path remediation (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`).
- [GOV-PHASE-PLAN-RESTRUCTURE-01-R4 & P1-CLOSE Readiness Report](../reports/GOV-PHASE-PLAN-RESTRUCTURE-01-R4-COMPLETION-REPORT.md) — `R4` committed-diff/UTF-8 script remediation (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`).
- [GOV-PHASE-PLAN-REBASELINE-01 Completion Report](../reports/GOV-PHASE-PLAN-REBASELINE-01-COMPLETION-REPORT.md) — Numeric-only Major Phase consolidation (`Phase 1`–`Phase 4`), `DEC-020` `GOV-P1-0` acceptance, and `ADR-018`/`ADR-019` reconciliation (`58274c3`).
- [GOV-PHASE-PLAN-REBASELINE-01-R1 Remediation Report](../reports/GOV-PHASE-PLAN-REBASELINE-01-R1-COMPLETION-REPORT.md) — Independent Architect review remediation (`HIGH-01`–`MEDIUM-04`) across `PHASE-PLAN.md`, `MVP-CONTRACTS-AND-CONNECTIVITY.md`, `GOV-P1-0` docs, and active `docs/` (`acffbe2`).
- [GOV-PHASE-PLAN-REBASELINE-01-R2 Completion Report](../reports/GOV-PHASE-PLAN-REBASELINE-01-R2-COMPLETION-REPORT.md) — Final `GOV-P1-0-TASK-SPEC.md` (`R5`) closure & historical procedure separation (`7659837`).
- [GOV-PHASE-1-FINAL-SPECIFICATION-AUDIT-REPORT.md](../reports/GOV-PHASE-1-FINAL-SPECIFICATION-AUDIT-REPORT.md) — Comprehensive Phase 1 specification audit & remediation (`41529b1`; does not authorize implementation).
- [GOV-PHASE-1-FINAL-AUDIT-REMEDIATION-01-REPORT.md](../reports/GOV-PHASE-1-FINAL-AUDIT-REMEDIATION-01-REPORT.md) — Targeted remediation of independent review findings 1–4 (`8680977` / `0b86683`; Phase 1 remains `PROPOSED — NOT AUTHORIZED`).
- [GOV-PHASE-1-FINAL-AUDIT-CLOSURE-01-REPORT.md](../reports/GOV-PHASE-1-FINAL-AUDIT-CLOSURE-01-REPORT.md) — Final consolidated closure & negative verifier tests (`FINAL INDEPENDENT ARCHITECT ACCEPTANCE — PASS`; Phase 1 remains `PROPOSED — NOT AUTHORIZED`).
