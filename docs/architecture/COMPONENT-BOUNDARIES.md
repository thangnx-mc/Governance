# Governance — Component Boundaries & Legacy Migration Plan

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

## 2. Legacy Source Code Deprecation & Migration Plan

Existing files under `implementation/` belong to pre-greenfield V1 and V2 prototypes. Under `GOV-FULL-GREENFIELD-REBASELINE-AND-ARCHITECTURE-01`, **zero source code is deleted or modified during the documentation rebaseline**. During future implementation phases, legacy directories follow this disposition:

| Legacy Path | Prior Role | Greenfield Disposition | Rationale |
|---|---|---|---|
| `implementation/broker/`, `implementation/desktop/`, `implementation/extension-host/`, `implementation/owner-console/`, `implementation/browser-extension/` | Legacy V1 system | **DEPRECATE & ARCHIVE / RETIRE** after Owner confirms no live V1 dependency | Superseded by greenfield Workspace & Hybrid MCP |
| `implementation/v2/desktop/` | Pre-greenfield WPF MVP | **REWRITE / REPLACE** in Phase 2 | Old dashboard/tab UI is incompatible with new chat-centric Split View workspace |
| `implementation/v2/core/` | Pre-greenfield JSON file store, registry, inbox, evidence | **REDESIGN & MIGRATE** in Phase 0 | Retain proven security patterns (path confinement, symlink checks, DPAPI/SID ACLs, redaction); replace flat JSON inbox/tasks with greenfield SQLite WAL + session/workspace engine |
| `implementation/v2/mcp/` & `implementation/v2/mcp-cloud/` | Pre-greenfield 9-tool MCP + Cloudflare Worker + Local Agent | **REDESIGN & REBUILD** in Phase 5 | Retain proven OAuth 2.1 PKCE, origin guard, atomic D1 sync, and quota-protection patterns; rebuild around Mode A App-backed Broker + Mode B Direct tools |
| `implementation/v2/cua-prototype/` | Background CUA UIA test driver | **RETAIN AS TEST UTILITY (OPTIONAL)** | Useful for automated GUI acceptance testing in Phase 6; not a runtime product dependency |
| `implementation/v2/assistant-prototype/` | Hermes sidecar & resource admission prototype | **ARCHIVE / HOLD** | Internal AI Assistant is `DEFERRED`; Windows Job Object supervisor pattern may inform Component `10` |
