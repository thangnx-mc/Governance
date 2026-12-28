# Governance — Product

> Nguồn chuẩn cho phạm vi, yêu cầu và UX. Chỉ Owner được đổi.

## Governance — Product Constitution

**Product:** Governance  
**Category:** Multi-Provider AI Agent Workspace (Local-First Desktop Platform)  

---

### 1. Mission & Identity

**Governance** is a unified, local-first **Multi-Provider AI Agent Workspace** for Windows. Its purpose is to give the Owner a single, clean, high-visibility desktop environment to connect, configure, orchestrate, observe, and collaborate with multiple AI providers and agent runtimes across software engineering projects.

Governance is **provider-agnostic**. It is not locked to Claude, Codex, Antigravity, ChatGPT, or any single vendor, model, CLI, or transport.

### 2. Core Architectural Pillars

1. **Provider-Agnostic Integration:** First-class support for CLI-based agents, API-based model providers, MCP-compatible agents/services, and extensible custom adapters via capability discovery — never assuming uniform provider capabilities.
2. **Chat-Centric, Minimal Desktop Workspace:** Inspired by modern AI coding applications and IDEs while retaining Governance's own identity. The primary workspace centers on conversation, sessions, Split View multi-agent visibility, integrated terminal/execution monitoring, and file/change inspection — free of fixed provider/model selection cards cluttering the primary chat surface.
3. **Explicit Multi-Agent Role Separation:** Clear authority boundary between **Orchestrator** (requirements analysis, planning, delegation, multi-session coordination, evaluation, user communication) and **Executor** (assigned implementation, approved command execution, builds/tests, evidence production, reporting). Executors never self-approve or expand their own authorization.
4. **Live Split View & Real Inter-Agent Communication:** Side-by-side visibility into Orchestrator ↔ Executor messages, nested/forked sessions, worktree groups, and live agent execution state — backed by real typed event routing, never simulated panels.
5. **Real Terminal & Process Supervision:** Supervised CMD, PowerShell, and runtime processes with live stdout/stderr streaming, exit codes, durations, cancellation, timeouts, and Windows Job Object isolation — never unrestricted remote shell access.
6. **Hybrid MCP Architecture:**
   - **Mode A (App-Backed Execution):** External AI clients (including ChatGPT Web) send authenticated, scoped requests through MCP to the Desktop App / Execution Gateway, which routes approved work to local runtimes/Executors and returns structured evidence without manual copy-paste into CMD.
   - **Mode B (Direct MCP Execution):** Independent, narrowly scoped read/query/evidence tools executed directly by MCP without bypassing Desktop App/Executor permissions.
7. **Security by Design & Zero Hidden Billing:** Least privilege, server-side authorization, path/command policies, DPAPI secret protection, tamper-evident audit logs, prompt-injection defense, and zero mandatory paid infrastructure without explicit Owner approval.

### 3. Explicit Constitutional Boundaries

- **Single-User Local-First Desktop App:** No user account registration, login walls, subscriptions, or billing management.
- **Internal AI Assistant DEFERRED:** Governance does not include an internal chatbot/assistant in this baseline; no architectural coupling to a deferred assistant is permitted.
- **Greenfield Clean Break:** Governance is designed from zero for the Multi-Provider AI Agent Workspace. Previous implementations, assumptions, and constraints do not carry over.

---

## Governance — Product Requirements Specification


---

### 1. Functional Requirements

#### 1.1 Desktop Workspace & UX (`REQ-PRD-001` – `REQ-PRD-008`)
- **`REQ-PRD-001` Direct Launch & Chat-Centric Shell:** Launch directly into a clean, minimal, chat-centric main workspace with no login, account registration, subscription, or blocking startup scan.
- **`REQ-PRD-002` Settings-Only Provider/Model/Role Configuration:** Provider selection, model configuration, runtime parameters, role assignment, and permission policies live in Settings or contextual configuration drawers — **never** as fixed provider/model selection cards on the primary chat screen.
- **`REQ-PRD-003` Project & Workspace Navigation (Thư mục tổng):** Support selecting a single **Projects Root Directory** (thư mục tổng) so any project created inside or placed under it automatically appears as its own separate branch with its own independent permission policy, alongside opening/switching local workspaces, Git worktrees, and session groups.
  - Thư mục tổng **không phải là workspace**.
  - Project mới phát hiện trong thư mục tổng **chưa được MCP truy cập** khi Owner chưa phê duyệt riêng.
  - Khoá (DPAPI/HMAC) và toàn bộ dữ liệu ứng dụng (SQLite, audit, evidence, backups) **nằm ngoài thư mục tổng**.
