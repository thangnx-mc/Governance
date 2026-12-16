# Task Contract

**Owner:** Project Owner  
**Purpose:** Standard contract required for every authorized Governance task before execution.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

Every task issued for execution must explicitly specify:

1. **Task ID & Title** (e.g., `GOV-RESET-P0`).
2. **Project & Phase** (referencing [Phase Plan](../planning/PHASE-PLAN.md)).
3. **Baseline** (`HEAD` / `origin/main` commit SHA).
4. **Approved Scope & Explicit Non-Goals** (no silent scope expansion).
5. **Dependencies** (prerequisite tasks, documents, or runtime invariants).
6. **Deliverables** (exact files, reports, or artifacts).
7. **Acceptance Criteria & Required Verification** (exact tests, checks, and evidence classification).
8. **Completion Status Semantics** (`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`, `PARTIAL`, or `BLOCKED`; never self-approved).
