# Quality Standards

*(Task profiles `A`/`B`/`C`, evidence classification, risk-based regression selection, and independent acceptance procedures are governed by [GOVERNANCE_STANDARDS.md](GOVERNANCE_STANDARDS.md).)*

## 1. Independent Acceptance Outcomes
ChatGPT Architect independently evaluates completed work and assigns one of three outcomes:
- **`PASS`:** All acceptance criteria are satisfied with reproducible source, diff, test, and runtime evidence.
- **`FAIL`:** One or more acceptance criteria, invariants, or security/scope boundaries are violated.
- **`INSUFFICIENT EVIDENCE`:** Code or claims may be plausible, but required outputs, logs, diff checks, or runtime proofs were omitted or not reproducible.

## 2. Core Quality Criteria
- **Scope Integrity:** Only authorized files modified (`git diff --name-only`); zero unrelated refactors; zero unauthorized dependency additions; `git diff --check` clean.
- **Functional Correctness:** Behavior verified against exact contracts and edge cases (e.g., crash boundaries, `CURSOR_EXPIRED`, `409` concurrency fences, `429` quota fail-closed).
- **Security Requirements:** Loopback-only binding, Host/Origin enforcement, RBAC role separation, secret redaction, strict CSP, and read-only defaults preserved.
- **Regression Expectations:** Both the affected component's suite (`owner-console.test.js`) and `implementation/broker/test/phase1.test.js` (`28/28`) must pass after final code edits.
- **Evidence Sufficiency:** Claims must cite exact file paths, line ranges, commands, exit codes, and observed outputs; unexecuted runtime or external behavior must be labeled `NOT VERIFIED` or `UNKNOWN`.
