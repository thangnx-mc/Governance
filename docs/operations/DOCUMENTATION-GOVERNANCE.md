# Documentation Governance Standard

**Owner:** Project Owner  
**Purpose:** Canonical documentation hierarchy, authority rules, quality standards, naming conventions, cross-reference discipline, and archival/supersession rules for Governance.  
**Status:** `AUTHORITATIVE`  
**Authority:** `DEC-019`, `ADR-016`  
**Last Updated:** `2026-12-23`

---

## 1. Purpose and Scope

This standard governs all documentation under `C:\PROJECT\Governance\docs\` and `C:\PROJECT\Governance\reports\`. It ensures there is a **single authoritative source of truth** for every decision category while preserving historical traceability and preventing conflicting or orphaned specifications.

---

## 2. Status and Authority

- **Status:** `AUTHORITATIVE` (`DEC-019`, `ADR-016`).
- **Git Exchange Channel:** Until `GOV-P1-4` (ChatGPT Web MCP connectivity) and official Governance app readiness are verified, **Git** (`origin/main`) is the authoritative documentation and review exchange channel (`ADR-003`). Chat messages are never authoritative project state.

---

## 3. Canonical Documentation Hierarchy (Single Source of Truth)

| Tier | Document Class | Canonical Path(s) | Authoritative For |
|---|---|---|---|
| **1** | **Product Requirements** | `docs/product/PRODUCT-CONSTITUTION.md`, `PRODUCT-REQUIREMENTS.md`, `USER-EXPERIENCE-PRINCIPLES.md` | **What** Governance must do, non-negotiable product boundaries, and UX standards. |
| **2** | **Target Architecture** | `docs/architecture/TARGET-ARCHITECTURE.md`, `MVP-CONTRACTS-AND-CONNECTIVITY.md`, `COMPONENT-BOUNDARIES.md`, `DATA-AND-STORAGE-ARCHITECTURE.md`, `SECURITY-AND-PERMISSION-MODEL.md` | **How** the system is structured, component boundaries, technical contracts, storage, and security model. |
| **3** | **ADRs & Decision Log** | `docs/decisions/ADR-INDEX.md`, `docs/decisions/DECISION-LOG.md` | **Why** architectural/operational decisions were made and **which** decisions are Owner-approved vs. pending/recommended. |
| **4** | **Phase Plan, Roadmap & Backlog** | `docs/planning/ROADMAP.md`, `PHASE-PLAN.md`, `FUTURE-IMPLEMENTATION-BACKLOG.md` | Project sequence, dependencies, entry/exit gates, future backlog, and current Phase status. |
| **5** | **Phase Specifications** | `docs/planning/phases/PHASE-*.md`, `docs/planning/GOV-*.md` | Detailed requirements, scope, non-goals, and acceptance criteria for an approved major Phase (or consolidated proposal). |
| **6** | **Operational Standards** | `docs/operations/OPERATING-RULES.md`, `DEVELOPMENT-WORKFLOW.md`, `DOCUMENTATION-GOVERNANCE.md`, `AGENT-EXECUTION-POLICY.md`, `MCP-ACCESS-POLICY.md`, `PROJECT-LIFECYCLE.md`, `TASK-CONTRACT.md` | **How** Agents plan, execute, verify, report, recover, and manage documentation. |
| **7** | **Evidence & Completion Reports** | `reports/*.md`, `reports/p1/*.md`, `reports/research/*.md`, `reports/reset/*.md`, `reports/environment/*.md` | **What actually happened**, exact commit SHAs, test/verification results, and review evidence. |

**Rule:** Do not duplicate requirements, architecture, or roadmaps across multiple tiers. Reference the authoritative tier using relative Markdown links. Documenting an item in Tier 4 (`FUTURE-IMPLEMENTATION-BACKLOG.md`) or Tier 5 does **not** authorize implementation without explicit Owner approval recorded in Tier 3 (`DECISION-LOG.md`).

---

## 4. Document Quality Requirements

Every active operational specification and Phase specification must clearly identify, where applicable:

1. **Purpose and scope**
2. **Status and authority**
3. **Requirements and expected behavior**
4. **Architectural boundaries**
5. **Dependencies and prerequisites**
6. **Constraints and prohibited actions**
7. **Acceptance criteria**
8. **Verification and evidence requirements**
9. **Failure handling and recovery**
10. **Escalation conditions**
11. **Related authoritative documents**

---

## 5. Status, Naming, and Identifier Conventions

### 5.1 Non-Interchangeable Status Labels
Use exact, non-interchangeable status labels:
- `AUTHORITATIVE` — Current binding canonical standard or contract.
- `OWNER APPROVED` / `OWNER ACCEPTED & CLOSED` — Explicitly approved by Project Owner in Git/`DECISION-LOG.md`.
- `PROPOSED` / `SPEC PREPARED — PENDING REVIEW & OWNER AUTHORIZATION` — Drafted specification awaiting review and Owner authorization.
- `IMPLEMENTED` / `TESTED` / `INDEPENDENT REVIEW PASS` / `COMPLETE` — Technical/review milestones (never equated with `OWNER APPROVED`).
- `ON HOLD` — Temporarily deferred by Owner decision (`DEC-013`), not cancelled, not authorized.
- `NOT AUTHORIZED` / `NOT VERIFIED` / `UNKNOWN` / `PENDING REVIEW` / `PENDING OWNER APPROVAL` / `PARTIAL` / `BLOCKED` — Fail-closed incomplete or awaiting-action states.
- `SUPERSEDED` / `ARCHIVED` — Historical reference only; not operationally authoritative.

### 5.2 Naming & Identifier Conventions
- **Tasks / Phases (`ADR-019`):** Major Phases use **numeric-only** identifiers (`Phase 1`, `Phase 2`, `Phase 3`, `Phase 4`); internal tasks use `GOV-<PHASE>-<ID>` (e.g., `GOV-P1-4`, `GOV-PHASE-PLAN-REBASELINE-01`).
- **Decisions & Records:** `ADR-NNN`, `DEC-NNN`, `REC-NNN`, `MVP-NN`, `NFR-NN`.
- **Filenames:** `UPPER-KEBAB-CASE.md` for canonical docs and reports (preserving existing `docs/README.md` filename), with consolidated Major Phase specifications named `docs/planning/phases/PHASE-<N>-SPEC.md` (`PHASE-1-SPEC.md`, `PHASE-2-SPEC.md`).

---

## 6. Cross-Reference, Update, and Traceability Rules

1. **Update Living Docs In Place:** Tiers 1–6 are updated in place when Owner decisions change. Every change must update `Last Updated` and maintain consistency with [ADR Index](../decisions/ADR-INDEX.md) and [Decision Log](../decisions/DECISION-LOG.md).
2. **Preserve Historical Evidence:** Tier 7 completion and research reports are immutable historical records of what occurred under the workflow active at that time. **Never** rewrite historical reports to pretend they originally followed a newer process.
3. **Link Verification:** All relative Markdown links in active `docs/` and new `reports/` must resolve to existing files (`0` broken links).

---

## 7. Legacy, Supersession, and Archival Rules

Before archiving or removing any redundant, outdated, or superseded document:
1. **Inspect for Unique Information:** Verify whether the file contains unique historical evidence, measurements, or decision lineage.
2. **Identify Authoritative Replacement:** Record which canonical document replaces it.
3. **Mark & Archive:** Mark superseded documents clearly (`SUPERSEDED` / `ARCHIVED`) and place historical artifacts under `docs/archive/` or `reports/archive/` rather than deleting them when they hold historical value.
4. **Safe Deletion Only:** Remove files only when they are demonstrably redundant and safe to remove. Never delete protected project data, `implementation/broker/state/`, `C:\PROJECT\broker-test`, evidence artifacts, or unique historical records merely to make the tree look cleaner.

---

## 8. Related Authoritative Documents

- [Canonical Documentation Index](../README.md)
- [Development Workflow](DEVELOPMENT-WORKFLOW.md)
- [Operating Rules](OPERATING-RULES.md)
- [Phase Plan](../planning/PHASE-PLAN.md)
- [ADR Index](../decisions/ADR-INDEX.md)
- [Decision Log](../decisions/DECISION-LOG.md)
