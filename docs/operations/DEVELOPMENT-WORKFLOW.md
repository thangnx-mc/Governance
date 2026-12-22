# Development Workflow — Phase-Based Autonomous Execution

**Owner:** Project Owner  
**Purpose:** Canonical operational specification for Phase-Based Autonomous Execution with Orchestrator + Executor role separation, Phase-end-only remote Git pushes, and independent Phase review.  
**Status:** `AUTHORITATIVE`  
**Authority:** `DEC-019`, `ADR-016`  
**Last Updated:** `2026-12-23`

---

## 1. Purpose and Scope

This document defines the binding development workflow for Governance. It replaces fragmented task-by-task Owner approval cycles with **Phase-Based Autonomous Execution** using separated **Orchestrator** and **Executor** responsibilities, followed by independent Architect review and Owner acceptance at the major-Phase boundary.

This specification governs **development-time execution** using the authorized Antigravity Desktop Agent environment. It is distinct from Governance's **future product runtime** multi-agent architecture ([Target Architecture §4](../architecture/TARGET-ARCHITECTURE.md), `ADR-017`).

---

## 2. Status and Authority

- **Status:** `AUTHORITATIVE` (Owner-approved via `DEC-019`, `ADR-016`).
- **Scope & Naming (`ADR-019`, `DEC-020`):** All Governance development phases use **numeric-only Major Phase identifiers** (`Phase 1`, `Phase 2`, `Phase 3`, `Phase 4`) under `C:\PROJECT\Governance`. Alphabetic Major Phase identifiers are prohibited; internal task IDs (`GOV-P1-4`, `GOV-P2-1..7`) remain inside Phase specifications for traceability only.
- **Binding Executor Rule:** **Antigravity Desktop Agent** remains the sole authorized development Executor until the Governance application reaches its basic officially accepted release (`ADR-002`, `DEC-002`). Do not replace it with Antigravity CLI.

---

## 3. Requirements and Expected Behavior

### 3.1 Eight-Step Major-Phase Lifecycle

The standard development lifecycle is:

1. **Architecture and Phase Planning** — Align roadmap, dependencies, and entry/exit gates in [Phase Plan](../planning/PHASE-PLAN.md) and [Roadmap](../planning/ROADMAP.md).
2. **Complete Phase Specification and Documentation** — Produce a complete, self-contained Phase specification with scope, non-goals, boundaries, acceptance criteria, and verification requirements.
3. **Independent Review and Owner Approval of the Phase Specification** — Independent Architect reviews the Phase specification; Owner explicitly approves the Phase before execution begins.
4. **Autonomous Phase Execution by the Agent** — Orchestrator + Executor autonomously decompose, implement, test, diagnose, remediate, and verify all internal tasks until approved acceptance criteria are met.
5. **Phase Completion, Evidence Consolidation, and Git Commit/Push** — Run final verification, consolidate implementation and documentation changes, create the Phase commit, and push once to `origin/main`.
6. **Independent Architect Review** — External Architect/Reviewer independently inspects the pushed commit, diff, reports, and evidence.
7. **Owner Acceptance** — Owner explicitly accepts (or rejects/requests remediation for) the completed Phase in Git/[Decision Log](../decisions/DECISION-LOG.md).
8. **Proceed to the Next Major Phase** — Advance only after explicit Owner acceptance of the Phase or gate.

The **major Phase** is the primary unit of Owner approval and independent review. Internal implementation tasks, subtasks, testing activities, and remediation cycles are managed autonomously inside an approved Phase without separate Owner approvals unless an escalation condition (Section 10) is triggered.

### 3.2 Orchestrator + Executor Role Separation

