# Governance — Target Architecture

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Scope:** Complete 20-Component Modular Architecture for Governance Multi-Provider AI Agent Workspace

---

## 1. Architectural Philosophy

Governance uses a **modular monolith + isolated execution/MCP boundary** architecture on a **single Node.js / TypeScript Core Runtime (`ODD-02`)** paired with a **React + TypeScript Desktop UI (`ODD-01`; Electron vs. Tauri host container open)** — with no .NET Core runtime or .NET/Node IPC in V1:
- **In-Process Core Modules** inside the Node.js/TypeScript Application Core for low-latency session management, orchestration, unified `Review`/`Auto`/`Turbo` permission evaluation (`ODD-04`), state persistence, and event streaming (avoiding premature microservices).
- **Process-Isolated Boundaries** strictly where OS security or external connectivity requires them:
  1. **Supervised Child Processes & Scoped Windows Native Boundaries** (ConPTY / Windows Job Objects / DPAPI / NTFS ACL helpers) for Executor terminals, build/test runners, and CLI-based AI agents.
  2. **Local Hybrid MCP Gateway & Server** for external AI clients (ChatGPT Web, external MCP clients) bound to loopback with OAuth 2.1 + PKCE, App-backed Request Broker, and an Owner-managed secure tunnel for remote ingress (`ODD-03`).

---

## 2. System Topology (All 20 Components)

```mermaid
flowchart TB
  subgraph UI["1. Desktop Application (Windows UI Shell)"]
    Chat["Primary Chat & Split View"]
    TermUI["Integrated Terminal & Log Viewer"]
    DiffUI["File & Change Inspector"]
    Settings["Settings (Providers, Models, Roles, Policies)"]
  end

  subgraph Core["2. Application Core"]
    WS["3. Workspace & Project Management"]
    Sess["4. Session & Nested Session Management"]
    Orch["7. Orchestrator"]
    Exec["8. Executor"]
    Router["14. Event Streaming & Message Routing"]
    Perm["16. Permission & Authorization System"]
    Evid["17. Evidence & Audit System"]
    Cfg["18. Configuration & Secrets Management"]
    Persist["19. Persistence & Recovery"]
    Diag["20. Logging, Diagnostics & Observability"]
  end

  subgraph Providers["Provider & Runtime Layer"]
    PIL["5. Provider Integration Layer (Capability Discovery)"]
    Adapters["6. Agent Runtime Adapters (CLI | API | MCP | Custom)"]
  end

  subgraph ExecLayer["Execution & Isolation Layer"]
    GW["9. Execution Gateway"]
    Term["10. Terminal & Process Supervision (ConPTY + Job Objects)"]
    FW["15. File & Worktree Management"]
  end

  subgraph MCPLayer["11. MCP Gateway & Server"]
    Broker["12. App-Backed MCP Request Broker (Mode A)"]
    Direct["13A. Direct MCP Runtime (Read + Bounded Doc Edit)"]
    DirectVal["13B. Direct MCP Validation Runtime (Predefined Profiles)"]
  end

  ExtAI["External AI Clients (ChatGPT Web / MCP Clients)"]
  Tunnel["Owner-Managed Secure Tunnel (Transport Only)"]

  UI <--> Router
  Orch <--> Sess
  Exec <--> Sess
  Orch <--> Exec
  Orch --> PIL
  Exec --> PIL
  PIL --> Adapters
  Exec --> GW
  GW --> Perm
  GW --> Term
  GW --> FW
  GW --> Evid
  Core --> Persist
  Core --> Cfg
  Core --> Diag

  ExtAI <-->|"HTTPS / OAuth 2.1 + PKCE"| Tunnel
  Tunnel <-->|"Loopback 127.0.0.1"| MCPLayer
  Broker <-->|"Authenticated Local App Channel"| GW
  Direct --> Perm
  Direct --> FW
  Direct --> Evid
  DirectVal --> Perm
  DirectVal --> Term
  DirectVal --> Evid
```

---

## 3. Complete 20-Component Ownership & Responsibility Matrix

