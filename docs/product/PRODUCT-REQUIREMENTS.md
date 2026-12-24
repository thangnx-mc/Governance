# Governance — Product Requirements Specification

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Source of Truth:** [Product Constitution](PRODUCT-CONSTITUTION.md)

---

## 1. Functional Requirements

### 1.1 Desktop Workspace & UX (`REQ-PRD-001` – `REQ-PRD-008`)
- **`REQ-PRD-001` Direct Launch & Chat-Centric Shell:** Launch directly into a clean, minimal, chat-centric main workspace with no login, account registration, subscription, or blocking startup scan.
- **`REQ-PRD-002` Settings-Only Provider/Model/Role Configuration:** Provider selection, model configuration, runtime parameters, role assignment, and permission policies live in Settings or contextual configuration drawers — **never** as fixed provider/model selection cards on the primary chat screen.
- **`REQ-PRD-003` Project & Workspace Navigation:** Support opening, switching, and organizing local workspaces/projects, Git worktrees, and session groups.
- **`REQ-PRD-004` Session Tree, Nested Sessions & Branching/Forking:** Support root sessions, nested child sessions (e.g., Orchestrator-delegated Executor sessions), session branching/forking from any turn, and persistent session history.
- **`REQ-PRD-005` Split View Multi-Session & Inter-Agent Visibility:** Allow opening multiple sessions side by side, observing messages forwarded from Orchestrator to Executor, Executor responses, live role status, and active tool/terminal activity.
- **`REQ-PRD-006` Integrated Terminal & Execution Monitor:** Display live CMD/PowerShell/process stdout, stderr, exit code, duration, process status, timeout, and cancellation controls.
- **`REQ-PRD-007` File & Change Inspection:** Provide workspace file browsing, diff/change inspection, and links from agent/terminal outputs to affected files.
- **`REQ-PRD-008` Execution Logs & Diagnostics:** Provide searchable execution logs, event timelines, and diagnostic health views.

### 1.2 Multi-Provider & Runtime Integration (`REQ-PRD-009` – `REQ-PRD-013`)
- **`REQ-PRD-009` Provider-Agnostic Adapter Interface:** Abstract AI providers behind a uniform `IProviderAdapter` / runtime contract with no vendor lock-in to Claude, Codex, Antigravity, or OpenAI.
- **`REQ-PRD-010` Multiple Integration Modes:** Support CLI-based agents, API-based model providers, MCP-compatible agents/services, and extensible custom runtime adapters.
- **`REQ-PRD-011` Capability Discovery:** Each adapter advertises a structured capability manifest (`streaming`, `toolCalling`, `sessions`, `fileEdit`, `shellExec`, `mcpClient`, `structuredOutput`, `cancellation`); the Workspace and Orchestrator adapt behavior dynamically rather than assuming parity.
- **`REQ-PRD-012` Multi-Executor / Multi-Provider Concurrency:** Support running multiple concurrent Executor instances across different providers within bounded resource and policy limits.
- **`REQ-PRD-013` Untrusted Provider Output Isolation:** Treat all raw provider/model outputs as untrusted data; sanitize/parse before rendering or routing into tool/command execution.

### 1.3 Orchestrator & Executor Roles (`REQ-PRD-014` – `REQ-PRD-018`)
- **`REQ-PRD-014` Orchestrator Authority:** Orchestrator receives user requests, analyzes requirements, produces plans, assigns tasks to Executors, coordinates nested/parallel sessions, monitors progress, evaluates results/evidence, and communicates with the user.
- **`REQ-PRD-015` Executor Authority & Constraints:** Executor performs assigned implementation work, runs policy-approved commands, builds/tests code, edits permitted files/docs, produces structured execution evidence, and reports to the Orchestrator.
- **`REQ-PRD-016` Prohibition on Self-Approval & Scope Expansion:** Executor must not redefine requirements, approve its own work, or escalate its own permissions.
- **`REQ-PRD-017` Real Inter-Agent Message Routing:** Split View displays actual persisted `Orchestrator ↔ Executor` protocol messages and execution state transitions, not simulated UI text.
- **`REQ-PRD-018` Structured Handoff & Evidence:** Every Executor completion returns structured deliverables, modified-file inventory, command/test exit codes, and evidence references for Orchestrator review.

### 1.4 Terminal & Process Supervision (`REQ-PRD-019` – `REQ-PRD-023`)
- **`REQ-PRD-019` Supervised Shell & Command Execution:** Support CMD, PowerShell, and build/test subprocesses through the Execution Gateway with real-time stdout/stderr streaming.
- **`REQ-PRD-020` Process Lifecycle & Isolation:** Assign supervised processes to Windows Job Objects (`KILL_ON_JOB_CLOSE`), isolate per-session working directories/worktrees, and track PID, start time, duration, and exit code.
- **`REQ-PRD-021` Cancellation & Timeout Enforcement:** Enforce configurable command timeouts and immediate user/Orchestrator cancellation (process tree termination).
- **`REQ-PRD-022` Policy-Based Command Allowlisting:** Enforce command allowlists, argument validation, and workspace path confinement; never expose unrestricted remote shell access.
- **`REQ-PRD-023` Execution Event Streaming:** Stream structured terminal/process lifecycle events (`STARTED`, `STDOUT`, `STDERR`, `EXITED`, `TIMED_OUT`, `CANCELLED`) to the UI and Event Log.

### 1.5 Hybrid MCP Architecture (`REQ-PRD-024` – `REQ-PRD-030`, `REQ-PRD-036` – `REQ-PRD-038`)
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

### 1.6 Security, Persistence & Observability (`REQ-PRD-031` – `REQ-PRD-035`)
- **`REQ-PRD-031` Secret Protection:** Encrypt API keys, OAuth secrets, and tokens with Windows DPAPI (`CurrentUser`) and restrictive NTFS ACLs; never log or expose secrets to providers or MCP responses.
- **`REQ-PRD-032` Tamper-Evident Audit & Evidence Store:** Record all approvals, delegations, command executions, file mutations, and MCP calls in append-only audit logs with correlation IDs.
- **`REQ-PRD-033` Unified Permission Modes & Two-Level Persistence (`ODD-04`):** Enforce unified `Allow` / `Ask` / `Deny` rules across `Review`, `Auto`, and `Turbo` modes with an Owner-controlled permission ceiling, immutable `Deny` rules, independent sandbox enforcement, audit/evidence, and Owner Kill Switch / revocation (`Turbo` minimizes interruptions but never bypasses security boundaries or implicitly authorizes deployment, publishing, production changes, security-policy modification, or privilege escalation). Persist a **Global Default** (`Auto` on first install, changeable in Settings, inherited only by new chats) separately from **Per-Chat Overrides** (independent per chat across restarts, with explicit reset to Global Default inheritance).
- **`REQ-PRD-034` Crash-Safe Persistence & Recovery:** Persist workspaces, sessions, messages, worktrees, and execution records atomically (SQLite WAL + atomic JSON/JSONL) with clean startup recovery.
- **`REQ-PRD-035` Prompt-Injection & Tool-Misuse Defense:** Separate untrusted data/file/model text from control instructions, validate all tool schemas strictly, and prevent indirect prompt injection from triggering unauthorized tools.

---

## 2. Non-Functional Requirements (`REQ-NFR-001` – `REQ-NFR-012`)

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
