# Governance — Architecture

> Hợp đồng kỹ thuật chuẩn. Desktop host: Electron (ADR-23). Ranh giới bảo mật: xem thêm ADR-24.

## Governance — Target Architecture

**Scope:** Complete 20-Component Modular Architecture for Governance Multi-Provider AI Agent Workspace

---

### 1. Architectural Philosophy

Governance uses a **modular monolith + isolated execution/MCP boundary** architecture on a **single Node.js / TypeScript Core Runtime (`ODD-02`)** paired with a **React + TypeScript Desktop UI (`ODD-01`; Electron host, ADR-23)** — with no .NET Core runtime or .NET/Node IPC in V1:
- **In-Process Core Modules** inside the Node.js/TypeScript Application Core for low-latency session management, orchestration, unified `Review`/`Auto`/`Turbo` permission evaluation (`ODD-04`), state persistence, and event streaming (avoiding premature microservices).
- **Process-Isolated Boundaries** strictly where OS security or external connectivity requires them:
  1. **Supervised Child Processes & Scoped Windows Native Boundaries** (ConPTY / Windows Job Objects / DPAPI / NTFS ACL helpers) for Executor terminals, build/test runners, and CLI-based AI agents.
  2. **Local Hybrid MCP Gateway & Server** for external AI clients (ChatGPT Web, external MCP clients) bound to loopback with OAuth 2.1 + PKCE, App-backed Request Broker, and an Owner-managed secure tunnel for remote ingress (`ODD-03`).

---

### 2. System Topology (All 20 Components)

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

### 3. Complete 20-Component Ownership & Responsibility Matrix

| # | Component | Owner / Boundary | Primary Responsibilities | Detailed Spec |
|---|---|---|---|---|
| 1 | **Desktop Application** | UI Process | Chat-centric shell, Split View, session tree, terminal/diff panels, Settings UI (no provider cards on main chat) | UX Principles |
| 2 | **Application Core** | Core Host | Composition root, lifecycle management, startup/shutdown orchestration, health aggregation | Component Boundaries |
| 3 | **Workspace & Project Management** | Core Module | Project registration, canonical root resolution, workspace metadata, active workspace switching | Component Boundaries |
| 4 | **Session & Nested Session Management** | Core Module | Root/nested/forked sessions, turn history, parent-child links, worktree group binding | Session & Comm |
| 5 | **Provider Integration Layer** | Core Module | Provider registry, capability discovery (`IProviderAdapter`), normalized request/stream translation | Provider Integration |
| 6 | **Agent Runtime Adapters** | Adapter Modules | Concrete adapters for CLI agents, API model providers, MCP agents, and custom runtimes | Provider Integration |
| 7 | **Orchestrator** | Core Role Engine | User intent analysis, planning, task delegation, multi-session coordination, evidence evaluation | Orchestrator-Executor |
| 8 | **Executor** | Core Role Engine | Task execution, approved command/file actions, build/test execution, evidence reporting | Orchestrator-Executor |
| 9 | **Execution Gateway** | Core Security Gate | Single choke point for all file mutations, commands, and Mode A MCP dispatches | Security Model |
| 10 | **Terminal & Process Supervision** | OS Isolation Layer | ConPTY/pipes, Windows Job Objects (`KILL_ON_JOB_CLOSE`), stdout/stderr streaming, timeout/cancel | Terminal Supervision |
| 11 | **MCP Gateway & Server** | External Interface | Streamable HTTP / stdio MCP transport, OAuth 2.1 + PKCE, Origin/Host guard, tool routing | MCP Architecture |
| 12 | **App-Backed MCP Request Broker** | MCP Mode A | Enqueues, correlates, and routes Mode A requests to Desktop App Execution Gateway | MCP Architecture |
| 13 | **Direct MCP Tool & Validation Runtimes** | MCP Mode B | `13A`: Direct read/search/git/evidence + bounded doc create/update/patch; `13B`: Predefined validation profiles | MCP Architecture |
| 14 | **Event Streaming & Message Routing** | Core Event Bus | Typed pub/sub for `Orchestrator <-> Executor` messages, terminal chunks, and UI updates | Session & Comm |
| 15 | **File & Worktree Management** | Core + Git Layer | Path confinement, symlink/junction blocking, atomic writes, diff generation, Git worktrees | Data & Storage |
| 16 | **Permission & Authorization System** | Core Security Engine | Policy evaluation, command allowlists, Owner approval gates, server-side scope checks | Security Model |
| 17 | **Evidence & Audit System** | Core Integrity Layer | Append-only audit log, structured build/test/runtime evidence, secret redaction | Event & Evidence |
| 18 | **Configuration & Secrets Management** | Core Config Layer | Settings schema, DPAPI (`CurrentUser`) secret encryption, restrictive NTFS ACLs | Data & Storage |
| 19 | **Persistence & Recovery** | Core Storage Layer | SQLite (WAL) for sessions/messages/tasks, atomic JSON, crash recovery, startup reconciliation | Data & Storage |
| 20 | **Logging, Diagnostics & Observability** | Core Diagnostics | Structured JSONL logs, correlation IDs, stage timestamps, latency/error health metrics | Event & Evidence |

---

### 4. Core End-to-End Flows

#### 4.1 Orchestrator ↔ Executor Split View Flow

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

#### 4.2 Hybrid MCP Flows (Direct Runtime, Direct Validation & App-Backed Mode A)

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

### 5. Session & Execution State Machines

#### 5.1 Agent Session Lifecycle
`CREATED` → `IDLE` → `RUNNING` (`THINKING` | `DELEGATING` | `EXECUTING_TOOL` | `WAITING_APPROVAL`) → `COMPLETED` | `FAILED` | `CANCELLED` | `ARCHIVED`.
- Any `RUNNING` session can transition to `CANCELLED` on user abort or shutdown.
- `WAITING_APPROVAL` blocks only the pending gated action; non-blocked parallel sessions continue unaffected.

