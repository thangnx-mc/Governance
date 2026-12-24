# Governance — Agent Execution Policy

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Development-Time vs. Runtime Multi-Agent Separation

- **Development-Time:** While Governance is being built, the authorized Coding Agent (e.g., Antigravity Desktop Agent) acts as the development-time Executor under Owner Phase authorization and Independent Architect review.
- **Product Runtime:** Inside the Governance Desktop Application, **Orchestrator (`7`)** and **Executor (`8`)** are configurable workspace roles backed by any Owner-configured provider/runtime adapter (`CLI`, `API`, `MCP`, or `Custom`).

## 2. Runtime Executor Constraints

1. Executors operate strictly within their assigned `TaskAssignment` (`allowedPaths`, `allowedCommandProfiles`, `worktreePath`, `timeoutMs`).
2. Executors must never approve their own deliverables, modify permission policies, or bypass Execution Gateway (`9`).
3. On repeated failure (`>= 2` attempts) or policy block, Executors must halt, emit a `BLOCKED` `ExecutionReport`, and escalate to the Orchestrator.
