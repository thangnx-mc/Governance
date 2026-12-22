# Operating Rules

**Owner:** Project Owner  
**Purpose:** Binding operational principles governing all Governance projects, documentation, tasks, and reviews.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-22`

---

1. **Documentation Baseline Before Implementation:** Every major Phase must have an independently reviewed and Owner-approved Phase specification before execution starts ([Development Workflow](DEVELOPMENT-WORKFLOW.md)).
2. **Cross-Document Consistency:** Requirements, architecture, context, plan, Phase specifications, and acceptance criteria must remain aligned per [Documentation Governance](DOCUMENTATION-GOVERNANCE.md).
3. **Structured Task & Phase References:** Every Phase and internal task must reference project, phase, scope, dependencies, deliverables, and acceptance criteria.
4. **Read Before Execute:** Agents must read applicable rules and canonical project documents before executing any Phase or internal task.
5. **Owner Change Impact Analysis:** Any Owner direction change must trigger impact analysis and updates to affected docs/plans before implementation continues.
6. **Phase-Based Autonomous Execution:** Major Phases are the primary unit of Owner approval and independent review; within an approved Phase, Orchestrator + Executor manage internal Kanban tasks, testing, and remediation autonomously until acceptance criteria are met ([Development Workflow](DEVELOPMENT-WORKFLOW.md)).
7. **Independent Verification & Reviewer:** Orchestrator must independently verify Executor outputs against acceptance criteria (never merely accept self-reported success); final Phase Reviewer/Architect must be independent of the Agent.
8. **Strict Scope Control:** No Phase or internal task may silently expand beyond its approved scope, requirements, security boundaries, or dependencies.
9. **Phase-End-Only Git Push & Exchange Channel:** Do not push intermediate Phase work to `origin/main`; push consolidated, verified results only at major Phase completion. Git remains the official documentation and review exchange channel until the Governance MCP Gateway (`GOV-P1-4`) is operational.
10. **No Chat-Only State:** Chat messages are not the authoritative project-state store.
11. **Auditability:** Preserve immutable auditability of Owner decisions, task transitions, historical reports, and verification evidence.
