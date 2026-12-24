# Phase 3 Specification — Orchestrator, Executor & Terminal Supervision

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-04` (Default approval policy), `ODD-05` (Worktree default)

## 1. Objective
Implement the Orchestrator (`7`) and multi-Executor (`8`) role engines together with ConPTY / Windows Job Object Terminal & Process Supervision (`10`) and integrated Terminal / Execution Log panels.

## 2. Scope
- Orchestrator planning, `TaskAssignment` delegation, multi-Executor concurrency, and `ExecutionReport` evaluation.
- Executor execution loop with policy-checked file/command tools and structured evidence generation.
- ConPTY / pipe multiplexing with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, CMD/PowerShell execution, live stdout/stderr streaming, exit codes, durations, timeouts, and cancellation.
- Inline Owner approval prompts for policy-gated actions.

## 3. Dependencies
- Phase 1 (`5`, `6`) and Phase 2 (`1`, `4`, `14`).

## 4. Deliverables
- Orchestrator (`7`), Executor (`8`), Terminal & Process Supervisor (`10`), Integrated Terminal UI.
- Multi-Executor, Job Object cleanup, timeout/cancel, and authority-boundary tests.

## 5. Acceptance Criteria
- Orchestrator can delegate parallel tasks to multiple Executors using different providers/worktrees.
- Executor cannot approve its own work or execute unapproved/outside-root commands.
- Terminal panel streams live stdout/stderr, exit codes, and durations; cancelling terminates the entire Job Object process tree.

## 6. Security Gates
- Strict `Orchestrator` vs `Executor` authority enforcement (`REQ-PRD-016`).
- Command allowlists, sanitized child env vars, and Job Object zero-orphan guarantee.

## 7. Test Strategy
- Multi-Executor concurrency tests, Win32 Job Object process-tree kill tests, timeout/cancel tests, and authority-escalation negative tests.

## 8. Exit Criteria
- 100% Phase 3 tests passing, Independent Architect Review `PASS`, and Owner Phase 3 acceptance.
