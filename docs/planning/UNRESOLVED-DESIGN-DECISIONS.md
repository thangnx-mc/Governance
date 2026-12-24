# Governance — Design Decisions (`ODD-01` – `ODD-08`)

**Status:** `ODD-01/02/03/04/05/06 OWNER DECIDED; ODD-07/08 ARCHITECT DELEGATED (Electron vs. Tauri Host Selection Open)`

---

## 1. Remaining Unresolved Technical Selection (`PENDING DECISION`)

All eight numbered design decisions (`ODD-01`–`ODD-08`) have been resolved (`ODD-01`–`ODD-06` `OWNER DECIDED`; `ODD-07`–`ODD-08` `ARCHITECT DELEGATED`). The following technical sub-selection remains explicitly open and must not be silently decided:

| Topic | Parent Decision | Blocking Phase | Status | Scope & Dependency |
|---|---|---|---|---|
| **Desktop Host Container (`Electron vs. Tauri`)** | `ODD-01` (`React + TypeScript`) | Phase 3 (host integration) & Phase 6 (concrete installer/updater) | `PENDING TECHNICAL SELECTION` | Concrete desktop host shell, native bridge integration, and specific `Governance-Setup.exe` / updater technology depend on evaluating and selecting Electron vs. Tauri. |

---

## 2. Resolved Design Decisions (`ODD-01` – `ODD-08`)

### `ODD-01` — Desktop UI Stack
- **Status:** `OWNER DECIDED (Option B: React + TypeScript)`
- **Target Phase:** Phase 3
- **Decision Statement:**
  - **React** is the Desktop UI framework and **TypeScript** is the Desktop UI language.
  - **Electron vs. Tauri** remains a separate unresolved technical selection and must not be silently chosen.
  - Distinct from `ODD-02` (Core Runtime Language).

### `ODD-02` — Core Runtime Language
- **Status:** `OWNER DECIDED (Option A: Node.js / TypeScript Core Runtime)`
- **Target Phase:** Phase 0 & Phase 2
- **Decision Statement:**
  - V1 uses **one TypeScript Core Runtime on Node.js**.
  - The MCP Server (`11`, `12`, `13A`, `13B`) and Provider Adapters (`5`, `6`) run on Node.js.
  - Windows native integration (ConPTY, Windows Job Objects, DPAPI, NTFS ACLs) uses explicitly scoped native boundaries/helpers.
  - **No .NET Core runtime or .NET/Node IPC architecture in V1.** A future V2 hybrid architecture is roadmap-only and explicitly out of V1 scope.

### `ODD-03` — MCP Deployment Topology
- **Status:** `OWNER DECIDED (Option B: Local MCP + Owner-Managed Secure Tunnel)`
- **Target Phase:** Phase 1
- **Decision Statement:**
  - The MCP Server, Local Runtime, and MCP Direct Runtime run **locally on the Owner's Windows PC**, bound strictly to loopback (`127.0.0.1` / `localhost`) — never exposed directly to the public Internet.
  - External AI clients (such as ChatGPT Web) connect to the local MCP Server through an **Owner-managed secure tunnel** (**Cloudflare Tunnel** is the preferred candidate).
  - **On-Demand Lifecycle (Not 24/7):** 1) Owner starts PC → 2) Owner starts Governance Local Runtime / MCP Server → 3) Owner starts secure tunnel → 4) ChatGPT Web connects → 5) MCP requests execute locally → 6) Owner stops MCP Server and tunnel when finished.
  - **No Cloud-Hosted Platform Dependencies:** Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state** (no Cloudflare Workers Gateway, no Cloudflare D1, no Durable Objects). Remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure; local-only operation does not require a tunnel. Source code, docs, build/test, and evidence stay local.
