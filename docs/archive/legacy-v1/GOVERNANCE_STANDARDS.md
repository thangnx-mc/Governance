# Governance Standards

This canonical standard operationalizes [GOVERNANCE_RULES.md](GOVERNANCE_RULES.md), [DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md), [QUALITY_STANDARDS.md](QUALITY_STANDARDS.md), and [TESTING_AND_EVIDENCE.md](TESTING_AND_EVIDENCE.md) for tasks issued after its adoption by the Architect. Existing in-flight tasks retain their frozen contracts.

---

## 1. Task Classification Profiles

The Architect assigns the task profile at assignment time. The Agent may recommend a different profile with justification, but cannot change it unilaterally.

| Profile | Typical Scope | Minimum Verification & Evidence |
| --- | --- | --- |
| **Profile A — `DOCUMENTATION`** | Documentation-only changes (`docs/`, reports, contracts). | Factual accuracy, cross-document consistency, traceability, scope (`git diff --name-only`), `git diff --check`, and Git handoff. No code tests required unless changing executable specs or test contracts. |
| **Profile B — `STANDARD IMPLEMENTATION`** | Normal feature/fix implementation within an approved architecture. | Affected-component tests, risk-appropriate regression tests, scope verification, and reproducible execution evidence. Broader regression required if shared interfaces, persistence, lifecycle, or cross-component behavior may be affected. |
| **Profile C — `HIGH-RISK / SECURITY / ARCHITECTURE`** | Security boundaries, auth/RBAC, persistence integrity, concurrency, external integrations, protocol changes, architecture changes. | Explicit invariants, threat/risk analysis where relevant, negative and failure-path tests, expanded regression evidence, and additional independent review. Architectural or scope changes require Owner authorization. |

---

## 2. Execution Contract Standard

Every task prompt must specify, where applicable:
1. Task ID and objective.
2. Task profile and risk classification.
3. Baseline commit SHA.
4. Applicable canonical document paths and immutable content references or SHA-256 hashes.
5. Authorized scope and forbidden changes.
6. Functional requirements and invariants.
7. Acceptance Criteria with objective, observable verification methods (never vague statements such as "works correctly").
8. Required tests and evidence categories.
9. Documentation update obligations (`docs/*.md`).
10. Deliverables and Git handoff requirements.

---

## 3. Baseline Freeze Standard

At task assignment, freeze:
- Exact Git baseline commit SHA.
- Applicable canonical documents (`docs/*.md`).
- SHA-256 hashes or equivalent immutable Git blob/commit references for those documents.
- Execution Contract ID.
- Approved task-specific exceptions, if any.

Subsequent edits to living `docs/*.md` must not silently alter an active task's acceptance criteria. Modifying an active task requires an explicit contract amendment or a new corrective task with a new frozen baseline.

---

## 4. Evidence Classification

| Category | Meaning |
| --- | --- |
| **Source evidence** | Relevant implementation and configuration inspected. |
| **Diff evidence** | Exact changed-file scope and patch inspected. |
| **Test evidence** | Exact command, complete relevant output, exit code, and results. |
| **Runtime evidence** | Actual behavior observed in a running system. |
| **Security evidence** | Relevant security controls and failure paths verified. |
| **Git evidence** | Commit SHA, push result, remote `origin/main` verification, and working tree status. |

Not every task requires every category; the Architect selects categories matching the task profile and risk. Every claim is classified as:
- **`VERIFIED`:** Directly inspected or independently reproduced.
- **`REPORTED`:** Supplied by the Agent but not independently reproduced.
- **`NOT VERIFIED`:** Insufficient evidence to establish the claim.
- **`NOT APPLICABLE`:** Not relevant to the task profile/scope.

Agent claims must never be promoted automatically to independently verified facts.

---

## 5. Independent Acceptance Standard

The Architect assigns exactly one outcome:
- **`PASS`:** All required criteria and evidence are satisfied.
- **`FAIL`:** A criterion, invariant, scope restriction, or security requirement is violated.
- **`INSUFFICIENT EVIDENCE`:** Required proof is missing or cannot be independently established.

Independent review evaluates: (1) scope integrity, (2) contract compliance, (3) functional correctness, (4) security and architecture constraints, (5) test and evidence sufficiency, (6) documentation consistency, and (7) Git integrity. The Architect must not invent post-hoc criteria merely because extra testing is possible; additional checks are justified only when evidence reveals a concrete risk, inconsistency, or untested critical boundary.

---

## 6. Regression Selection Standard

Regression scope is risk-based and stated explicitly in the Execution Contract:
- **Documentation-only tasks:** No unrelated code regression.
- **Owner Console-only changes:** Owner Console tests, plus Broker regression when Broker behavior or interfaces may be affected.
- **Broker changes:** Broker regression (`phase1.test.js`) and all directly affected integration suites.
- **Cross-component, persistence, concurrency, security, or protocol changes:** Expanded regression across all affected boundaries.

A passing test suite does not prove unrelated functionality or unverified external integrations (`EXT-01`–`EXT-04`).

---

## 7. Corrective Task Standard

When a review results in `FAIL` or `INSUFFICIENT EVIDENCE`:
- Identify the exact failed or unverified criterion.
- Explain the observed evidence and impact.
- Specify the minimum required correction (or missing proof for `INSUFFICIENT EVIDENCE`, without assuming implementation failure).
- Define objective re-acceptance criteria and freeze a new baseline.

Do not restart an entire task when a narrow correction suffices.

---

## 8. Agent Autonomy and Boundaries

- **Agent May:** Choose implementation details within the approved architecture, recommend better designs, identify risks/missing requirements, propose additional tests, and recommend standards updates.
- **Agent May Not:** Approve its own work, redefine acceptance criteria, expand authorized scope, make Owner-level architecture decisions, or treat a recommendation as an approved decision.
- **Separation:** Architect independent review and Owner final acceptance remain separate authorities.

---

## 9. Efficient Review and Communication

- Architect defines test and evidence expectations before execution.
- Agent delivers one consolidated completion report under `reports/agentloop/<TASK-ID>.md`.
- Architect reviews the report and repository evidence independently.
- If requirements are met, issue the next task without repeated confirmation loops within already authorized scope; if correction is required, issue one consolidated corrective task whenever practical.
- Do not request duplicate evidence already available and sufficient in the repository.
