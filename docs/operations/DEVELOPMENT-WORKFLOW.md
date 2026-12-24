# Governance — Development Workflow

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Phase-Based Autonomous Execution Model

1. **Architecture & Phase Specification:** Owner approves a Major Phase specification (`PHASE-0-SPEC.md` – `PHASE-6-SPEC.md`) and resolves any blocking `ODD-*` items for that Phase.
2. **Autonomous Phase Execution:** The Executor Agent executes the authorized Phase end-to-end (implementation, unit/integration tests, failure remediation, evidence collection, and completion report) without requesting per-subtask Owner approvals.
3. **Escalation Boundary:** Escalate to Owner only if an unapproved requirement change, blocked external credential, or architectural contradiction arises.
4. **Independent Architect Review & Owner Acceptance:** Independent Reviewer audits the committed Phase deliverables and evidence; Owner grants explicit Phase acceptance before the next Phase begins.

## 2. Git & Review Exchange Discipline

- **Branch:** `main` on `thangnx-mc/Governance`.
- **Clean Working Tree:** Local runtime configs/secrets (e.g., `*.dpapi.json`, `.env*`, `.wrangler/`, local `wrangler.toml` overrides) must never be committed.
- **No Unverified Claims:** Every completion report must cite exact commit SHAs, executed test commands, observed pass/fail counts, and protected-path verification.
