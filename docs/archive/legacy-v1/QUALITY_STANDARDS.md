# Quality Standards

*(Task profiles `A`/`B`/`C`, evidence classification, risk-based regression selection, and independent acceptance procedures are governed by [GOVERNANCE_STANDARDS.md](GOVERNANCE_STANDARDS.md).)*

## 1. Independent Acceptance Outcomes
ChatGPT Architect independently evaluates completed work and assigns one of three outcomes:
- **`PASS`:** All applicable Acceptance Criteria are satisfied with sufficient, traceable evidence selected according to the task's assigned profile, risk, and frozen Execution Contract ([GOVERNANCE_STANDARDS.md](GOVERNANCE_STANDARDS.md) Sections 1, 4, 5). Evidence categories classified as `NOT APPLICABLE` for the task do not prevent `PASS`; missing required evidence must never be classified `NOT APPLICABLE`.
- **`FAIL`:** One or more acceptance criteria, invariants, or security/scope boundaries are violated.
- **`INSUFFICIENT EVIDENCE`:** Code or claims may be plausible, but required proof for the task's profile, risk, and Execution Contract is missing, omitted, or cannot be independently reproduced.

## 2. Core Quality Criteria
- **Scope Integrity:** Only authorized files modified (`git diff --name-only`); zero unrelated refactors; zero unauthorized dependency additions; `git diff --check` clean.
- **Functional Correctness:** Behavior verified against exact contracts and edge cases (e.g., crash boundaries, `CURSOR_EXPIRED`, `409` concurrency fences, `429` quota fail-closed).
- **Security Requirements:** Loopback-only binding, Host/Origin enforcement, RBAC role separation, secret redaction, strict CSP, and read-only defaults preserved.
- **Regression Expectations:** Governed by risk-based regression selection in [GOVERNANCE_STANDARDS.md](GOVERNANCE_STANDARDS.md) Section 6 (selected according to affected components, interfaces, and risk, and run after final code edits):
  - Documentation-only tasks do not require unrelated code regression.
  - Owner Console-only changes require Owner Console tests (`implementation/owner-console/test/owner-console.test.js`); Broker regression (`implementation/broker/test/phase1.test.js`) is additionally required when Broker behavior or interfaces may be affected.
  - Broker changes require Broker regression (`implementation/broker/test/phase1.test.js`) and directly affected integration suites.
  - Cross-component, persistence, concurrency, security, and protocol changes require expanded regression across affected boundaries.
- **Evidence Sufficiency:** Claims must cite exact file paths, line ranges, commands, exit codes, and observed outputs; unexecuted runtime or external behavior must be labeled `NOT VERIFIED` or `UNKNOWN`.