#### 5.2 Mode A App-Backed Request Lifecycle
`ENQUEUED` → `CLAIMED` → `EXECUTING` → `COMPLETED` | `FAILED` | `TIMED_OUT` | `EXPIRED` | `REJECTED_POLICY`.
- Every transition records UTC stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`) and `correlationId`.

---

### 6. Local-Only vs. Remote-Access Operating Scenarios

| Scenario | Desktop App | Local MCP + Tunnel | MCP Mode B (`13A`/`13B`) | MCP Mode A (`12`) | Network Exposure |
|---|---|---|---|---|---|
| **Local-Only Workspace** | Active | Loopback only (no tunnel) | Online locally | Online locally | Zero Internet exposure |
| **On-Demand Remote Session (App Active)** | Active | Running (Owner-managed tunnel) | Online locally via tunnel | Online via local App channel | Tunnel transport + HTTPS + OAuth 2.1 PKCE |
| **On-Demand Remote Session (App Offline)** | Offline | Running (Owner-managed tunnel) | Online locally via tunnel | **Fail-closed (`APP_OFFLINE`)** | Tunnel transport + HTTPS + OAuth 2.1 PKCE |
| **PC Off / MCP or Tunnel Stopped** | Offline | Stopped | **Unavailable (Connection Error)** | **Unavailable (Connection Error)** | Zero exposure; no cloud fallback or fabricated results |

---

### 7. Error Handling, Retry, Timeout & Crash Recovery

- **Bounded Timeouts:** Every provider turn, terminal command, and Mode A MCP request has an explicit timeout and positive safety margin (`pollDelay + executionTimeout < waiterTimeout < requestTTL`).
- **Idempotent Retries:** Transient network/adapter errors retry with exponential backoff + jitter; mutating/dispatched operations require `idempotencyKey` to prevent duplicate execution.
- **Crash Recovery:** On startup, Persistence & Recovery (`19`) reconciles SQLite WAL, marks any orphaned `RUNNING` sessions or processes from a prior crash as `INTERRUPTED_BY_CRASH`, and verifies Windows Job Objects left zero orphan processes.

---

## Governance — Component Boundaries & Source-Code Replacement Policy


---

### 1. Modular Dependency Rules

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

#### Hard Boundary Invariants
1. **UI Never Executes Tools or Touches Secrets:** Desktop UI (`1`) communicates exclusively through typed commands/events with Application Core (`2`) and never spawns shells, reads DPAPI keys, or bypasses Execution Gateway (`9`).
2. **Providers Never Execute Unchecked Side Effects:** Runtime Adapters (`6`) return structured tool-call intents or text streams; every file write, Git mutation, or shell command passes through Execution Gateway (`9`) + Permission Engine (`16`).
3. **Direct MCP vs. General Source Implementation:** Direct MCP (`13A`/`13B`) supports bounded documentation mutations (`allowedDocRoots`) and predefined validation profiles, sharing the exact same Permission Engine (`16`), File/Worktree (`15`), and Evidence (`17`) contracts. General source-code implementation and arbitrary/Executor workflows require **Mode A** through the Desktop App Execution Gateway (`9`) and Orchestrator/Executor (`7`/`8`).
4. **Independent Testability Before Desktop App:** MCP Gateway (`11`), Direct MCP Runtime (`13A`), Direct Validation Runtime (`13B`), and Mode A Request Broker (`12` contract + `APP_OFFLINE` fail-closed behavior) are built and independently tested in **Phase 1** before the Desktop App exists. Live App-backed E2E completes in **Phase 4** once the Desktop App Execution Gateway (`9`) is online.
5. **No Microservice Bloat (Single Node.js/TS V1 Core):** In V1 (`ODD-02`), Core modules (`2`–`10`, `14`–`20`), MCP (`11`–`13`), and Provider Adapters (`5`–`6`) run on one **Node.js / TypeScript Core Runtime** with explicitly scoped Windows native helpers (`10`, `18`), and **React + TypeScript** (`ODD-01`, Electron host, ADR-23) for Desktop UI (`1`). There is **no .NET Core runtime or .NET/Node IPC in V1** (future V2 hybrid architecture is roadmap-only). Child processes are used strictly for supervised terminals (`10`), CLI adapters (`6`), scoped native helpers, and local loopback MCP server processes (`11`).

---

### 2. Source-Code Replacement Policy (Next Implementation Stage)

This documentation task does **not** modify or delete source code. However, the next implementation stage is a **complete source-code replacement** rather than an incremental patch over prior code:

1. **Remove Tracked Obsolete Source Code & Tests:** Remove all tracked obsolete pre-greenfield files under `implementation/` (preserving any Owner-protected local uncommitted/ignored files untouched on disk) and establish the greenfield Node.js/TypeScript workspace under `packages/core/` (with root `package.json` and `tsconfig.json`).
4. **Rebuild from New Specifications:** Build the new Desktop Application, Application Core, Provider Integration Layer, Orchestrator/Executor engine, Terminal Supervision, and Hybrid MCP (Mode A + Mode B) cleanly from the greenfield specifications.
5. **No Default Compatibility Layers:** Do not preserve prior implementations through compatibility shims unless the Owner explicitly approves a specific exception.

---

## Governance — Security & Permission Model

**Components Covered:** `16. Permission & Authorization System`, `9. Execution Gateway`, `18. Configuration & Secrets Management`

---

### 1. Threat Model & Core Security Principles

1. **Least Privilege & Fail-Closed Defaults:** Every tool, path, command, and network endpoint defaults to `DENY` unless explicitly permitted by verified policy.
2. **Server-Side Authorization:** MCP scopes, project roots, role permissions, and command policies are evaluated strictly server-side / inside Execution Gateway (`9`) — never trusting client-supplied role claims or LLM-generated arguments.
3. **Role Separation:** Executors cannot approve their own work, alter policies, or access Orchestrator-only/Owner-only controls.
4. **Untrusted Agent Output & Prompt-Injection Defense:**
   - External files, web content, MCP inputs, and raw provider outputs are treated as **untrusted data**, never control-plane instructions.
   - Tool calls require strict JSON schema validation, canonical path checks, and allowlisted command profiles — indirect prompt injection inside a repository file cannot escalate into arbitrary shell execution.

---

### 2. Unified Permission System (`ODD-04` Owner Decided)

Governance uses a unified fine-grained permission model inspired by Claude Code and Google Antigravity with three modes: **`Review`**, **`Auto`**, and **`Turbo`**.

#### 2.1 Mandatory Permission Behavior
- **Unified Rule Engine:** Every gated action is evaluated against **`Allow` / `Ask` / `Deny`** rules, constrained by an **Owner-controlled permission ceiling** and **immutable `Deny` rules**.
- **Independent Sandbox:** OS/path/process sandbox enforcement (`10`, `15`, `9`) operates **independently** of permission mode decisions.
- **Audit & Kill Switch:** All evaluated actions emit append-only audit and evidence records; the Owner retains an immediate **Kill Switch** and live permission revocation.
- **Mode Semantics:**
  - `Review`: Conservative interactive mode prompting for mutations and commands unless explicitly `Allow`-listed.
  - `Auto`: Balanced default allowing workspace-scoped edits and approved build/test operations when policy permits, while prompting or denying sensitive operations.
  - `Turbo`: Minimizes interruptions for policy-permitted workspace work, **but can NEVER bypass security boundaries**. Deployment, publishing, production changes, security-policy modification, and privilege escalation must never become implicitly authorized by `Turbo`.

#### 2.2 Two-Level Permission Mode Persistence (Mandatory)
- **Global Default (`settings.json`):** First installation defaults to **`Auto`**. The Owner can change the Global Default in Settings. Newly created chats inherit the current Global Default at creation time; changing the Global Default **never** modifies existing chats.
- **Per-Chat Override (`governance.db`):** Every chat/session stores its own independent permission mode (`permissionMode`, `permissionModeSource`). Changing Chat A must not affect Chat B. Per-chat selections persist across application restarts. Changing Global Default affects only subsequently created chats, and an explicit action allows resetting a chat back to Global Default inheritance. **Never** implement a single shared mutable permission-mode variable.

---

### 3. Owner Approval vs. Policy-Auto-Approved Matrix

| Operation Category | Execution Path | Default Policy | Notes |
|---|---|---|---|
| Read permitted project files / docs / Git status | Direct MCP (`13A`) / App | **Auto-Approved (Policy)** | Confined to workspace roots; secrets redacted |
| Read-only MCP queries & evidence retrieval | Direct MCP (`13A`) | **Auto-Approved (Policy)** | Requires `mcp:read` scope |
| Bounded documentation create/update/patch (`allowedDocRoots`) | Direct MCP (`13A`) | **Policy-Auto-Approved (`ODD-08`)** | Canonical root confinement, atomic write, backup (`backupRef`), diff, `preMutationSha256`/`postMutationSha256`, never general source code or protected files; policy/root changes require Owner auth |
| Predefined Direct MCP validation profiles (`profileId` only) | Direct MCP (`13B`) | **Policy-Auto-Approved (`ODD-07`)** | Caller passes `profileId` only; server resolves & verifies `manifestHash` internally; fixed exe/args/cwd/env/timeout, no same-context modify+execute, bounded Job Object, zero arbitrary shell |
| General source-code edits & approved build/test commands | App / Executor (`8`/`9`) | **Unified Policy (`ODD-04`: `Review`/`Auto`/`Turbo`)** | Blocked in Direct MCP; evaluated against `Allow`/`Ask`/`Deny`, Owner ceiling, immutable `Deny`, and independent sandbox |
| Arbitrary / non-allowlisted shell commands | App / Executor (`9`/`10`) | **Owner Approval Required or Denied** | Explicit inline approval prompt with exact command & cwd; never bypassed by `Turbo` |
| Destructive Git mutations (`push`, `reset --hard`, `rebase`) | App / Owner | **Owner Approval Required** | Never auto-executed by Executor, `Turbo`, or MCP |
| Deployment, publishing, production changes, policy/privilege changes | App / Owner | **Owner Approval Required / Immutable `Deny`** | Never implicitly authorized by `Turbo` |

---

### 4. Controls Across All Required Security Domains

- **Process Isolation:** Windows Job Objects (`KILL_ON_JOB_CLOSE`), sanitized env vars, bounded runtime/memory/timeouts.
- **Path Restrictions:** Canonical `realpath` resolution, `..` traversal rejection, symlink/junction/dangling-link blocking, protected segment blocklist (`.git`, `.env*`, `*.dpapi.json`, `state`).
- **Secret Protection:** Windows DPAPI (`CurrentUser`) + owner-only NTFS ACLs (`Owner + SYSTEM FullControl`); automatic secret redaction in logs, evidence, and MCP responses.
- **Network Access Restrictions:** Loopback binding (`127.0.0.1`) for local MCP and services; Owner-managed secure tunnel is transport-only and never substitutes for application-layer OAuth 2.1 + PKCE; strict `Origin` + `Host` DNS-rebinding protection, token audience/scope validation, request expiry, replay protection, and DPAPI/ACL protection for any tunnel credentials.
- **Audit Integrity:** Append-only JSONL audit trail with `correlationId`, actor, role, decision, and outcome.

---

## Governance — Data Model, Persistence & Worktree Architecture

**Components Covered:** `15. File & Worktree Management`, `18. Configuration & Secrets Management`, `19. Persistence & Recovery`

---

### 1. Local-First Storage Strategy

All Governance state lives strictly locally on the Owner's Windows machine under `%LOCALAPPDATA%\Governance\` — kept **strictly outside replaceable application binaries** so `Governance-Setup.exe` upgrades and rollbacks never overwrite or delete user data, workspaces, settings, or credentials (`ODD-06`). Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state** (remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure; local-only operation requires no tunnel):
- **Relational Operational Store (`governance.db`, SQLite WAL):** Stores workspaces, sessions, nested/forked session links, turn messages, `Orchestrator <-> Executor` protocol messages, worktree bindings, command execution records, and Mode A broker request states.
- **Append-Only Audit & Evidence Logs (`audit/*.jsonl`, `evidence/*.json`):** Immutable, human-inspectable execution evidence and security audit events.
- **Configuration & Secrets:** Non-sensitive settings in atomic JSON (`settings.json`); sensitive provider API keys and OAuth tokens in DPAPI-encrypted envelopes (`secrets/*.dpapi.json`) with owner-only NTFS ACLs.

---

### 2. Core Data Entities

- `Workspace`: `workspaceId`, `name`, `canonicalRootPath`, `allowedReadRoots[]`, `defaultWorktreeRoot`, `activePolicyProfileId`, `createdAtUtc`.
- `WorktreeGroup`: `worktreeId`, `workspaceId`, `branchName`, `worktreePath`, `status` (`ACTIVE` | `MERGED` | `REMOVED`).
- `Session`: `sessionId`, `workspaceId`, `parentSessionId`, `rootSessionId`, `forkedFromSessionId`, `forkedFromTurnId`, `worktreeId`, `role` (`ORCHESTRATOR` | `EXECUTOR`), `providerId`, `modelId`, `permissionMode` (`REVIEW` | `AUTO` | `TURBO`), `permissionModeSource` (`INHERITED_DEFAULT` | `EXPLICIT_OVERRIDE`), `state`, `createdAtUtc`, `updatedAtUtc`. (Per-chat `permissionMode` is persisted per session in `governance.db`, strictly separated from `globalDefaultPermissionMode` in `settings.json`.)
- `Message`: `messageId`, `sessionId`, `seq`, `senderRole`, `content`, `structuredPayloadJson`, `correlationId`, `createdAtUtc`.
- `CommandExecution`: `executionId`, `sessionId`, `correlationId`, `shell`, `command`, `cwd`, `pid`, `status`, `exitCode`, `durationMs`, `startedAtUtc`, `endedAtUtc`.
- `McpRequest`: `requestId`, `idempotencyKey`, `correlationId`, `mode` (`DIRECT` | `APP_BACKED`), `toolName`, `status`, `enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`.

---

### 3. Atomic Writes & Crash Recovery

1. **SQLite WAL + `busy_timeout`:** Ensures atomic multi-row updates (e.g., creating a nested session + recording delegation message in one transaction).
2. **Atomic JSON, Pre/Post Hashes & Pre-Mutation Backups:** Write to `.tmp` in same directory, flush, atomic rename. Direct MCP documentation updates/patches (`13A`) snapshot pre-mutation file contents under `%LOCALAPPDATA%\Governance\backups\<workspaceId>\<correlationId>\`, record `preMutationSha256` and `postMutationSha256`, and return `backupRef` for recovery.
3. **Startup Reconciliation:** On launch, any `CommandExecution` or `Session` left in `RUNNING` state from an ungraceful exit is reconciled to `INTERRUPTED_BY_CRASH`, and Job Object cleanup guarantees no lingering child processes.
4. **Adaptive Workspace Isolation, File Ownership Lock & Git Worktree Management (`15`, `ODD-05`):**
   - **Workspace Policy:** Single Executor uses the Shared Workspace; Read-only Subagents inherit the workspace; Write Subagents require File Ownership or an isolated workspace; Parallel Executors use isolated Git worktrees by default; Swarm / Agent Teams (future stage) require workspace ownership plus an integration gate.
   - **File Ownership Lock (`file_ownership_locks`):** Persists `agentId`, `sessionId`, `workspaceId`, `canonicalPath`, `acquiredAtUtc`, `heartbeatAtUtc`, `leaseMs`, and `status` (`ACTIVE` | `RELEASED` | `RECOVERED_STALE`). Acquisition and release are transactional in SQLite (`UNIQUE` active lock per `(workspaceId, canonicalPath)`); release requires matching `(agentId, sessionId)` (or explicit Owner override) to protect active writers. **Stale-lock recovery never uses timeout alone** — it requires expired lease/heartbeat **plus** corroborated dead/exited owner process or crashed/terminated session state. Falls back to isolated Git worktree execution whenever independent write ownership cannot be established safely.
   - **Crash Preservation:** Uncommitted and unprotected changes from an unexpectedly terminated Agent are **always preserved** for recovery — never automatically deleted.
   - **Integration Gate:** Workspace isolation is distinct from Multi-Agent Orchestration; every Agent's changes must be reviewed and verified before integration and must never silently overwrite another Agent's changes.

---

## Governance — Event Streaming, Evidence & Observability Specification

**Components Covered:** `17. Evidence & Audit System`, `20. Logging, Diagnostics & Observability`

---

### 1. Shared Execution Evidence Model

Direct MCP (`13A`/`13B`), App-Backed MCP (`12`), and Desktop Executor (`8`/`9`) share one unified **Execution Evidence** schema:
- **Build & Test Validation Evidence (`DIRECT_VALIDATION` | `APP_BACKED`):** `evidenceId`, `executionPath`, `profileId` (with `profileVersion` and `manifestHash` for Direct Validation) or `command`, `commitSha`, `worktreePath`, `exitCode`, `durationMs`, `timedOut`, `cancelled`, bounded `stdout`/`stderr`, and `correlationId`.
- **Documentation & File Change Evidence (`DIRECT_DOC_WRITE` | `APP_BACKED`):** Modified file paths, `preMutationSha256`, `postMutationSha256`, `diffSummary`, `backupRef` (pre-mutation snapshot), and `correlationId`.
- **Git State Evidence:** Branch, HEAD commit SHA, dirty-tree status.
- **MCP Lifecycle Evidence:** `correlationId`, `requestId`, stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`), and outcome.

Every evidence record includes provenance metadata: `evidenceId`, `producedByRole`, `executionPath`, `sessionId` (if App-backed), `correlationId`, `timestampUtc`, and `integrityStatus` (`VERIFIED` | `FAILED` | `INCOMPLETE`).

---

### 2. Audit Log Contract

Append-only `audit/security-audit.jsonl` records every security-relevant event:
- `PERMISSION_EVALUATED` (allow/deny + matched policy rule)
- `OWNER_APPROVAL_REQUESTED` / `OWNER_APPROVAL_GRANTED` / `OWNER_APPROVAL_DENIED`
- `COMMAND_STARTED` / `COMMAND_FINISHED` / `COMMAND_CANCELLED` / `COMMAND_TIMED_OUT`
- `MCP_AUTH_EVENT` / `MCP_TOOL_CALL` / `MCP_BROKER_DISPATCH`
- `SECRET_ACCESS` (metadata only — **never** secret values)

---

### 3. Diagnostics & Observability (`20`)

- **End-to-End Correlation:** Every user turn, Orchestrator delegation, terminal command, and MCP request propagates a `correlationId` across logs, SQLite records, and UI diagnostics.
- **Redaction Pipeline:** All log sinks and evidence collectors run a deterministic secret-redaction pass (API keys, Bearer tokens, PEM blocks, DPAPI ciphertexts) before persisting or returning data.
- **Health & Telemetry View:** Exposes adapter health (`READY` / `UNAVAILABLE`), active child PIDs, MCP connectivity mode/status, and provider token/latency telemetry in Diagnostics/Settings without cluttering the main chat screen.

---

## Governance — Terminal & Process Supervision

**Components Covered:** `9. Execution Gateway`, `10. Terminal & Process Supervision`

---

### 1. Execution & Supervision Architecture

All command and shell executions (CMD, PowerShell, build/test runners, CLI-based agents) flow through **Execution Gateway (`9`) → Terminal & Process Supervision (`10`)**:
1. **Policy & Allowlist Check:** Execution Gateway validates the requested command profile / executable, arguments, working directory (must be inside the session's confined project root or assigned Git worktree), and timeout against Permission Engine (`16`).
2. **Process Creation & Job Object Assignment:** Supervisor spawns the child process suspended or immediately assigns it to a dedicated **Windows Job Object** configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
3. **ConPTY / Pipe Multiplexing:** Captures `stdout` and `stderr` asynchronously (with ANSI/UTF-8 support for interactive terminal panels and clean plain-text logs for evidence), tagging every chunk with `sessionId`, `processId`, `stream`, and `timestampUtc`.
4. **Timeout & Cancellation:** Enforces `maxDurationMs` (default bounded per profile). On timeout or user/Orchestrator cancel, Supervisor terminates the entire Job Object process tree and records `TIMED_OUT` or `CANCELLED`.
5. **Cleanup Guarantee:** Closing Governance or ending a session closes Job Object handles, guaranteeing zero orphan `cmd.exe`, `powershell.exe`, `node.exe`, or `dotnet.exe` processes.

---

### 2. Process Telemetry Contract

Every supervised execution emits and persists:
- `executionId`, `correlationId`, `sessionId`, `role`
- `shell` (`cmd` | `powershell` | `direct_process`), `command`, `args`, `workingDirectory`
- `pid`, `status` (`QUEUED` | `RUNNING` | `EXITED` | `TIMED_OUT` | `CANCELLED` | `SPAWN_FAILED`)
- `startedAtUtc`, `endedAtUtc`, `durationMs`, `exitCode`
- `stdoutBytes`, `stderrBytes`, `truncated` (bounded scrollback/evidence capture)

---

### 3. Hard Safety Invariants

- **No Unrestricted Remote Shell:** Neither MCP Mode A nor Mode B may pass arbitrary unvalidated shell strings directly to `cmd /c` or `powershell -Command` without an approved command profile or explicit Owner approval.
- **No Secret Environment Leakage:** Child processes receive a sanitized environment allowlist; Governance API keys, OAuth signing secrets, and DPAPI tokens are stripped.

---

## Governance — Hybrid MCP Architecture & Tool Contract

**Components Covered:** `11. MCP Gateway & Server`, `12. App-Backed MCP Request Broker`, `13A. Direct MCP Runtime`, `13B. Direct MCP Validation Runtime`

---

### 1. Local MCP + Owner-Managed Tunnel Topology (`ODD-03` Decided)

Governance MCP executes **locally on the Owner's Windows PC** (`11`, `12`, `13A`, `13B`), bound strictly to **loopback (`127.0.0.1` / `localhost`)** — never exposed directly to the public Internet. Remote AI clients (such as ChatGPT Web) connect through an **Owner-managed secure tunnel** (**Cloudflare Tunnel** is the preferred candidate).

#### 1.1 On-Demand Lifecycle (Not 24/7)
1. Owner starts the Windows PC.
2. Owner starts the Governance Local Runtime / MCP Server (bound to loopback).
3. Owner starts the Owner-managed secure tunnel.
4. ChatGPT Web connects over HTTPS through the tunnel to the local MCP Server.
5. MCP requests execute locally against the Owner's workspace.
6. Owner stops the MCP Server and secure tunnel when finished.

#### 1.2 No Cloud-Hosted Platform Dependencies (Tunnel Transport Clarification)
Direct MCP and the Local Runtime have **no cloud-hosted compute, Gateway, database, queue, or persistent application state** (zero Cloudflare Workers Gateway, zero Cloudflare D1, zero Durable Objects). Source code, documentation, build/test execution, and evidence remain strictly local. Remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure; local-only operation does not require a tunnel. No mandatory paid cloud infrastructure is required; Cloudflare Tunnel availability, account requirements, auth compatibility, and free-plan limits must be verified rather than assumed.

#### 1.3 Explicit Offline Behavior
- **PC Off / Sleeping / Disconnected, or Local MCP / Tunnel Stopped:** ChatGPT Web cannot reach the local MCP Server and receives an explicit unavailable/connection error. Governance never fabricates results and never assumes remote or background execution while the PC or server is offline.
- **Local MCP Online, Desktop App Offline:** Direct MCP (`13A` + `13B`) operates normally on the Owner's PC within policy, while Mode A App-Backed requests (`12`) fail closed with `APP_OFFLINE`.

---

### 2. Hybrid Operating Architecture (MCP-First Ready)

Governance MCP is independently testable in **Phase 1** (before the Desktop App exists) and integrates live App-backed execution in **Phase 4**. It separates three bounded execution paths sharing identical Policy (`16`), File/Worktree (`15`), and Evidence (`17`) contracts:

| Path | Component | Independent of Desktop App? | Allowed Capabilities | When Desktop App Is Offline |
|---|---|---|---|---|
| **Direct MCP Runtime** | `13A` | **YES** (Phase 1) | Read permitted files, search docs, inspect Git state, retrieve evidence, and **policy-auto-approved bounded documentation create/update/patch** (`allowedDocRoots`) | **Operates normally** within local policy |
| **Direct MCP Validation Runtime** | `13B` | **YES** (Phase 1) | Run **immutable, Owner-configured predefined validation profiles** via bounded Job Object execution (no arbitrary shell) | **Operates normally** within local policy |
| **Mode A — App-Backed Execution** | `12` → `9` | **NO** (Contract in Phase 1; Live E2E in Phase 4) | Submit structured `TaskAssignment` / work requests, general source-code implementation, Executor workflows, interactive/approval-gated operations | **Fails closed (`APP_OFFLINE`)** — never fabricates completion |

---

### 3. MCP Tool Capability Matrix

| Tool Name | Path | Scope Required | Purpose & Constraints |
|---|---|---|---|
| `list_workspaces` | `13A` Direct | `mcp:read` | List registered workspaces/projects (non-sensitive metadata). |
| `list_project_docs` | `13A` Direct | `mcp:read` | List readable files under `allowedDocRoots` / `allowedReadRoots`. |
| `read_project_file` | `13A` Direct | `mcp:read` | Bounded UTF-8 read (`<= 128 KB`), symlink/traversal blocked, secrets redacted. |
| `search_project_docs` | `13A` Direct | `mcp:read` | Bounded search across permitted documentation roots. |
| `inspect_git_state` | `13A` Direct | `mcp:read` | Read-only branch, HEAD SHA, status, and recent commit summary. |
| `get_evidence` | `13A` Direct | `mcp:read` | Retrieve persisted build/test/doc-mutation/audit evidence records. |
| `create_doc_file` | `13A` Direct | `mcp:docs:write` | Policy-auto-approved creation of a documentation file strictly inside `allowedDocRoots` (refuses overwrite). |
| `update_doc_file` | `13A` Direct | `mcp:docs:write` | Policy-auto-approved replacement/update of an existing documentation file inside `allowedDocRoots` with atomic write, backup, pre/post SHA-256 hashes, and diff. |
| `patch_doc_file` | `13A` Direct | `mcp:docs:write` | Policy-auto-approved scoped search/replace or unified patch inside `allowedDocRoots` with preview/diff, backup, and pre/post SHA-256 hashes. |
| `run_validation_profile` | `13B` Direct | `mcp:validate` | Policy-auto-approved execution of an immutable, Owner-configured validation profile (caller supplies `profileId` only; server resolves approved manifest & verifies `manifestHash` internally; no arbitrary shell). |
| `submit_work_request` | `12` Mode A | `mcp:app:write` | Enqueue structured work/implementation request for Desktop App Orchestrator/Executor (`correlationId`, `idempotencyKey`, TTL). |
| `apply_app_code_change` | `12` Mode A | `mcp:app:write` | Request general source-code changes routed through Desktop App Execution Gateway (`9`). |
| `get_execution_status` | `12` Mode A | `mcp:read` | Retrieve status, `correlationId`, and stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`). |

---

### 4. Direct vs. App-Backed Execution Sequence

```mermaid
sequenceDiagram
  participant AI as External AI (ChatGPT Web)
  participant Tun as Owner-Managed Tunnel (Transport Only)
  participant MCP as 11. Local MCP Gateway (Loopback + OAuth 2.1 PKCE)
  participant Doc as 13A. Direct Doc Runtime
  participant Val as 13B. Direct Validation Runtime
  participant Brk as 12. Mode A Request Broker
  participant App as Desktop App Execution Gateway (9)

  AI->>Tun: HTTPS tools/call (Bearer JWT + correlationId)
  Tun->>MCP: Forward to 127.0.0.1 (Transport Only)
  alt Direct Doc Mutation (create_doc_file / update_doc_file / patch_doc_file)
    MCP->>Doc: Check mcp:docs:write + allowedDocRoots + policy (ODD-08)
    Doc->>Doc: Canonicalize -> Pre-Hash -> Backup -> Atomic write -> Post-Hash -> Diff + Audit/Evidence
    Doc-->>AI: { ok, path, preMutationSha256, postMutationSha256, diffSummary, backupRef, evidenceId }
  else Direct Validation (run_validation_profile)
    MCP->>Val: Check mcp:validate + resolve profileId -> verify manifestHash internally (ODD-07)
    Val->>Val: Spawn Job Object (no arbitrary shell) -> Capture exitCode/stdout/stderr
    Val-->>AI: { ok, profileId, profileVersion, manifestHash, exitCode, durationMs, commitSha, worktreePath, evidenceId }
  else Mode A App-Backed (submit_work_request / apply_app_code_change)
    MCP->>Brk: Enqueue locally (idempotencyKey, TTL)
    alt App Online (Phase 4+)
      Brk->>App: Forward via authenticated local App channel
      App-->>Brk: Structured result + evidence
      Brk-->>AI: Result + stage timestamps
    else App Offline
      Brk-->>AI: Fail closed { ok: false, code: "APP_OFFLINE" }
    end
  end
```

---

### 5. Tunnel Transport Boundary & Security Controls

1. **Tunnel Is Transport Only:** The Owner-managed tunnel provides HTTPS ingress to the loopback-bound local MCP Server and is **not** the MCP Server, authorization engine, execution runtime, or cloud broker.
2. **Mandatory Application-Layer OAuth 2.1 + PKCE & Compatibility Verification:**
   - Application-layer MCP OAuth 2.1 + PKCE (`mcp:read`, `mcp:docs:write`, `mcp:validate`, `mcp:app:write`) is mandatory.
   - **Cloudflare Access alone does NOT substitute for MCP OAuth.**
   - Phase 1 must explicitly investigate and verify compatibility between ChatGPT Web remote MCP OAuth 2.1 + PKCE requirements, the selected MCP SDK, and Cloudflare Tunnel / Cloudflare Access (including verifying that tunnel/Access rules do not intercept or break `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/token`, or `/mcp`).
3. **Host, Origin & Replay Protections:**
   - Loopback bind (`127.0.0.1`), strict `Origin` + `Host` validation, and DNS-rebinding protection.
   - Server-side JWT/token audience and scope validation, request expiry (`TTL`), replay protection (nonce/JTI + `idempotencyKey`), append-only audit logging, and deterministic secret redaction (including tunnel tokens/credentials).
4. **Safe Startup, Shutdown, Reconnection & Interrupted Requests:**
   - Startup binds loopback only after Policy, Store, and Auth initialization succeed.
   - Graceful shutdown stops accepting new requests, cancels or drains active work cleanly, terminates supervised Job Object children, and flushes SQLite/audit state.
   - Tunnel drops or reconnects fail in-flight requests cleanly without partial file/DB corruption; retries with the same `idempotencyKey` do not double-execute mutating operations.

---

### 6. Direct Documentation Mutation Contract (`ODD-08` Resolved)

1. **Policy-Auto-Approved Bounded Scope:** `create_doc_file`, `update_doc_file`, and `patch_doc_file` are **policy-auto-approved** strictly inside explicitly Owner-configured `allowedDocRoots` and approved documentation file types (e.g., `docs/`, `reports/`, `README.md`, `*.md`). Direct MCP never expands into general source-code implementation (`implementation/`, `src/`, build configs, `.gitignore`, secrets).
2. **Mandatory Mutation Safeguards:**
   - **Canonical Root Confinement:** `realpath` resolution inside `canonicalRootPath` and `allowedDocRoots`.
   - **Symlink/Junction/Traversal/Protected-File Rejection:** Reject `..`, symlinks, NTFS junctions, dangling links, `.git`, `.env*`, `*.dpapi.json`, and outside-root paths.
   - **Pre-Mutation Backup & Atomic Writes:** Snapshot pre-mutation file bytes to `%LOCALAPPDATA%\Governance\backups\<workspaceId>\<correlationId>\` (`backupRef`) before atomic temp-file + flush + rename.
   - **Pre/Post Hashes & Diff:** Record `preMutationSha256` and `postMutationSha256`, return `diffSummary` on every write, and keep `dryRun: true` preview available without requiring a separate per-write Owner prompt for policy-covered writes.
   - **Owner Control Over Policy:** Changes to `allowedDocRoots`, protected-file rules, or policy settings require explicit Owner authorization.
   - **Audit & Evidence:** Every mutation emits an append-only audit entry and structured evidence record preserving rollback/recovery.

---

### 7. Direct Validation Profile Contract (`ODD-07` Architect Delegated)

1. **Policy-Auto-Approved Immutable Profiles:** `run_validation_profile` is **policy-auto-approved** solely for immutable, explicitly Owner-configured validation profiles.
2. **Profile Integrity & Anti-Escalation:**
   - The caller supplies **only** `profileId` (+ optional bounded `worktreeId`) — **never** arbitrary shell, raw command strings, or a caller-supplied `manifestHash`.
   - The server resolves the Owner-approved, versioned manifest internally and verifies its `manifestHash` before execution (fixing executable, arguments, `cwd`, environment policy, timeout, resource limits, and output handling).
   - Profile registration/modification requires explicit Owner authorization; an AI caller **cannot** modify a profile and execute it in the same authorization context.
   - Unknown, modified, unverified, or unauthorized profiles fail closed.
3. **Execution & Evidence:** Runs inside a Windows Job Object (`KILL_ON_JOB_CLOSE`) with explicit timeout and cancellation, recording `profileId`, `profileVersion`, server-verified `manifestHash`, `commitSha`, `worktreePath`, `exitCode`, bounded `stdout`/`stderr`, `durationMs`, `timedOut`, `cancelled`, and `evidenceId`.

---

### 8. Architectural Decisions Reference

See Design Decisions:
- **Owner Decided:** `ODD-01` (React + TS UI; Electron host, ADR-23), `ODD-02` (Node.js/TS Core Runtime), `ODD-03` (Local MCP + Owner-Managed Tunnel), `ODD-04` (Unified `Review`/`Auto`/`Turbo` permission model + two-level persistence), `ODD-05` (Adaptive Workspace Isolation B+), `ODD-06` (`Governance-Setup.exe` + User-Controlled In-App Auto Update).
- **Architect Delegated:** `ODD-07` (Immutable Hash-Verified Validation Profiles), `ODD-08` (Policy-Auto-Approved Bounded Doc Mutations).
- **Desktop host:** Electron (ADR-23).

---

## Governance — Provider Integration Layer & Runtime Adapters

**Components Covered:** `5. Provider Integration Layer`, `6. Agent Runtime Adapters`

---

### 1. Provider-Agnostic Design

Governance never assumes a single AI vendor, protocol, or capability set. Every provider/runtime registers through `IProviderAdapter` and publishes an immutable **Capability Manifest** at discovery time.

#### 1.1 Supported Integration Categories
1. **CLI-Based Agents** (e.g., Claude Code CLI, Codex CLI, Gemini CLI, custom agent CLIs): Invoked via supervised child process (`10`) with structured JSON/NDJSON or PTY stream parsing.
2. **API-Based Model Providers** (e.g., OpenAI-compatible HTTP APIs, Anthropic Messages API, Gemini API, local OpenAI-compatible servers): Invoked via HTTPS/loopback HTTP client with streaming SSE/JSON.
3. **MCP-Compatible Agents & Services:** Connected as downstream MCP tool/agent servers via stdio or Streamable HTTP.
4. **Custom Extensible Adapters:** Plugin/adapter contract allowing new runtimes without modifying Core or UI.

---

### 2. Capability Discovery Contract

```json
{
  "adapterId": "string",
  "displayName": "string",
  "kind": "CLI | API | MCP | CUSTOM",
  "version": "string",
  "capabilities": {
    "streaming": true,
    "toolCalling": true,
    "nativeSessions": false,
    "sessionResume": false,
    "fileEdit": false,
    "shellExec": false,
    "mcpClient": false,
    "structuredOutput": true,
    "cancellation": true,
    "usageTelemetry": true
  },
  "health": "READY | MISCONFIGURED | UNAVAILABLE"
}
```

#### Capability Adaptation Rules
- If `nativeSessions === false`, Governance's Session Manager (`4`) synthesizes context windows from persisted session history.
- If `fileEdit === false` or `shellExec === false` (e.g., pure API model), Executor (`8`) executes approved file/shell tools through Governance's own **Execution Gateway (`9`)**.
- If a CLI agent has its own internal tools, Governance confines its working directory/worktree and enforces policy boundaries at the process/workspace level.

---

### 3. Normalized Adapter Lifecycle & Error Handling

- **Discovery & Health Check:** Runs asynchronously on Settings open or explicit test — **never** blocks app startup.
- **Execution Turn:** `startTurn(sessionContext, prompt, policyContext, cancellationToken)` → emits normalized `ProviderEvent` stream (`TEXT_DELTA`, `TOOL_INTENT`, `USAGE`, `ERROR`, `TURN_COMPLETE`).
- **Untrusted Output Rule:** All `ProviderEvent` payloads are treated as untrusted external input; schema-validated before reaching Orchestrator (`7`), Execution Gateway (`9`), or UI (`1`).
- **Timeouts & Cancellation:** Cancellation signal aborts HTTP streams or terminates supervised CLI process trees cleanly.

---

## Governance — Orchestrator & Executor Contract

**Components Covered:** `7. Orchestrator`, `8. Executor`

---

### 1. Role Separation & Authority Matrix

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

### 2. Multi-Executor, Subagents, Progressive Roadmap & Architectural Boundaries (`ODD-05`)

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

### 3. Formal Delegation & Reporting Contracts

#### 3.1 `TaskAssignment` (Orchestrator → Executor)
- `assignmentId`, `correlationId`, `parentSessionId`, `executorSessionId`
- `objective`, `scope`, `nonGoals`, `allowedPaths`, `allowedCommandProfiles`
- `worktreePath` (or workspace root), `acceptanceCriteria`, `timeoutMs`

#### 3.2 `ExecutionReport` (Executor → Orchestrator)
- `assignmentId`, `correlationId`, `status` (`COMPLETED` | `FAILED` | `BLOCKED` | `CANCELLED`)
- `summary`, `modifiedFiles[]` (with diff stats), `commandsExecuted[]` (cmd, exitCode, durationMs)
- `evidenceRefs[]`, `unresolvedIssues[]`

#### 3.3 Failure & Escalation Rules
- If an Executor hits a permission boundary, missing requirement, or repeated failure (`>= 2` failed attempts), it **must** transition to `BLOCKED` and report to the Orchestrator rather than improvising outside its scope.
- Orchestrator evaluates `ExecutionReport` against `acceptanceCriteria` and either accepts, requests targeted remediation, or escalates to the Owner.

---

## Governance — Session, Nested Session & Multi-Agent Communication

**Components Covered:** `4. Session & Nested Session Management`, `14. Event Streaming & Message Routing`

---

### 1. Session Topology

Governance models all conversations and agent work as a **directed tree of persisted sessions**:
- **Root Session:** User ↔ Orchestrator primary conversation.
- **Nested Session:** Child session spawned by an Orchestrator for a specific `TaskAssignment` (e.g., Executor session), linked via `parentSessionId` and `rootSessionId`.
- **Forked / Branched Session:** Branch created from any historical turn (`forkedFromSessionId`, `forkedFromTurnId`) to explore alternatives without mutating the parent timeline.
- **Worktree / Group Organization:** Sessions can be grouped by project, feature group (`groupId`), or bound to an isolated Git worktree (`worktreeId`).
- **Independent Per-Chat Permission Mode (`ODD-04`):** Each chat/session persists its own `permissionMode` (`REVIEW` | `AUTO` | `TURBO`) and `permissionModeSource` (`INHERITED_DEFAULT` | `EXPLICIT_OVERRIDE`) initialized from the current Global Default (`Auto` on first install) at creation time. Changing Chat A never affects Chat B, changing Global Default never modifies existing chats, and an explicit action resets a chat back to Global Default inheritance.

---

### 2. Split View & Real Inter-Agent Communication

Split View is backed by **real persisted routing**, not simulated UI panels:
1. When Orchestrator emits a `TaskAssignment`, Event Router (`14`) persists an `AGENT_DELEGATION` envelope in the Orchestrator session AND creates/appends the corresponding `TASK_RECEIVED` turn in the Executor's nested session.
2. As Executor streams reasoning, tool intents, terminal output, and file edits, events are tagged with `{ rootSessionId, sessionId, correlationId, role, actorId }` and delivered simultaneously to:
   - The **Executor Split Pane** (full live transcript & tool activity).
   - The **Orchestrator Session** (concise live status badge + final `ExecutionReport` envelope).
3. Users can open any two sessions side by side (Orchestrator + Executor, Executor A + Executor B, or Parent + Forked Branch) and inspect live message flow.

---

### 3. Typed Event Envelope (`14`)

```json
{
  "eventId": "uuid",
  "seq": 1042,
  "timestampUtc": "2026-12-25T00:00:00.000Z",
  "correlationId": "uuid",
  "rootSessionId": "sess_root",
  "sessionId": "sess_exec_1",
  "role": "ORCHESTRATOR | EXECUTOR | SYSTEM | OWNER",
  "eventType": "MESSAGE_DELTA | DELEGATION_SENT | EXECUTION_REPORT | TOOL_STARTED | TOOL_FINISHED | TERMINAL_CHUNK | APPROVAL_REQUIRED | SESSION_STATE_CHANGED",
  "payload": {}
}
```

- **Ordering & Backpressure:** Per-session monotonic `seq` guarantees ordered rendering; high-frequency `TERMINAL_CHUNK` events are coalesced (`<= 30–60 Hz` UI batching) with bounded ring buffers so UI responsiveness never degrades.

---

## Governance — Configuration & Secrets Management

**Component Covered:** `18. Configuration & Secrets Management`

---

### 1. Configuration Separation

- **Non-Sensitive Settings (`settings.json`):** UI layout preferences, active workspace ID, provider adapter bindings, role assignments (`Orchestrator`, `Executor`), default command timeouts, Owner-configured `allowedDocRoots`, immutable validation profile manifests (`manifestHash`), `globalDefaultPermissionMode` (`Auto` on first install; applies only to newly created chats), and permission policy profiles. Configured exclusively via **Settings** or contextual drawers (or Owner-authorized config) — never fixed cards on the primary chat screen. Per-chat permission modes (`REVIEW` | `AUTO` | `TURBO`) are persisted separately per session in `governance.db` (never a single shared mutable permission-mode variable).
- **Sensitive Secrets (`secrets/*.dpapi.json`):** Provider API keys, OAuth signing secrets, refresh tokens, and any Owner-managed tunnel credentials/tokens (e.g., Cloudflare Tunnel token if used).

### 2. Secret Protection Invariants

1. **DPAPI Encryption + Restrictive NTFS ACLs:** Every secret file is encrypted using Windows DPAPI (`CurrentUser`) and protected with an explicit NTFS ACL granting `FullControl` only to the Owner SID and `SYSTEM`.
2. **In-Memory Only:** Plaintext secrets are decrypted strictly in-memory inside the adapter or MCP auth layer when needed and never written to SQLite, `settings.json`, logs, or evidence.
3. **Sanitized Child Environments:** Supervised terminal processes (`10`) and CLI agent processes receive an explicit allowlisted environment — Governance secrets are stripped.
4. **Deterministic Redaction:** All log sinks, terminal evidence exporters, and MCP responses run secret-pattern redaction before output.

---

## Governance — Observability & Diagnostics

**Component Covered:** `20. Logging, Diagnostics & Observability`

---

### 1. Correlation & Stage Timestamps

Every user prompt, Orchestrator delegation, Executor turn, supervised command, and Mode A/B MCP request carries a `correlationId`. Mode A brokered requests additionally record:
- `enqueuedAtUtc`
- `claimedAtUtc`
- `completedAtUtc`
- `respondedAtUtc`

### 2. Structured Diagnostics & Health Views

- **Structured JSONL Logs (`logs/*.jsonl`):** Bounded, rotated local logs recording subsystem, `correlationId`, `sessionId`, severity, duration, and sanitized error codes.
- **Diagnostics Panel / Health API:** Surfaces real-time adapter health (`READY` | `MISCONFIGURED` | `UNAVAILABLE`), active supervised child PIDs, SQLite WAL status, and MCP Mode A/B connectivity state without cluttering the primary chat surface.
- **No Unverified Health Claims:** Overall health reports `UNKNOWN` or `DEGRADED` whenever required runtime or remote connectivity checks have not been verified.

---

## Governance — Deployment & Operations


---

### 1. Windows Installation & User-Controlled Auto-Update (`ODD-06` Owner Decided)

*(Supersedes Portable ZIP + PowerShell Installer and MSIX / WinGet Package for V1. WinGet may be considered only as a future distribution channel. Installer/updater tooling builds on Electron (ADR-23).)*

- **Installation Experience (`Governance-Setup.exe`):**
  1. User downloads `Governance-Setup.exe`.
  2. User double-clicks the installer.
  3. Installer automatically installs and configures the application.
  4. Installer creates required shortcuts and application entries.
  5. User launches and uses Governance without manually extracting ZIP archives or executing PowerShell scripts.
- **User-Controlled In-App Auto-Update Experience:**
  1. Governance checks for available application updates (supporting manual update checks as well).
  2. When a newer version is available, the UI informs the user.
  3. The user decides whether to **update**, **postpone**, or **skip** the update (no forced updates without an explicitly approved policy).
  4. After user authorization, Governance downloads the update in the background.
  5. The downloaded package is verified for integrity and authenticity before installation (never trust an unverified update package).
  6. Once ready, the UI presents a **`Restart to Update`** action.
  7. The update is applied via staging during a controlled restart (never modifying actively in-use executable files).
  8. If installation or startup validation fails, the updater rolls back to the previous working version.
- **Installation Scope, Privileges & Directory Separation:**
  - **Per-User Default:** Installs per-user under `%LOCALAPPDATA%\Programs\Governance\` by default, avoiding unnecessary Administrator/UAC elevation for normal installation and user-controlled updates (machine-wide install is not required for V1).
  - **Writable Staging & External User Data:** Update staging lives in `%LOCALAPPDATA%\Governance\updates\staging\`. All user data, workspace files, `governance.db` (SQLite WAL), `settings.json`, `secrets/*.dpapi.json`, `audit/*.jsonl`, `evidence/`, and `backups/` live under `%LOCALAPPDATA%\Governance\` strictly outside replaceable application binaries and protected from update replacement or deletion.
- **Cryptographic Authenticity, Key Lifecycle & Rollback Recovery:**
  - **Authenticity (Not Hash Alone):** Verify downloaded packages using a trusted cryptographic signing mechanism (Authenticode code signing and/or pinned Ed25519/RSA publisher signing key); **SHA-256 hash verification alone is never treated as proof of publisher authenticity**.
  - **Key Rotation, Expiry & Revocation:** Support overlapping trusted key rings for rotation, fail closed on expired or revoked certificates/keys, and support manual recovery via a freshly signed `Governance-Setup.exe`.
  - **Interrupted Updates & Failed Restarts:** Use an atomic staged update transaction log, safely discard interrupted partial downloads, never modify in-use executables, validate startup health after restart, and automatically roll back to the previous working version on failure.
- **Direct Launch:** Opens directly into the chat-centric Workspace shell; provider health checks and optional MCP channels initialize asynchronously.

### 2. Local MCP + On-Demand Tunnel Operations (`ODD-03` Decided)

- **Local-Only Mode:** Loopback stdio/HTTP MCP runs locally on `127.0.0.1` with zero Internet exposure.
- **On-Demand Remote Mode (ChatGPT Web via Owner-Managed Tunnel):**
  1. Owner starts Windows PC.
  2. Owner starts Governance Local Runtime / MCP Server (loopback `127.0.0.1`).
  3. Owner starts the Owner-managed secure tunnel (preferred candidate: **Cloudflare Tunnel**).
  4. ChatGPT Web connects over HTTPS + OAuth 2.1 PKCE (tunnel is transport-only; never substitutes for MCP OAuth).
  5. MCP requests execute locally against the Owner's workspace; Mode A requests fail closed with `APP_OFFLINE` if the Desktop App Execution Gateway (`9`) is offline.
  6. Owner stops the MCP Server and tunnel when finished (**not 24/7**).
- **Offline & Interrupted-Request Behavior:** When the PC is off/sleeping/disconnected or the MCP Server/tunnel is stopped, ChatGPT Web receives an explicit unavailable/connection error (no fabricated results, no remote execution assumed). Graceful shutdown drains/cancels in-flight work, terminates supervised Job Object children, and flushes WAL/audit state; tunnel drops fail in-flight requests cleanly without partial corruption.
- **No Hidden Billing & Tunnel Transport Clarification:** Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state**. Remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure, whereas local-only operation does not require a tunnel. Cloudflare Tunnel availability, account requirements, ChatGPT Web OAuth/SDK/Access compatibility, and free-plan limits must be verified in Phase 1 rather than assumed; any option introducing recurring paid cost requires explicit Owner approval.