| # | Component | Owner / Boundary | Primary Responsibilities | Detailed Spec |
|---|---|---|---|---|
| 1 | **Desktop Application** | UI Process | Chat-centric shell, Split View, session tree, terminal/diff panels, Settings UI (no provider cards on main chat) | [UX Principles](../product/USER-EXPERIENCE-PRINCIPLES.md) |
| 2 | **Application Core** | Core Host | Composition root, lifecycle management, startup/shutdown orchestration, health aggregation | [Component Boundaries](COMPONENT-BOUNDARIES.md) |
| 3 | **Workspace & Project Management** | Core Module | Project registration, canonical root resolution, workspace metadata, active workspace switching | [Component Boundaries](COMPONENT-BOUNDARIES.md) |
| 4 | **Session & Nested Session Management** | Core Module | Root/nested/forked sessions, turn history, parent-child links, worktree group binding | [Session & Comm](SESSION-AND-MULTI-AGENT-COMMUNICATION.md) |
| 5 | **Provider Integration Layer** | Core Module | Provider registry, capability discovery (`IProviderAdapter`), normalized request/stream translation | [Provider Integration](PROVIDER-AND-RUNTIME-INTEGRATION.md) |
| 6 | **Agent Runtime Adapters** | Adapter Modules | Concrete adapters for CLI agents, API model providers, MCP agents, and custom runtimes | [Provider Integration](PROVIDER-AND-RUNTIME-INTEGRATION.md) |
| 7 | **Orchestrator** | Core Role Engine | User intent analysis, planning, task delegation, multi-session coordination, evidence evaluation | [Orchestrator-Executor](ORCHESTRATOR-EXECUTOR-CONTRACT.md) |
| 8 | **Executor** | Core Role Engine | Task execution, approved command/file actions, build/test execution, evidence reporting | [Orchestrator-Executor](ORCHESTRATOR-EXECUTOR-CONTRACT.md) |
| 9 | **Execution Gateway** | Core Security Gate | Single choke point for all file mutations, commands, and Mode A MCP dispatches | [Security Model](SECURITY-AND-PERMISSION-MODEL.md) |
| 10 | **Terminal & Process Supervision** | OS Isolation Layer | ConPTY/pipes, Windows Job Objects (`KILL_ON_JOB_CLOSE`), stdout/stderr streaming, timeout/cancel | [Terminal Supervision](TERMINAL-AND-PROCESS-SUPERVISION.md) |
| 11 | **MCP Gateway & Server** | External Interface | Streamable HTTP / stdio MCP transport, OAuth 2.1 + PKCE, Origin/Host guard, tool routing | [MCP Architecture](MCP-ARCHITECTURE-AND-CONTRACT.md) |
| 12 | **App-Backed MCP Request Broker** | MCP Mode A | Enqueues, correlates, and routes Mode A requests to Desktop App Execution Gateway | [MCP Architecture](MCP-ARCHITECTURE-AND-CONTRACT.md) |
| 13 | **Direct MCP Tool & Validation Runtimes** | MCP Mode B | `13A`: Direct read/search/git/evidence + bounded doc create/update/patch; `13B`: Predefined validation profiles | [MCP Architecture](MCP-ARCHITECTURE-AND-CONTRACT.md) |
| 14 | **Event Streaming & Message Routing** | Core Event Bus | Typed pub/sub for `Orchestrator <-> Executor` messages, terminal chunks, and UI updates | [Session & Comm](SESSION-AND-MULTI-AGENT-COMMUNICATION.md) |
| 15 | **File & Worktree Management** | Core + Git Layer | Path confinement, symlink/junction blocking, atomic writes, diff generation, Git worktrees | [Data & Storage](DATA-AND-STORAGE-ARCHITECTURE.md) |
| 16 | **Permission & Authorization System** | Core Security Engine | Policy evaluation, command allowlists, Owner approval gates, server-side scope checks | [Security Model](SECURITY-AND-PERMISSION-MODEL.md) |
| 17 | **Evidence & Audit System** | Core Integrity Layer | Append-only audit log, structured build/test/runtime evidence, secret redaction | [Event & Evidence](EVENT-AND-EVIDENCE-SPECIFICATION.md) |
| 18 | **Configuration & Secrets Management** | Core Config Layer | Settings schema, DPAPI (`CurrentUser`) secret encryption, restrictive NTFS ACLs | [Data & Storage](DATA-AND-STORAGE-ARCHITECTURE.md) |
| 19 | **Persistence & Recovery** | Core Storage Layer | SQLite (WAL) for sessions/messages/tasks, atomic JSON, crash recovery, startup reconciliation | [Data & Storage](DATA-AND-STORAGE-ARCHITECTURE.md) |
| 20 | **Logging, Diagnostics & Observability** | Core Diagnostics | Structured JSONL logs, correlation IDs, stage timestamps, latency/error health metrics | [Event & Evidence](EVENT-AND-EVIDENCE-SPECIFICATION.md) |

---

## 4. Core End-to-End Flows

### 4.1 Orchestrator ↔ Executor Split View Flow

```mermaid
sequenceDiagram
  participant User
  participant Orch as 7. Orchestrator
  participant Sess as 4. Session Manager
  participant Bus as 14. Event Bus
  participant Exec as 8. Executor
  participant GW as 9. Execution Gateway
  participant Term as 10. Terminal Supervisor

  User->>Orch: Submit goal in Primary Chat
  Orch->>Sess: Create nested Executor session (parentSessionId)
  Orch->>Bus: Emit DELEGATION_SENT (correlationId)
  Bus-->>User: Split View renders Orchestrator -> Executor message
  Orch->>Exec: Dispatch TaskAssignment
  Exec->>GW: Request build/test or file edit (policy-checked)
  GW->>Term: Spawn supervised process (Job Object)
  Term-->>Bus: Stream STDOUT/STDERR + EXITED (exitCode, durationMs)
  Bus-->>User: Terminal panel + Split View update live
  Exec->>Orch: Return ExecutionReport + EvidenceBundle
  Orch-->>User: Synthesized review & final response
```