- **`REQ-PRD-004` Session Tree, Nested Sessions & Branching/Forking:** Support root sessions, nested child sessions (e.g., Orchestrator-delegated Executor sessions), session branching/forking from any turn, and persistent session history.
- **`REQ-PRD-005` Split View Multi-Session & Inter-Agent Visibility:** Allow opening multiple sessions side by side, observing messages forwarded from Orchestrator to Executor, Executor responses, live role status, and active tool/terminal activity.
- **`REQ-PRD-006` Integrated Terminal & Execution Monitor:** Display live CMD/PowerShell/process stdout, stderr, exit code, duration, process status, timeout, and cancellation controls.
- **`REQ-PRD-007` File & Change Inspection:** Provide workspace file browsing, diff/change inspection, and links from agent/terminal outputs to affected files.
- **`REQ-PRD-008` Execution Logs & Diagnostics:** Provide searchable execution logs, event timelines, and diagnostic health views.

#### 1.2 Multi-Provider & Runtime Integration (`REQ-PRD-009` – `REQ-PRD-013`)
- **`REQ-PRD-009` Provider-Agnostic Adapter Interface:** Abstract AI providers behind a uniform `IProviderAdapter` / runtime contract with no vendor lock-in to Claude, Codex, Antigravity, or OpenAI.
- **`REQ-PRD-010` Multiple Integration Modes:** Support CLI-based agents, API-based model providers, MCP-compatible agents/services, and extensible custom runtime adapters.
- **`REQ-PRD-011` Capability Discovery:** Each adapter advertises a structured capability manifest (`streaming`, `toolCalling`, `sessions`, `fileEdit`, `shellExec`, `mcpClient`, `structuredOutput`, `cancellation`); the Workspace and Orchestrator adapt behavior dynamically rather than assuming parity.
- **`REQ-PRD-012` Multi-Executor / Multi-Provider Concurrency:** Support running multiple concurrent Executor instances across different providers within bounded resource and policy limits.
- **`REQ-PRD-013` Untrusted Provider Output Isolation:** Treat all raw provider/model outputs as untrusted data; sanitize/parse before rendering or routing into tool/command execution.

#### 1.3 Orchestrator & Executor Roles (`REQ-PRD-014` – `REQ-PRD-018`)
- **`REQ-PRD-014` Orchestrator Authority:** Orchestrator receives user requests, analyzes requirements, produces plans, assigns tasks to Executors, coordinates nested/parallel sessions, monitors progress, evaluates results/evidence, and communicates with the user.
- **`REQ-PRD-015` Executor Authority & Constraints:** Executor performs assigned implementation work, runs policy-approved commands, builds/tests code, edits permitted files/docs, produces structured execution evidence, and reports to the Orchestrator.
- **`REQ-PRD-016` Prohibition on Self-Approval & Scope Expansion:** Executor must not redefine requirements, approve its own work, or escalate its own permissions.
- **`REQ-PRD-017` Real Inter-Agent Message Routing:** Split View displays actual persisted `Orchestrator ↔ Executor` protocol messages and execution state transitions, not simulated UI text.
- **`REQ-PRD-018` Structured Handoff & Evidence:** Every Executor completion returns structured deliverables, modified-file inventory, command/test exit codes, and evidence references for Orchestrator review.

#### 1.4 Terminal & Process Supervision (`REQ-PRD-019` – `REQ-PRD-023`)
- **`REQ-PRD-019` Supervised Shell & Command Execution:** Support CMD, PowerShell, and build/test subprocesses through the Execution Gateway with real-time stdout/stderr streaming.
- **`REQ-PRD-020` Process Lifecycle & Isolation:** Assign supervised processes to Windows Job Objects (`KILL_ON_JOB_CLOSE`), isolate per-session working directories/worktrees, and track PID, start time, duration, and exit code.
- **`REQ-PRD-021` Cancellation & Timeout Enforcement:** Enforce configurable command timeouts and immediate user/Orchestrator cancellation (process tree termination).
- **`REQ-PRD-022` Policy-Based Command Allowlisting:** Enforce command allowlists, argument validation, and workspace path confinement; never expose unrestricted remote shell access.
- **`REQ-PRD-023` Execution Event Streaming:** Stream structured terminal/process lifecycle events (`STARTED`, `STDOUT`, `STDERR`, `EXITED`, `TIMED_OUT`, `CANCELLED`) to the UI and Event Log.

