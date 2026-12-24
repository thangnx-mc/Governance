# Phase 4 Specification — Execution Gateway, Orchestrator/Executor, Terminal & Live App-Backed MCP

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** None (`ODD-04` and `ODD-05` decided)

## 1. Objective
Implement the Orchestrator (`7`) and multi-Executor (`8`) role engines, ConPTY / Windows Job Object Terminal & Process Supervision (`10`), Integrated Terminal / Execution Log UI, and wire the real Desktop App Execution Gateway (`9`) to the Phase 1 MCP Request Broker (`12`) to complete live **Mode A App-Backed Execution**.

## 2. Scope
- Orchestrator planning, `TaskAssignment` delegation, multi-Executor concurrency, and `ExecutionReport` evaluation.
- Executor execution loop with policy-checked file/command tools and structured evidence generation.
- ConPTY / pipe multiplexing with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, CMD/PowerShell execution, live stdout/stderr streaming, exit codes, durations, timeouts, and cancellation.
- `ODD-05` Adaptive Workspace Isolation (B+): Shared workspace for Single Executor, workspace inheritance for Read-only Subagents, atomic SQLite File Ownership Lock (`agentId`, `sessionId`, `workspaceId`, `canonicalPath`, `acquiredAtUtc`, `heartbeatAtUtc`, `leaseMs`, `status`) with active-owner release protection, corroborated crash/stale-lock recovery (never timeout alone), isolation fallback when ownership cannot be established, isolated Git worktree by default for Parallel Executors, crash preservation (never auto-delete uncommitted work), review/verify integration gate (no silent overwrites), and Stage 1–2 progressive foundations/contracts (no full Swarm/advanced orchestration in V1).
- Distinguish Agent Instances from Role Configurations (independent task context and resource budgets per instance; multiple roles do not imply extra provider capacity).
- Unified `ODD-04` permission engine (`Review` | `Auto` | `Turbo` with `Allow`/`Ask`/`Deny` rules, Owner ceiling, immutable `Deny`, independent sandbox, Owner Kill Switch, `Turbo` non-bypass invariants, and two-level Global Default + Per-Chat Override persistence) plus inline Owner approval prompts for policy-gated actions.
- Live authenticated App channel connecting Desktop App Execution Gateway (`9`) to MCP Request Broker (`12`) for `submit_work_request`, `apply_app_code_change`, and `get_execution_status` with positive timing margin.

## 3. Dependencies
- Phase 1 (`11`, `12`), Phase 2 (`5`, `6`), Phase 3 (`1`, `4`, `14`), with `ODD-04` and `ODD-05` decided.

## 4. Deliverables
- Orchestrator (`7`), Executor (`8`), Terminal & Process Supervisor (`10`), Integrated Terminal UI, and live Desktop App ↔ MCP Mode A integration.
- Multi-Executor, Job Object cleanup, timeout/cancel, authority-boundary, and live Mode A App-backed E2E tests.

## 5. Acceptance Criteria
- Orchestrator delegates parallel tasks to multiple Executors using different providers/worktrees.
- Executor cannot approve its own work or execute unapproved/outside-root commands.
- Terminal panel streams live stdout/stderr, exit codes, and durations; cancelling terminates the entire Job Object process tree.
- External AI client (e.g., ChatGPT Web) submits Mode A work/code requests through MCP and receives real Desktop App execution results and evidence without manual CMD copy-paste.

## 6. Security Gates
- Strict `Orchestrator` vs `Executor` authority enforcement (`REQ-PRD-016`); `Turbo` mode never bypasses security boundaries, immutable `Deny` rules, or sandbox enforcement; command allowlists; sanitized child env vars; server-side Mode A authorization.

## 7. Test Strategy
- Multi-Executor concurrency tests, File Ownership Lock & crash-preservation tests, integration-gate no-overwrite tests, Win32 Job Object process-tree kill tests, authority-escalation & `Turbo`-boundary negative tests, two-level permission persistence/inheritance tests, and live Mode A App-backed MCP E2E verification.

## 8. Exit Criteria
- 100% Phase 4 tests + live Mode A App-backed E2E passing, Independent Architect Review `PASS`, and Owner Phase 4 acceptance.