- **Consequences & Security Implications:**
  - **Offline Behavior:** When the PC is off/sleeping/disconnected or the local MCP Server/tunnel is stopped, ChatGPT Web cannot access local MCP and receives an explicit unavailable/connection error (no fabricated results, no remote/background execution assumed). Mode A App-backed execution continues failing closed with `APP_OFFLINE` when the Desktop App Execution Gateway (`9`) is offline.
  - **Transport-Only Boundary:** The tunnel is transport/connectivity **only** — never the MCP Server, authorization engine, execution runtime, or cloud broker.
  - **Mandatory Application-Layer Auth & Compatibility Verification:** Application-layer MCP OAuth 2.1 + PKCE remains mandatory. Phase 1 must explicitly investigate and verify compatibility between ChatGPT Web remote MCP auth, the selected MCP SDK, and Cloudflare Tunnel / Cloudflare Access (Cloudflare Access alone does **not** substitute for MCP OAuth).
  - **Cost & Operations:** No mandatory paid cloud infrastructure; Cloudflare Tunnel availability, account requirements, auth compatibility, and free-plan limits must be verified rather than assumed.

### `ODD-04` — General Source Edits and Build/Test Permissions
- **Status:** `OWNER DECIDED (Unified Fine-Grained Permission System: Review / Auto / Turbo + Two-Level Persistence)`
- **Target Phase:** Phase 4
- **Decision Statement:**
  - Adopt a unified fine-grained permission system inspired by Claude Code and Google Antigravity, with three modes: **`Review`**, **`Auto`**, and **`Turbo`**.
  - **Mandatory Permission Behavior:**
    - Unified **`Allow` / `Ask` / `Deny`** rule evaluation.
    - Owner-controlled permission ceiling and **immutable `Deny` rules**.
    - Sandbox enforcement operates **independently** of permission decisions.
    - Append-only audit logging and structured evidence for actions.
    - **Owner Kill Switch** and live permission revocation.
    - **`Turbo` minimizes interruptions but CANNOT bypass security boundaries.** Deployment, publishing, production changes, security-policy modification, and privilege escalation must never become implicitly authorized by `Turbo`.
    - Workspace-scoped edits and approved build/test operations can execute automatically when policy permits; sensitive operations require explicit approval or are denied.
  - **Mandatory Two-Level Persistence Model:**
    - **Global Default:** First installation defaults to **`Auto`**. Owner can change Global Default in Settings. New chats inherit the current Global Default. Changing Global Default **never** modifies existing chats.
    - **Per-Chat Override:** Every chat has an independent permission mode. Changing Chat A must not affect Chat B. Per-chat selection persists across application restarts. Changing Global Default affects only subsequently created chats. An explicit action is provided to reset a chat back to Global Default inheritance. Global configuration (`settings.json`) and session configuration (`governance.db`) are stored separately — **never** as a single shared mutable permission-mode variable.