#### 1.5 Hybrid MCP Architecture (`REQ-PRD-024` – `REQ-PRD-030`, `REQ-PRD-036` – `REQ-PRD-038`)
- **`REQ-PRD-024` Mode A — App-Backed Execution:** External AI clients (e.g., ChatGPT Web) send authenticated, scoped MCP requests; the Request Broker routes them to the Desktop App / Execution Gateway -> appropriate runtime/Executor -> returns structured results and evidence without manual CMD copy-paste.
- **`REQ-PRD-025` Mode B — Direct MCP Runtime (Read, Query & Git State):** MCP exposes independent, bounded tools (read permitted files, search project documentation, inspect Git state, list workspaces/sessions, retrieve execution evidence) that execute directly without requiring the Desktop App.
- **`REQ-PRD-036` Direct MCP Bounded Documentation Editing:** External AI clients can directly create, update, and apply scoped patches to permitted project documentation files (`allowedDocRoots`) under policy-auto-approval (`ODD-08`), enforcing canonical root confinement, symlink/traversal blocking, atomic writes, diff/preview, pre-mutation backup/recovery, `preMutationSha256`/`postMutationSha256` hashes, secret/protected-file exclusion, Owner authorization for policy/root changes, and append-only audit/evidence — distinct from general source-code implementation.
- **`REQ-PRD-037` Direct MCP Predefined Validation Runtime:** External AI clients can invoke predefined, immutable, Owner-configured validation profiles (`ODD-07`) directly through MCP under policy-auto-approval by supplying **`profileId` only** (never arbitrary shell or caller-supplied `manifestHash`; the server resolves the approved manifest and verifies `manifestHash` internally, executing via bounded Job Object and returning `profileVersion`, server-verified `manifestHash`, exit code, stdout/stderr, duration, timeout/cancellation status, and evidence tied to exact commit SHA and worktree) without allowing same-context profile modification and execution.
- **`REQ-PRD-038` Shared Policy & Evidence Contract:** Direct MCP Runtime, Direct MCP Validation Runtime, and App-Backed Execution share identical server-side authorization, path/command policy, correlation ID, audit, and evidence contracts.
- **`REQ-PRD-026` Clear Mode A / Direct Boundary:** Every MCP tool is explicitly classified (`DIRECT_READ` | `DIRECT_DOC_WRITE` | `DIRECT_VALIDATION` | `APP_BACKED`); Direct MCP must never become unrestricted filesystem access, general source-code editing, or arbitrary shell execution.
- **`REQ-PRD-027` Server-Side Authorization & Scope Enforcement:** Authenticate external MCP callers (OAuth 2.1 + PKCE) and enforce tool/project/scope authorization strictly server-side.
- **`REQ-PRD-028` Request Correlation & Idempotency:** Every MCP and App-backed request carries a `correlationId`, idempotency key (where mutating/dispatched), stage timestamps, and bounded TTL.
- **`REQ-PRD-029` Offline / App-Unavailable Handling:** When the Desktop App is offline while Local MCP + tunnel are running, Direct MCP (`13A` + `13B`) continues operating locally within policy while Mode A App-backed requests fail closed with explicit `APP_OFFLINE` diagnostics. When the PC is off/sleeping/disconnected or Local MCP/tunnel is stopped, ChatGPT Web receives an explicit unavailable/connection error (no fabricated completion, no cloud fallback, and no assumed background execution).
- **`REQ-PRD-030` Zero-Cost / No Hidden Billing Default:** Support local-only execution and on-demand Owner-managed tunnel connectivity (Cloudflare Tunnel preferred) with zero mandatory paid cloud infrastructure; verify tunnel free-plan limits and account requirements rather than assuming them, and require explicit Owner approval for any paid infrastructure.

