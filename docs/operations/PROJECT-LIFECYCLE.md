# Project Lifecycle

**Owner:** Project Owner  
**Purpose:** Define the Kanban + Scrum-style lifecycle and Owner change-management workflow.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-22`

---

## 1. Major-Phase Lifecycle (Primary Approval & Review Unit)
Per [Development Workflow](DEVELOPMENT-WORKFLOW.md) (`DEC-019`, `ADR-016`), the standard lifecycle is:
`1. Architecture & Phase Planning` → `2. Complete Phase Spec` → `3. Independent Review & Owner Phase Approval` → `4. Autonomous Phase Execution (Orchestrator + Executor, internal Kanban)` → `5. Phase Completion, Evidence Consolidation & Git Push` → `6. Independent Architect Review` → `7. Owner Acceptance` → `8. Next Major Phase`

Within an Owner-approved Phase, internal tasks flow autonomously through `Scoped → In Execution (Executor) → Independent Verification (Orchestrator) → Done` without requiring separate Owner approvals unless an escalation trigger fires.

## 2. Milestones & Phases
Work is grouped into major phases with explicit entry/exit criteria in [Phase Plan](../planning/PHASE-PLAN.md).

## 3. Owner Change Impact Analysis
Whenever the Owner changes product direction, scope, or priorities:
1. Freeze affected in-flight work if invalidated.
2. Perform impact analysis across `docs/product/`, `docs/architecture/`, and `docs/planning/`.
3. Update canonical documents in place per [Documentation Governance](DOCUMENTATION-GOVERNANCE.md) and record the decision in [ADR Index](../decisions/ADR-INDEX.md) and [Decision Log](../decisions/DECISION-LOG.md) before resuming implementation.
