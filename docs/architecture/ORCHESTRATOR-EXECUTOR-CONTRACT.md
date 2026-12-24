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

## 2. Multi-Executor & Multi-Provider Support

- An Orchestrator session may spawn **1..N** nested Executor sessions concurrently (e.g., `Executor-1` on Provider A for backend code, `Executor-2` on Provider B for tests/docs), each bound to its own session ID, optional isolated Git worktree, and explicit permission profile.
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