### `ODD-05` — Adaptive Workspace Isolation
- **Status:** `OWNER DECIDED (Approved — Adaptive Workspace Isolation (B+))`
- **Target Phase:** Phase 4 (foundations & contracts in V1; progressive stages beyond V1)
- **Decision Statement:**
  - **Workspace Policy:**
    - **Single Executor:** Shared Workspace.
    - **Read-only Subagent:** Inherit Workspace.
    - **Subagent with Write Access:** File Ownership or isolated workspace.
    - **Parallel Executors:** Isolated Git worktree by default.
    - **Swarm / Agent Teams:** Workspace ownership plus an explicit integration gate.
    - **Agent Crash:** Preserve uncommitted and unprotected changes; **never** automatically delete potentially valuable work.
  - **File Ownership Lock Mechanism:**
    - **Lock Metadata:** `agentId`, `sessionId`, `workspaceId`, `canonicalPath`, `acquiredAtUtc`, `heartbeatAtUtc`, `leaseMs`, and `status` (`ACTIVE` | `RELEASED` | `RECOVERED_STALE`).
    - **Atomic Acquisition & Release:** Transactional SQLite acquisition/release keyed on `(workspaceId, canonicalPath)` with `UNIQUE` active-lock enforcement.
    - **Active-Owner Protection:** Release requires matching `(agentId, sessionId)` (or explicit Owner administrative override); prevents releasing another active Agent's lock.
    - **Crash Detection & Stale-Lock Recovery:** **Never use timeout alone as proof that a lock is stale.** Stale-lock recovery requires corroborated liveness failure (expired lease / missed heartbeat **plus** confirmed dead/exited owner process or terminated/crashed session state).
    - **Uncommitted Change Preservation:** When recovering a stale lock after a crash, preserve all uncommitted/unprotected changes for inspection/recovery — never auto-delete.
    - **Isolation Fallback:** Whenever independent write ownership cannot be established safely (e.g., overlapping paths or active lock held by another writer), fall back to isolated Git worktree execution.
  - **Integration & Verification:**
    - Every Agent's changes must be reviewed and verified before integration.
    - Integration must not silently overwrite another Agent's changes.
    - Workspace isolation and Multi-Agent Orchestration are separate architectural concerns (`ODD-05` governs workspace and Git isolation, not the complete orchestration design).
  - **Progressive Roadmap:**
    1. Single Executor + Subagents *(V1 foundation)*.
    2. Parallel Executors *(V1 foundation)*.
    3. Swarm / Agent Teams *(future roadmap — contracts/foundations only in V1)*.
    4. Advanced Orchestration *(future roadmap — not implemented in V1)*.
  - **Architectural Boundaries & Future Capabilities:**
    - **Reference Models:** Antigravity (orchestration patterns, Subagents, Swarm, Teamwork, task delegation); Claude Code (workspace isolation and worktree-based execution); OrcaRouter (model routing, cost control, observability, API-key management, replay — never a replacement for Governance's Orchestrator or workspace manager).
    - **Future Agent Resource Manager (Roadmap Capability):** Concurrency and per-Agent/session resource budgets, token and monetary budgets, context budgets and delegation depth, timeouts and cancellation propagation, model/provider routing and rate-limit awareness.
    - **Agent Instances vs. Role Configurations:** Multiple Agent instances may use the same role configuration while maintaining independent task context and resource budgets. Multiple configured roles do **not** guarantee additional provider capacity or free API usage.

### `ODD-06` — Desktop Packaging & Update Mechanism
- **Status:** `OWNER DECIDED (Approved — EXE Installer + User-Controlled In-App Auto Update)`
- **Target Phase:** Phase 6
- **Supersedes:** Portable ZIP + PowerShell Installer and MSIX / WinGet Package (neither is retained as the selected V1 approach; WinGet may be considered only as a future distribution channel).
- **Decision Statement:**
  - **Installation Experience:**
    1. User downloads `Governance-Setup.exe`.
    2. User double-clicks the installer.
    3. Installer automatically installs and configures the application.
    4. Installer creates required shortcuts and application entries.
    5. User launches and uses Governance without manually extracting ZIP archives or executing PowerShell scripts.
  - **User-Controlled Update Experience:**
    1. Governance checks for available application updates (including manual update checks).
    2. When a newer version is available, the UI informs the user.
    3. User decides whether to update, postpone, or skip the update (no forced updates without an explicitly approved policy).
    4. Application downloads the update in the background after user authorization.
    5. Downloaded package is verified for integrity and authenticity before installation (never trust an unverified package).
    6. Once ready, the application presents a `Restart to Update` action.
    7. Update is applied during a controlled restart using staging (avoiding modification of actively in-use executables).
    8. If installation or startup validation fails, the updater restores the previous working version.
  - **Installation Scope, Privileges & Directory Separation:**
    - **Per-User Default Installation:** Per-user installation under `%LOCALAPPDATA%\Programs\Governance\` is the preferred V1 default, avoiding unnecessary UAC / Administrator privilege elevation during normal install and user-controlled updates (machine-wide `Program Files` install is not required for V1 and would require explicit admin elevation).
    - **Directory Separation:** Application binaries live in `%LOCALAPPDATA%\Programs\Governance\`; writable update staging lives in `%LOCALAPPDATA%\Governance\updates\staging\`; user data, workspace files, `settings.json`, `governance.db`, and DPAPI credentials (`secrets/*.dpapi.json`) remain strictly outside replaceable binaries under `%LOCALAPPDATA%\Governance\`.
  - **Cryptographic Authenticity, Key Lifecycle, Interrupted Update & Recovery:**
    - **Publisher Authenticity (Not Hash Alone):** Update package authenticity MUST be verified using a trusted cryptographic signing mechanism (Authenticode code signing and/or pinned Ed25519/RSA publisher signing key). **SHA-256 hash verification alone MUST NOT be treated as proof of publisher authenticity.**
    - **Key Rotation, Expiry/Revocation & Recovery:** Support pinned-key rotation via overlapping trusted key rings, reject expired or revoked certificates/keys fail-closed, and provide a manual signed-installer recovery path (`Governance-Setup.exe`) if auto-update trust fails.
    - **Interrupted Update, Failed Restart & Rollback:** Maintain an atomic staged update transaction log, clean up partial downloads safely, never modify actively in-use binaries, run post-restart startup health validation, and automatically roll back to the previous working version on install or startup validation failure.
    - **Technology Boundary:** Concrete installer and updater technology depends on the unresolved `ODD-01` `Electron vs. Tauri` host selection; framework compatibility must be evaluated before choosing a specific updater implementation.

### `ODD-07` — Validation Profile Execution
- **Status:** `ARCHITECT DELEGATED (Immutable Hash-Verified Validation Profiles)`
- **Target Phase:** Phase 1
- **Decision Statement:**
  - Policy-auto-approve **only** immutable, explicitly Owner-configured, versioned, hash-verified validation profiles.
  - `run_validation_profile` accepts **`profileId` only** (plus optional bounded `worktreeId`) — **never** arbitrary shell commands or caller-supplied `manifestHash`.
  - The server resolves the Owner-approved manifest and verifies its `manifestHash` internally before execution (fixing executable, arguments, `cwd`, environment policy, timeout, resource limits, and output handling).
  - Profile registration and modification require explicit Owner authorization; an AI caller cannot modify a profile and execute it in the same authorization context.
- **Consequences & Security Implications:**
  - Every validation run executes under Windows Job Object supervision (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) and records `profileId`, `profileVersion`, `manifestHash`, `commitSha`, `worktreePath`, `exitCode`, `durationMs`, timeout/cancel status, and `evidenceId`.
  - Unknown, modified, unverified, or unauthorized profiles fail closed; zero unrestricted CMD/PowerShell/shell execution is permitted via Direct MCP.

### `ODD-08` — Documentation Mutation
- **Status:** `ARCHITECT DELEGATED (Policy-Auto-Approved Bounded Documentation Mutations inside allowedDocRoots)`
- **Target Phase:** Phase 1
- **Decision Statement:**
  - Policy-auto-approve bounded documentation mutations (`create_doc_file`, `update_doc_file`, `patch_doc_file`) strictly inside explicitly Owner-configured `allowedDocRoots` and approved documentation file types; never expands into general source-code modification (`implementation/`, `src/`, build configs, secrets).
  - Dry-run preview (`dryRun: true`) remains available, but a separate per-write Owner prompt is not required for mutations covered by the approved policy.
  - Policy, `allowedDocRoots`, and protected-file rule changes require explicit Owner authorization.
- **Consequences & Security Implications:**
  - Mandatory canonical path validation (`realpath`), rejecting traversal (`..`), symlinks, NTFS junctions, dangling links, protected files, secrets, `.git`, and outside-root paths.
  - Atomic writes, pre-mutation backup/snapshot (`backupRef`), diff returned (`diffSummary`), pre-mutation and post-mutation SHA-256 hashes recorded (`preMutationSha256`, `postMutationSha256`), append-only audit record + structured evidence, and rollback/recovery preserved.