### 4.2 Hybrid MCP Flows (Direct Runtime, Direct Validation & App-Backed Mode A)

```mermaid
sequenceDiagram
  participant Client as External AI (ChatGPT Web)
  participant MCP as 11. MCP Gateway
  participant Direct as 13A. Direct MCP Runtime
  participant DirectVal as 13B. Direct Validation Runtime
  participant Broker as 12. Mode A Broker
  participant App as Desktop App / 9. Execution Gateway

  Client->>MCP: POST /mcp tools/call (OAuth Bearer + correlationId)
  alt Direct Read / Search / Bounded Doc Edit (13A)
    MCP->>Direct: Validate scope, allowedDocRoots, confinement & policy
    Direct->>Direct: Atomic write + pre-mutation backup + diff + audit
    Direct-->>Client: Return bounded result / diff / backupRef
  else Direct Predefined Validation Profile (13B)
    MCP->>DirectVal: Validate profile allowlist (no arbitrary shell)
    DirectVal->>DirectVal: Bounded Job Object exec -> capture stdout/stderr/exitCode
    DirectVal-->>Client: Return result + commitSha/worktree evidence
  else Mode A App-Backed Execution (12)
    MCP->>Broker: Enqueue request (idempotencyKey, TTL, correlationId)
    alt Desktop App Online
      Broker->>App: Deliver to Desktop App Execution Gateway
      App->>App: Policy / Owner approval -> Executor / Runtime
      App-->>Broker: Return structured result + evidence + stage timestamps
      Broker-->>Client: Return result
    else Desktop App Offline
      Broker-->>Client: Fail closed APP_OFFLINE (no fabricated execution)
    end
  end
```

---

## 5. Session & Execution State Machines

### 5.1 Agent Session Lifecycle
`CREATED` → `IDLE` → `RUNNING` (`THINKING` | `DELEGATING` | `EXECUTING_TOOL` | `WAITING_APPROVAL`) → `COMPLETED` | `FAILED` | `CANCELLED` | `ARCHIVED`.
- Any `RUNNING` session can transition to `CANCELLED` on user abort or shutdown.
- `WAITING_APPROVAL` blocks only the pending gated action; non-blocked parallel sessions continue unaffected.

### 5.2 Mode A App-Backed Request Lifecycle
`ENQUEUED` → `CLAIMED` → `EXECUTING` → `COMPLETED` | `FAILED` | `TIMED_OUT` | `EXPIRED` | `REJECTED_POLICY`.
- Every transition records UTC stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`) and `correlationId`.

---

## 6. Local-Only vs. Remote-Access Operating Scenarios

| Scenario | Desktop App | Local MCP + Tunnel | MCP Mode B (`13A`/`13B`) | MCP Mode A (`12`) | Network Exposure |
|---|---|---|---|---|---|
| **Local-Only Workspace** | Active | Loopback only (no tunnel) | Online locally | Online locally | Zero Internet exposure |
| **On-Demand Remote Session (App Active)** | Active | Running (Owner-managed tunnel) | Online locally via tunnel | Online via local App channel | Tunnel transport + HTTPS + OAuth 2.1 PKCE |
| **On-Demand Remote Session (App Offline)** | Offline | Running (Owner-managed tunnel) | Online locally via tunnel | **Fail-closed (`APP_OFFLINE`)** | Tunnel transport + HTTPS + OAuth 2.1 PKCE |
| **PC Off / MCP or Tunnel Stopped** | Offline | Stopped | **Unavailable (Connection Error)** | **Unavailable (Connection Error)** | Zero exposure; no cloud fallback or fabricated results |

---

## 7. Error Handling, Retry, Timeout & Crash Recovery

- **Bounded Timeouts:** Every provider turn, terminal command, and Mode A MCP request has an explicit timeout and positive safety margin (`pollDelay + executionTimeout < waiterTimeout < requestTTL`).
- **Idempotent Retries:** Transient network/adapter errors retry with exponential backoff + jitter; mutating/dispatched operations require `idempotencyKey` to prevent duplicate execution.
- **Crash Recovery:** On startup, Persistence & Recovery (`19`) reconciles SQLite WAL, marks any orphaned `RUNNING` sessions or processes from a prior crash as `INTERRUPTED_BY_CRASH`, and verifies Windows Job Objects left zero orphan processes.