#### Orchestrator Responsibilities
- Read and understand all approved Phase specifications and relevant canonical project documentation.
- Decompose the approved Phase into internal tasks, dependencies, execution order, and internal checkpoints.
- Delegate implementation work to the Executor with clear task boundaries and acceptance checks.
- Independently inspect and evaluate Executor results against approved acceptance criteria — **never** merely accept Executor self-reported success.
- Request corrections and repeat verification whenever defects, gaps, or unverified claims are found.
- Maintain Phase-level progress, risks, decisions, and evidence.
- Consolidate the final Phase completion report.

#### Executor Responsibilities
- Implement assigned internal tasks within the approved Phase scope.
- Inspect relevant source code and existing architecture before modifying files.
- Run builds, tests, and applicable verification procedures.
- Diagnose and remediate implementation failures.
- Update documentation assigned by the Orchestrator.
- Return verifiable, observed results and evidence paths.

#### Observed Antigravity Environment Capabilities & Limitations (`[FACT]`)
- **Supported Separation:** Antigravity Desktop Agent supports two-phase **Plan Mode / Execute Mode** separation (planning model authors and verifies the plan; `exit_plan_mode` hands execution to the execution model; `enter_plan_mode` returns control on blockers or review checkpoints) and bounded subagent delegation via `invoke_subagent` (including read-only `research` subagents for independent verification, `self`, `browser`, and custom subagents).
- **Documented Limitation:** The current Antigravity Desktop Agent environment does **not** run autonomous unattended background multi-agent loops (`ADR-014`), and read-only subagents cannot push to Git or mutate production state. Where full concurrent multi-agent orchestration is unavailable, the Agent uses Plan/Execute separation plus read-only `research` verification subagents as the closest supported configuration and never claims unsupported multi-agent behavior.

### 3.3 Autonomous Execution Authority

Within an Owner-approved Phase specification, the Agent may autonomously:
- Decompose work into smaller internal tasks.
- Decide internal task ordering and implementation details.
- Refactor internal implementation when necessary to satisfy the approved design.
- Run builds, tests, and diagnostics.
- Fix defects and repeat verification.
- Update relevant documentation within Phase scope.
- Maintain internal local checkpoints and recovery points.
- Continue remediation until approved acceptance criteria are met.

---

## 4. Architectural Boundaries

1. **Development-Time vs. Runtime Separation:** Antigravity's Plan/Execute and subagent tooling is the **development-time** workflow. Governance's **future product runtime** Orchestrator + Executor model ([Target Architecture §4](../architecture/TARGET-ARCHITECTURE.md), `ADR-017`) places Governance Core as the sole authoritative control plane over replaceable model/provider/agent adapters.
2. **Legacy Freeze:** Frozen v1 `implementation/` and `%LOCALAPPDATA%\Governance` production runtime remain isolated (`ADR-004`).
3. **Core Authority:** No development task may weaken Governance Core's task, authorization, approval, or audit boundaries.

---

## 5. Dependencies and Prerequisites

- Approved Phase specification recorded in [Phase Plan](../planning/PHASE-PLAN.md) and [Decision Log](../decisions/DECISION-LOG.md).
- Clean baseline `HEAD == origin/main` recorded before Phase execution starts.
- Applicable operational policies read before execution ([Operating Rules](OPERATING-RULES.md), [Agent Execution Policy](AGENT-EXECUTION-POLICY.md), [MCP Access Policy](MCP-ACCESS-POLICY.md), [Documentation Governance](DOCUMENTATION-GOVERNANCE.md)).

---

## 6. Constraints and Prohibited Actions

The Agent must **never** silently:
1. Change product requirements or acceptance criteria.
2. Change approved architectural boundaries or security assumptions.
3. Expand the Phase scope materially.
4. Introduce new external dependencies or paid services.
5. Modify protected user data or resources outside the approved scope (including `implementation/broker/state/`, `C:\PROJECT\broker-test`, and live `%LOCALAPPDATA%\Governance\v2\inbox.json`).
6. Bypass Core authorization, approval, or audit boundaries.
7. Claim completion without sufficient observed evidence.

---

## 7. Acceptance Criteria

