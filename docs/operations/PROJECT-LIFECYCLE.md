# Project Lifecycle

**Owner:** Project Owner  
**Purpose:** Define the Kanban + Scrum-style lifecycle and Owner change-management workflow.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-19`

---

## 1. Task Flow (Kanban Default)
`Inbox / Proposed` → `Scoped & Contracted` → `Authorized` → `In Execution (Antigravity Desktop)` → `Independent Review (Architect/Reviewer)` → `Owner Acceptance` → `Done (Archived Report)`

## 2. Milestones & Phases
Work is grouped into Scrum-style phases with explicit entry/exit criteria in [Phase Plan](../planning/PHASE-PLAN.md).

## 3. Owner Change Impact Analysis
Whenever the Owner changes product direction, scope, or priorities:
1. Freeze affected in-flight work if invalidated.
2. Perform impact analysis across `docs/product/`, `docs/architecture/`, and `docs/planning/`.
3. Update canonical documents in place and record the decision in [ADR Index](../decisions/ADR-INDEX.md) and [Decision Log](../decisions/DECISION-LOG.md) before resuming implementation.
