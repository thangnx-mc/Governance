# PHASE-P2C — Governance Runtime Orchestrator + Executor Foundation Specification

## 1. Identity and Authority
- **Phase ID & Title:** `PHASE-P2C` — Governance Runtime `Orchestrator + Executor` Foundation Under Authoritative Core Control Plane
- **Status:** **`PROPOSED — NOT AUTHORIZED FOR IMPLEMENTATION`**
- **Purpose:** Implement the initial runtime `Orchestrator + Executor` execution foundation inside Governance (`ADR-017`), keeping **Governance Core** as the sole authoritative control plane and keeping model/provider/agent implementations replaceable, without prematurely overengineering every future specialized role.
- **Scope:**
  1. Runtime `Orchestrator` role contract (task decomposition, dependency ordering, delegation to `Executor`, independent verification against Core evidence/criteria).
  2. Runtime `Executor` role contract (bounded execution, build/test/diagnostic capture, structured result reporting).
  3. Core-enforced authorization, approval, policy, evidence, and immutable audit enforcement for all `Orchestrator` and `Executor` actions.
  4. Replaceable provider/model/agent adapter interface (`P2` local runtime or external providers) decoupled from development-time Antigravity tooling.
- **Explicit Authorization State:** **NOT AUTHORIZED.** Requires `PHASE-P2A` foundation (or explicit Owner phase-ordering decision) and explicit Owner authorization of `PHASE-P2C`.
- **Relevant Approved Decisions:** `DEC-013`, `DEC-014`, `DEC-019`, `ADR-016`, `ADR-017`.
- **Related Canonical Documents:**
  - [Target Architecture §4](../../architecture/TARGET-ARCHITECTURE.md)
  - [Component Boundaries](../../architecture/COMPONENT-BOUNDARIES.md)
  - [Product Requirements §2](../../product/PRODUCT-REQUIREMENTS.md)
  - [Agent Execution Policy](../../operations/AGENT-EXECUTION-POLICY.md)
  - [Phase Plan](../PHASE-PLAN.md)

---

## 2. Expected Outcomes
1. Governance Core cleanly orchestrates `Orchestrator` + `Executor` runtime loops behind versioned contracts.
2. Neither `Orchestrator` nor `Executor` can independently grant permissions, approve Owner-gated tasks, or bypass Governance Core policy/audit.
3. Model/provider/agent adapters can be swapped without modifying Core control-plane logic, and future role specialization (`Planner`, `Researcher`, `Reviewer`, `Tester`, `Auditor`) remains extensible without being prematurely mandated.

---

## 3. Requirements
- **Functional:**
  - `REQ-P2C-001`: Implement runtime `Orchestrator` and `Executor` interfaces with Core-mediated task handoff and independent verification gate (Orchestrator cannot mark a task complete solely from Executor self-report).
  - `REQ-P2C-002`: Implement replaceable adapter registration so local `PHASE-P2A` runtime or external API/CLI adapters plug in behind one contract.
- **Non-Functional & Extensibility:**
  - `REQ-P2C-003`: Keep role taxonomy extensible (`Orchestrator + Executor` initial reference model; do not hardcode or overengineer unapproved specialized roles).
- **Architectural & Security:**
  - `REQ-P2C-004`: Governance Core retains sole authority over task lifecycle, authorization, Owner approvals, execution policy, evidence collection, and immutable audit (`ADR-017`).
  - `REQ-P2C-005`: Explicitly decouple runtime adapters from development-time Antigravity configuration.

---

## 4. Dependencies and Prerequisites
- **Required Previous Phases:** `P1` core foundation (`GOV-P1-1..3`), `PHASE-P2A` Core/Contract foundation (unless Owner explicitly authorizes a standalone Core-only vertical slice).
- **Blocking Decisions:** Lifting `DEC-013` hold (if sequenced under `P2`) and explicit Owner authorization of `PHASE-P2C`.

---

## 5. Implementation Boundaries
- **Agent May Change:** `implementation/v2/core/` orchestration contracts (within approved `P2C` scope), `implementation/v2/assistant/` or adapter layer, and `PHASE-P2C` tests/reports.
- **Must Remain Unchanged:** Frozen v1 `implementation/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, and Owner approval trust boundary (`owner-policy.json` SID + explicit confirmation).
- **Prohibited Operations:** Allowing runtime `Orchestrator` or `Executor` to self-approve Owner-gated actions, grant permissions, or execute arbitrary unallowlisted shell/fs operations; intermediate remote Git pushes.
- **Escalation Conditions:** Any attempt to weaken Core control-plane authority or introduce paid external provider dependencies without Owner approval.

---

## 6. Acceptance Criteria
- `REQ-P2C-001`: Automated integration tests prove `Orchestrator` decomposes, delegates to `Executor`, and independently verifies evidence before Core transitions task state (never trusting Executor self-report alone).
- `REQ-P2C-002`: Adapter contract tests pass with at least two interchangeable mock/test adapters confirming provider/model/agent replaceability without modifying Core control-plane logic.
- `REQ-P2C-003`: Role taxonomy review and contract tests confirm `Orchestrator + Executor` is extensible without hardcoding or overengineering unapproved specialized roles (`Planner`, `Researcher`, `Reviewer`, `Tester`, `Auditor`).
- `REQ-P2C-004`: Negative security tests prove neither `Orchestrator` nor `Executor` can independently grant permissions, approve Inbox items, or bypass Core authorization, policy, evidence, or immutable audit (`ADR-017`).
- `REQ-P2C-005`: Runtime adapter configuration and tests verify explicit decoupling from development-time Antigravity tooling, with full Core + `P1` + `P2C` regressions passing and protected state untouched.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P2C-001` | Integration tests of `Orchestrator` → `Executor` → verification | State transition & independent check logs | `reports/p2/evidence/p2c/` |
| `REQ-P2C-002` | Adapter swap contract tests | Two interchangeable adapters pass identical suite | `reports/p2/evidence/p2c/` |
| `REQ-P2C-003` | Schema/extensibility inspection & contract test | Extensible role hooks without overengineering | `reports/p2/evidence/p2c/` |
| `REQ-P2C-004` | Negative authorization/bypass tests | Fail-closed rejection + Core audit records | `reports/p2/evidence/p2c/` |
| `REQ-P2C-005` | Decoupling audit + full regression + `git diff` | Zero Antigravity runtime coupling; protected state intact | Completion report |

---

## 8. Failure Handling and Recovery
- **Executor Failure / Verification Mismatch:** Orchestrator rejects self-reported pass, triggers bounded remediation or marks task `FAILED`/`BLOCKED` in Core audit without corrupting Core state.
- **Adapter Unavailability:** Core transitions cleanly to `UNAVAILABLE` and preserves task/audit durability.

---

## 9. Completion Report
Final Phase completion report (`reports/p2/PHASE-P2C-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, test results, evidence paths, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P2C-001` | Core-mediated `Orchestrator` + `Executor` verification loop | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2C-002` | Replaceable adapter contract verified | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2C-003` | Extensible role hooks without overengineering | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2C-004` | Fail-closed Core authority & bypass prevention | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2C-005` | Dev-time Antigravity decoupling, regressions & protected state | `PASS/FAIL/BLOCKED` | Evidence path | Method |
