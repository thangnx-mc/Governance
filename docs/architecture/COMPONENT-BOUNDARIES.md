# Governance — Component Boundaries & Source-Code Replacement Policy

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Modular Dependency Rules

```text
Desktop UI (1)
   └──> Event Bus & Router (14) + ViewModels
           └──> Application Core (2)
                   ├──> Workspace (3), Session (4), Orchestrator (7), Executor (8)
                   ├──> Provider Integration Layer (5) ──> Runtime Adapters (6)
                   ├──> Execution Gateway (9) ──> Permission Engine (16), Terminal (10), File/Worktree (15), Evidence (17)
                   └──> Persistence (19), Config/Secrets (18), Diagnostics (20)

MCP Gateway (11)
   ├──> Mode B Direct Runtime (13) ──> Permission Engine (16), File/Worktree (15), Evidence (17)
   └──> Mode A Broker (12) ──> Authenticated Channel ──> Execution Gateway (9)
```

### Hard Boundary Invariants
1. **UI Never Executes Tools or Touches Secrets:** Desktop UI (`1`) communicates exclusively through typed commands/events with Application Core (`2`) and never spawns shells, reads DPAPI keys, or bypasses Execution Gateway (`9`).
2. **Providers Never Execute Unchecked Side Effects:** Runtime Adapters (`6`) return structured tool-call intents or text streams; every file write, Git mutation, or shell command passes through Execution Gateway (`9`) + Permission Engine (`16`).
3. **Mode B Never Bypasses Execution Policies:** Direct MCP tools (`13`) are strictly read/query/evidence scoped and share the same path-confinement and secret-redaction rules.
4. **No Microservice Bloat:** Components `2`–`10` and `14`–`20` live as cleanly separated modules/libraries within the Desktop Application Core process, using child processes only for supervised terminals (`10`), CLI agent adapters (`6`), and optional external MCP edge/bridge endpoints (`11`).

---

## 2. Source-Code Replacement Policy (Next Implementation Stage)

This documentation task does **not** modify or delete source code. However, the next implementation stage is a **complete source-code replacement** rather than an incremental patch over prior code:

1. **Remove Obsolete Application Source Code:** Remove prior desktop UI, prior core store/registry/inbox implementations, and prior assistant runtime prototypes.
2. **Remove Obsolete MCP Source Code:** Remove prior MCP server, tunnel, and cloud-sync implementations.
3. **Remove Obsolete Tests & Packaging:** Remove automated tests and packaging/installer scripts that only validate obsolete architecture.
4. **Rebuild from New Specifications:** Build the new Desktop Application, Application Core, Provider Integration Layer, Orchestrator/Executor engine, Terminal Supervision, and Hybrid MCP (Mode A + Mode B) cleanly from the greenfield specifications.
5. **No Default Compatibility Layers:** Do not preserve prior implementations through compatibility shims unless the Owner explicitly approves a specific exception.
