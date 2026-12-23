# Task Contract

**Owner:** Project Owner  
**Purpose:** Standard contract required for every authorized Governance task before execution.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-22`

---

Under [Development Workflow](DEVELOPMENT-WORKFLOW.md) (`DEC-019`), **major Phase specifications** are the Owner-approved and independently reviewed unit; within an approved Phase, Orchestrator and Executor autonomously manage internal task contracts using these mandatory fields:

1. **Task / Phase ID & Title** (e.g., `GOV-PROCESS-REFORM-01`).
2. **Project & Phase** (referencing [Phase Plan](../planning/PHASE-PLAN.md)).
3. **Baseline** (`HEAD` / `origin/main` commit SHA).
4. **Approved Scope & Explicit Non-Goals** (no silent scope expansion).
5. **Dependencies** (prerequisite tasks, documents, or runtime invariants).
6. **Deliverables** (exact files, reports, or artifacts).
7. **Acceptance Criteria & Required Verification** (exact tests, checks, and evidence classification).
8. **Completion Status Semantics:** Use explicit, non-interchangeable statuses: `IMPLEMENTATION COMPLETE`, `AUTOMATED VERIFICATION PASSED`, `INDEPENDENT REVIEW PASSED`, `DEPLOYMENT VERIFIED`, `RUNTIME VERIFIED`, `OWNER ACCEPTED`, `PHASE COMPLETE`, `OPEN / NOT COMPLETE`, `UNKNOWN`, `BLOCKED`, or `PARTIAL` (never self-approved; never equate implementation, automated tests, or deployment with live `RUNTIME VERIFIED` or `OWNER ACCEPTED`).
