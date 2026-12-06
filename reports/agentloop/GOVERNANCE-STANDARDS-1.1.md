# GOVERNANCE-STANDARDS-1.1 — Resolve Regression Policy and Mandatory Reading Inconsistencies

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `fbc07b7dd031981c9aa4cdaaf5bc131b39444320`
- **Profile:** `A — DOCUMENTATION`
- **Governance:** Executed by Antigravity; independent Architect review and final Owner acceptance remain separate.

---

## 1. Architect Findings & Resolutions

### Finding F-01 — Conflicting Regression Requirements (`docs/QUALITY_STANDARDS.md`)
- **Before (line 15):** Unconditionally required both `owner-console.test.js` and `implementation/broker/test/phase1.test.js` (`28/28`) after final code edits, conflicting with `docs/GOVERNANCE_STANDARDS.md` Section 6.
- **After:** Replaced with risk-based regression selection explicitly referencing `GOVERNANCE_STANDARDS.md` Section 6, preserving: (1) no unrelated code regression for documentation-only tasks, (2) Owner Console tests for Owner Console-only changes (plus Broker regression when Broker behavior/interfaces may be affected), (3) Broker regression + affected integration suites for Broker changes, and (4) expanded regression across affected boundaries for cross-component/persistence/concurrency/security/protocol changes.

### Finding F-02 — Mandatory Reading List Incomplete (`docs/DEVELOPMENT_WORKFLOW.md`)
- **Before (lines 17–21):** `Read Before Execution` listed `PROJECT_CONTEXT.md`, `ARCHITECTURE.md`, `GOVERNANCE_RULES.md`, and `QUALITY_STANDARDS.md`, omitting `GOVERNANCE_STANDARDS.md`.
- **After:** Added `docs/GOVERNANCE_STANDARDS.md` to `Read Before Execution`, explicitly identifying it as the operational authority for task profiles, Execution Contracts, baseline freeze, evidence, regression selection, and independent acceptance while keeping all 4 existing documents intact.

---

## 2. Changed Files (`git diff --name-only`)
- `docs/QUALITY_STANDARDS.md`
- `docs/DEVELOPMENT_WORKFLOW.md`
- `reports/agentloop/GOVERNANCE-STANDARDS-1.1.md` (this report)

*(Zero source, test, configuration, dependency, or historical-report changes; `GOVERNANCE-STANDARDS-1.0.md` untouched.)*

---

## 3. Acceptance Criteria Traceability (`AC-01`–`AC-08`)

| AC | Criterion | Evidence |
| --- | --- | --- |
| `AC-01` | No unconditional execution of both suites in `QUALITY_STANDARDS.md` | Replaced line 15 unconditional rule. |
| `AC-02` | Risk-based regression defers to `GOVERNANCE_STANDARDS.md` Sec. 6 | Explicit link + 4 preserved task/component rules in `QUALITY_STANDARDS.md` Sec. 2. |
| `AC-03` | `GOVERNANCE_STANDARDS.md` in mandatory `Read Before Execution` | Added in `DEVELOPMENT_WORKFLOW.md` Sec. 2 with operational authority description. |
| `AC-04` | No contradiction with `GOVERNANCE_RULES.md`, `GOVERNANCE_STANDARDS.md`, `TESTING_AND_EVIDENCE.md` | Verified consistent across all four documents. |
| `AC-05` | Only the 2 authorized canonical docs + this report changed | Verified via `git diff --name-only` pre-commit. |
| `AC-06` | `GOVERNANCE-STANDARDS-1.0.md` and historical reports untouched | Zero modifications under `reports/agentloop/` other than this new report. |
| `AC-07` | Markdown formatting, links, and `git diff --check` valid | `git diff --check` exited `0`. |
| `AC-08` | Committed, pushed to `origin/main`, `HEAD == origin/main`, clean tree | Verified via `git rev-parse HEAD`, `git ls-remote`, and `git status --short`. |