#### 1.6 Security, Persistence & Observability (`REQ-PRD-031` – `REQ-PRD-035`)
- **`REQ-PRD-031` Secret Protection:** Encrypt API keys, OAuth secrets, and tokens with Windows DPAPI (`CurrentUser`) and restrictive NTFS ACLs; never log or expose secrets to providers or MCP responses.
- **`REQ-PRD-032` Tamper-Evident Audit & Evidence Store:** Record all approvals, delegations, command executions, file mutations, and MCP calls in append-only audit logs with correlation IDs.
- **`REQ-PRD-033` Unified Permission Modes & Two-Level Persistence (`ODD-04`):** Enforce unified `Allow` / `Ask` / `Deny` rules across `Review`, `Auto`, and `Turbo` modes with an Owner-controlled permission ceiling, immutable `Deny` rules, independent sandbox enforcement, audit/evidence, and Owner Kill Switch / revocation (`Turbo` minimizes interruptions but never bypasses security boundaries or implicitly authorizes deployment, publishing, production changes, security-policy modification, or privilege escalation). Persist a **Global Default** (`Auto` on first install, changeable in Settings, inherited only by new chats) separately from **Per-Chat Overrides** (independent per chat across restarts, with explicit reset to Global Default inheritance).
- **`REQ-PRD-034` Crash-Safe Persistence & Recovery:** Persist workspaces, sessions, messages, worktrees, and execution records atomically (SQLite WAL + atomic JSON/JSONL) with clean startup recovery.
- **`REQ-PRD-035` Prompt-Injection & Tool-Misuse Defense:** Separate untrusted data/file/model text from control instructions, validate all tool schemas strictly, and prevent indirect prompt injection from triggering unauthorized tools.

---

### 2. Non-Functional Requirements (`REQ-NFR-001` – `REQ-NFR-012`)

- **`REQ-NFR-001` Responsive Startup:** Main window shell renders rapidly without blocking on provider/network/model initialization.
- **`REQ-NFR-002` Streaming Latency:** Agent tokens, inter-agent messages, and terminal stdout/stderr render with low latency (`< 100 ms` UI dispatch from event emission).
- **`REQ-NFR-003` Bounded Memory & Log Buffers:** Terminal scrollback, event streams, and file reads enforce explicit size bounds to prevent UI freeze or OOM.
- **`REQ-NFR-004` Modularity Without Microservice Bloat:** Clean in-process/modular boundaries (with isolated worker/process boundaries only where security or OS process supervision requires it).
- **`REQ-NFR-005` Cross-Provider Portability:** Adding a new CLI, API, or MCP provider requires only a new adapter module + capability manifest, with zero core/UI rewrites.
- **`REQ-NFR-006` Deterministic Testability:** Core orchestration, permission engine, session state machine, and MCP broker are unit/integration testable with fake adapters and virtual clocks.
- **`REQ-NFR-007` Fail-Closed Security Defaults:** Unknown tools, missing scopes, unverified paths, or ambiguous policies always deny by default.
- **`REQ-NFR-008` Clean Lifecycle & Shutdown:** Closing the app cleanly terminates supervised child processes via Job Objects and flushes WAL/audit state.
- **`REQ-NFR-009` Windows 11 First-Class Compatibility:** Native Windows paths, ConPTY/Job Objects, NTFS ACLs, and DPAPI support.
- **`REQ-NFR-010` Diagnostic Transparency:** Every failed execution or MCP timeout surfaces exact stage timestamps, exit code, and correlation ID.
- **`REQ-NFR-011` Zero Vendor Lock-In:** Local project data, session history, and evidence use open, inspectable formats (SQLite / JSON / Markdown).
- **`REQ-NFR-012` Deferred Assistant Isolation:** Zero runtime or schema dependency on the deferred Internal AI Assistant.

---

## Governance — UX & UI Design Principles


---

### 1. Design Philosophy

Governance delivers a **clean, modern, minimal, chat-centric desktop workspace** built with **React + TypeScript** (`ODD-01`; Electron host, ADR-23) inspired by contemporary AI coding applications and IDEs — focused on clarity, high signal-to-noise ratio, and real-time operational visibility.

### 2. Primary Workspace Layout

```text
+----------------------------------------------------------------------------------+
| [Project / Worktree Switcher]   [Layout: Single | Split | Focus]   [Settings]    |
+--------------------+-------------------------------------+-----------------------+
|                    |                                     |                       |
|  SESSION TREE      |  PRIMARY CHAT / ORCHESTRATOR        |  SPLIT VIEW /         |
|  - Project A       |  - User <-> Orchestrator stream     |  EXECUTOR / INSPECTOR |
|    - Root Session  |  - Plan & delegation cards          |  - Live Executor      |
|      - Nested Exec |  - Inline approval prompts          |    session or forked  |
|      - Forked Br.  |                                     |    branch             |
|                    |  [Composer: message, @file, /cmd]   |  - Real-time role     |
|                    +-------------------------------------+    messages & state   |
|  ACTIVE AGENTS     |  BOTTOM DRAWER (Collapsible)                                |
|  - Orch: Planning  |  [Terminal]  [Execution Logs]  [Changed Files / Diff]       |
|  - Exec-1: Testing |  > dotnet test ...  [exit 0 | 2.1s | Cancel]                |
+--------------------+-------------------------------------------------------------+
```