A Phase is eligible for `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE` only when:
- All approved Phase acceptance criteria are satisfied with observed verification evidence.
- Orchestrator-level independent inspection has verified Executor outputs (no self-reported-only passes).
- Canonical documentation and completion reports are reconciled and consistent.
- Protected state is verified untouched.
- A single consolidated Phase commit is pushed to `origin/main` with `HEAD == origin/main` and a clean tracked working tree.

---

## 8. Verification and Evidence Requirements

- Record exact commands run, observed pass/fail counts, and file/evidence paths.
- Classify claims honestly (`[FACT]`, `[OBSERVATION]`, `[UNKNOWN]`, `[REQUIRES EXTERNAL VERIFICATION]`); never mark a Phase `OWNER APPROVED` without explicit Owner approval.
- Report baseline SHA, final commit SHA, parent SHA, test results, and evidence locations in the Phase completion report.
- **Review-Efficient Requirement Traceability Matrix (Mandatory in Every Phase Completion Report):**
  Every future Phase completion report MUST include a requirement traceability matrix in the following format:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-001` | Explicit expected behavior | `PASS`/`FAIL`/`BLOCKED` | Evidence path | Test/method |

  - Every acceptance criterion in the Phase specification MUST appear in the matrix (no missing or silently omitted criteria).
  - Every `PASS` MUST cite an actual observed artifact; unverified behavior MUST remain `UNKNOWN` or `NOT VERIFIED`; any `FAIL` or `BLOCKED` entry MUST include reason and impact.
  - Agent self-review/Orchestrator inspection MUST remain explicitly distinguishable from independent Architect review, and Owner acceptance remains a separate final gate.

---

## 9. Failure Handling, Recovery, and Git Policy

### 9.1 Internal Checkpoints & Recovery
- During Phase execution, maintain local recoverable working states and internal checkpoints so failed work can be diagnosed and rolled back cleanly.
- If a remediation attempt fails twice or hits a design ambiguity, return to Plan Mode (`enter_plan_mode`) rather than guessing.

### 9.2 Phase-End-Only Remote Git Push Policy (`[BINDING]`)
- **Do NOT push intermediate Phase work** to `origin/main`. Incomplete Phase commits must not be exposed on the remote review branch.
- **At major Phase completion only:**
  1. Run required final verification.
  2. Consolidate implementation and documentation changes.
  3. Create the final Phase commit.
  4. Push the completed Phase to `origin/main`.
  5. Verify `HEAD == origin/main` and tracked working tree is clean (`git status --short` empty).
  6. Report baseline SHA, final commit SHA, parent relationship, test results, and evidence locations.
- **Never** merge, switch branches, rewrite shared history, or push unrelated changes without explicit Owner authorization.

---

## 10. Escalation Conditions

Stop affected work and escalate to the Owner/Architect immediately when encountering:
1. Conflicting or materially incomplete specifications.
2. Decisions requiring product or architectural approval.
3. Security boundary changes.
4. Material dependency, licensing, or infrastructure changes.
5. Protected data risks.
6. An acceptance criterion that cannot reasonably be achieved within the approved design.
7. A need to change scope or make an irreversible decision outside existing authority.

When escalating, present the exact conflict, alternatives, impact, and recommended decision rather than interrupting the Owner for routine implementation choices already covered by approved documentation.

---

## 11. Related Authoritative Documents

- [Operating Rules](OPERATING-RULES.md)
- [Agent Execution Policy](AGENT-EXECUTION-POLICY.md)
- [Documentation Governance](DOCUMENTATION-GOVERNANCE.md)
- [Project Lifecycle](PROJECT-LIFECYCLE.md)
- [Task Contract](TASK-CONTRACT.md)
- [Phase Plan](../planning/PHASE-PLAN.md)
- [Target Architecture](../architecture/TARGET-ARCHITECTURE.md)
- [ADR Index](../decisions/ADR-INDEX.md)
- [Decision Log](../decisions/DECISION-LOG.md)
