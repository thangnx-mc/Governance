# Governance — Development Workflow

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Phase-Based Autonomous Execution Lifecycle

1. **Specification & Decision Gate:** Confirm the target Phase specification (`PHASE-0-SPEC.md` – `PHASE-6-SPEC.md`) and verify all blocking `ODD-*` items are resolved by the Owner.
2. **Owner Phase Authorization:** Owner explicitly authorizes execution of the Phase.
3. **Autonomous Execution:** Implement deliverables in clean, incremental slices, write automated tests, remediate failures, and collect verifiable evidence.
4. **Escalation Boundary:** Escalate to the Owner only when an unapproved requirement change, missing external credential, or unresolved architectural trade-off blocks progress.
5. **Independent Architect Review:** Independent Reviewer audits code, security invariants, and test evidence (`PASS` or `CHANGES REQUIRED`).
6. **Owner Acceptance & Closure:** Owner grants explicit Phase acceptance before the next Phase starts.

## 2. Source & Git Discipline

- **Branch:** `main` on `thangnx-mc/Governance`.
- **Clean Working Tree:** Local runtime configs/secrets (`*.dpapi.json`, `.env*`, `.wrangler/`, local deployment overrides) must never be committed.
- **Evidence-Based Reporting:** Every completion report must cite exact commit SHAs, executed commands, observed pass/fail counts, and protected-path checks — never unverified claims.