### 3. Non-Negotiable UX Rules

1. **No Fixed Provider/Model Cards on Primary Chat Screen:**
   - The main chat view must **never** display static provider or model selection cards, marketing tiles, or configuration forms.
   - Provider selection, model selection, API keys, runtime paths, role assignments, and the **Global Default permission mode** (`Auto` on first install) belong in **Settings** (while each chat displays a compact **Per-Chat permission mode selector** for `Review` | `Auto` | `Turbo` with reset-to-Global-Default inheritance).
2. **Chat-Centric Primary Focus:**
   - Opening Governance lands directly in the active workspace and chat composer — zero login, zero onboarding wall, zero mandatory startup scan.
3. **Real Split View (Not Simulated Dual Chat):**
   - Split View renders live, persisted sessions side by side: e.g., **Orchestrator** on the left and **Executor** (or a forked/nested session) on the right.
   - Users can follow the exact delegation prompt sent from Orchestrator → Executor, watch Executor's live tool/terminal actions, and see the structured report returned to Orchestrator.
4. **Progressive Disclosure of Complexity:**
   - Nested sessions, forked branches, and worktree groups appear cleanly in the left session tree.
   - Terminal output, file diffs, and execution logs live in collapsible inspector/drawer panels so the conversation remains uncluttered while full runtime detail is one click away.
5. **Clear Role & Status Indicators:**
   - Every session clearly shows its role (`Orchestrator`, `Executor`), active provider/adapter badge (subtle, non-intrusive), current state (`IDLE`, `THINKING`, `EXECUTING_TOOL`, `RUNNING_COMMAND`, `WAITING_APPROVAL`, `COMPLETED`, `FAILED`), and elapsed duration.
6. **Human-in-the-Loop Clarity:**
   - Pending Owner approvals (e.g., destructive command, outside-policy edit, Mode A MCP request requiring confirmation) render as crisp, inline action cards showing exact scope, command/path, and risk — never buried in modal storms.
7. **Responsive, Non-Blocking UI:**
   - All provider I/O, terminal streaming, file diffing, and MCP traffic run asynchronously off the UI thread with bounded scrollback buffers.

---

## Governance — Explicit Non-Goals & Deferred Features


---

### 1. Explicit Non-Goals (Out of Product Scope)

| ID | Non-Goal | Rationale |
|---|---|---|
| `NG-01` | **User Account Registration, Login, or Auth Walls** | Governance is a single-user, local-first personal desktop workspace. |
| `NG-02` | **Subscriptions, Billing, or SaaS Multi-Tenancy** | No payment processing, license tiers, or mandatory paid cloud infrastructure. |
| `NG-03` | **Vendor / Provider Lock-In** | Must never couple core workflows exclusively to Claude, Codex, Antigravity, or OpenAI. |
| `NG-04` | **Fixed Provider/Model Selection Cards on Primary Chat Screen** | Provider, model, role, and permission configuration belong in Settings/contextual config. |
| `NG-05` | **Unrestricted Remote Shell via MCP** | External MCP clients must never gain arbitrary CMD/PowerShell execution bypassing allowlists and policies. |
| `NG-06` | **Executor Self-Approval or Requirement Redefinition** | Executors cannot approve their own deliverables or expand their own permissions. |
| `NG-07` | **Premature Microservices / Distributed Orchestration** | Prefer a clean, modular local-first architecture with process isolation only where security/OS supervision requires it. |
| `NG-08` | **Backward Compatibility with Prior Implementations** | Prior source code is scheduled for complete replacement; no compatibility layers are preserved unless explicitly approved by the Owner. |

---

### 2. Explicitly Deferred Features

#### `DEF-01` — Internal AI Assistant (DEFERRED)
- **Status:** `EXPLICITLY DEFERRED`
- **Scope Excluded:** Built-in local assistant loops, external chat-channel assistant bots, local model download managers, and GPU/VRAM admission for internal assistant runtimes.
- **Architectural Rule:** Do **not** build an internal assistant service or introduce schema, startup, or UI dependencies on it during this greenfield baseline. Multi-provider AI interactions occur through the **Provider Integration Layer** and **Orchestrator/Executor** adapters.
