# Governance — Orchestrator & Executor Contract

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `7. Orchestrator`, `8. Executor`

---

## 1. Role Separation & Authority Matrix

| Capability | Orchestrator (`7`) | Executor (`8`) | Owner (Human) |
|---|---|---|---|
| Receive & clarify user requests | **YES** | No | Initiates |
| Analyze requirements & create plans | **YES** | No | Approves if policy-gated |
| Assign tasks & spawn nested Executor sessions | **YES** | No | Observes / overrides |
| Edit source code & documentation | No (delegates) | **YES** (within policy) | Approves gated paths |
| Run approved build/test/CLI commands | No (delegates) | **YES** (via Execution Gateway) | Approves gated cmds |
| Produce structured execution evidence | No | **YES** (mandatory) | Inspects |
| Evaluate & accept Executor deliverables | **YES** | **NEVER (no self-approval)** | Final authority |
| Expand permissions or redefine requirements | Escalates to Owner | **PROHIBITED** | **SOLE AUTHORITY** |

---

## 2. Multi-Executor, Subagents, Progressive Roadmap & Architectural Boundaries (`ODD-05`)

- **Agent Instances vs. Role Configurations:** Multiple Agent instances may share the same role configuration (e.g., `Executor-1` and `Executor-2` both using the `Executor` role) while maintaining **independent task context and resource budgets**. Multiple configured roles do **not** guarantee additional provider capacity or free API usage.
- **Workspace Isolation Separation:** `ODD-05` governs workspace and Git isolation (Shared Workspace for Single Executor, Inherit for Read-only Subagents, File Ownership Lock or isolation for write Subagents, isolated Git worktrees by default for Parallel Executors, crash preservation), which is a separate architectural concern from Multi-Agent Orchestration (`7`).
- **Integration & Verification Gate:** Every Agent's changes must be reviewed and verified before integration and must never silently overwrite another Agent's changes.
- **Progressive Multi-Agent Roadmap:**
  1. Single Executor + Subagents *(V1 foundation)*.
  2. Parallel Executors *(V1 foundation)*.
  3. Swarm / Agent Teams *(future roadmap — contracts/foundations only in V1)*.
  4. Advanced Orchestration *(future roadmap — not implemented in V1)*.
- **Reference Boundaries:** Antigravity serves as reference for orchestration patterns, Subagents, Swarm, Teamwork, and task delegation; Claude Code serves as reference for workspace isolation and worktree-based execution; OrcaRouter serves as reference for model routing, cost control, observability, API-key management, and replay — **never** as a replacement for Governance's Orchestrator (`7`) or workspace manager (`15`).
- **Future Agent Resource Manager (Roadmap Capability):** Concurrency and per-Agent/session resource budgets, token and monetary budgets, context budgets and delegation depth, timeouts and cancellation propagation, and model/provider routing with rate-limit awareness.
- Role-to-Provider/Model bindings are configured in **Settings**, never hardcoded.

---

## 3. Formal Delegation & Reporting Contracts

### 3.1 `TaskAssignment` (Orchestrator → Executor)
- `assignmentId`, `correlationId`, `parentSessionId`, `executorSessionId`
- `objective`, `scope`, `nonGoals`, `allowedPaths`, `allowedCommandProfiles`
- `worktreePath` (or workspace root), `acceptanceCriteria`, `timeoutMs`

### 3.2 `ExecutionReport` (Executor → Orchestrator)
- `assignmentId`, `correlationId`, `status` (`COMPLETED` | `FAILED` | `BLOCKED` | `CANCELLED`)
- `summary`, `modifiedFiles[]` (with diff stats), `commandsExecuted[]` (cmd, exitCode, durationMs)
- `evidenceRefs[]`, `unresolvedIssues[]`

### 3.3 Failure & Escalation Rules
- If an Executor hits a permission boundary, missing requirement, or repeated failure (`>= 2` failed attempts), it **must** transition to `BLOCKED` and report to the Orchestrator rather than improvising outside its scope.
- Orchestrator evaluates `ExecutionReport` against `acceptanceCriteria` and either accepts, requests targeted remediation, or escalates to the Owner.
