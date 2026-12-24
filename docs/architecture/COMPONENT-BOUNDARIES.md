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
   ├──> Direct MCP Runtime (13A: Read + Bounded Doc Edit) ──> Permission Engine (16), File/Worktree (15), Evidence (17)
   ├──> Direct MCP Validation Runtime (13B: Predefined Profiles) ──> Permission Engine (16), Terminal Supervisor (10), Evidence (17)
   └──> Mode A Broker (12) ──> Authenticated Channel ──> Desktop App Execution Gateway (9)
```

### Hard Boundary Invariants
1. **UI Never Executes Tools or Touches Secrets:** Desktop UI (`1`) communicates exclusively through typed commands/events with Application Core (`2`) and never spawns shells, reads DPAPI keys, or bypasses Execution Gateway (`9`).
2. **Providers Never Execute Unchecked Side Effects:** Runtime Adapters (`6`) return structured tool-call intents or text streams; every file write, Git mutation, or shell command passes through Execution Gateway (`9`) + Permission Engine (`16`).
3. **Direct MCP vs. General Source Implementation:** Direct MCP (`13A`/`13B`) supports bounded documentation mutations (`allowedDocRoots`) and predefined validation profiles, sharing the exact same Permission Engine (`16`), File/Worktree (`15`), and Evidence (`17`) contracts. General source-code implementation and arbitrary/Executor workflows require **Mode A** through the Desktop App Execution Gateway (`9`) and Orchestrator/Executor (`7`/`8`).
4. **Independent Testability Before Desktop App:** MCP Gateway (`11`), Direct MCP Runtime (`13A`), Direct Validation Runtime (`13B`), and Mode A Request Broker (`12` contract + `APP_OFFLINE` fail-closed behavior) are built and independently tested in **Phase 1** before the Desktop App exists. Live App-backed E2E completes in **Phase 4** once the Desktop App Execution Gateway (`9`) is online.
5. **No Microservice Bloat (Single Node.js/TS V1 Core):** In V1 (`ODD-02`), Core modules (`2`–`10`, `14`–`20`), MCP (`11`–`13`), and Provider Adapters (`5`–`6`) run on one **Node.js / TypeScript Core Runtime** with explicitly scoped Windows native helpers (`10`, `18`), and **React + TypeScript** (`ODD-01`, Electron vs. Tauri host open) for Desktop UI (`1`). There is **no .NET Core runtime or .NET/Node IPC in V1** (future V2 hybrid architecture is roadmap-only). Child processes are used strictly for supervised terminals (`10`), CLI adapters (`6`), scoped native helpers, and local loopback MCP server processes (`11`).

---

## 2. Source-Code Replacement Policy (Next Implementation Stage)

This documentation task does **not** modify or delete source code. However, the next implementation stage is a **complete source-code replacement** rather than an incremental patch over prior code:

1. **Remove Obsolete Application Source Code:** Remove prior desktop UI, prior core store/registry/inbox implementations, and prior assistant runtime prototypes.
2. **Remove Obsolete MCP Source Code:** Remove prior MCP server, tunnel, and cloud-sync implementations.
3. **Remove Obsolete Tests & Packaging:** Remove automated tests and packaging/installer scripts that only validate obsolete architecture.
4. **Rebuild from New Specifications:** Build the new Desktop Application, Application Core, Provider Integration Layer, Orchestrator/Executor engine, Terminal Supervision, and Hybrid MCP (Mode A + Mode B) cleanly from the greenfield specifications.
5. **No Default Compatibility Layers:** Do not preserve prior implementations through compatibility shims unless the Owner explicitly approves a specific exception.
