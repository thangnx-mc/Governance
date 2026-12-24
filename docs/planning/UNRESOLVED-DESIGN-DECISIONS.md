# Governance — Design Decisions (`ODD-01` – `ODD-08`)

**Status:** `ODD-01/02/03/04 OWNER DECIDED; ODD-07/08 ARCHITECT DELEGATED; ODD-05/06 PENDING OWNER DECISION (Electron vs. Tauri Host Selection Open)`

---

## 1. Unresolved Owner Design Decisions (`PENDING OWNER DECISION`)

These consequential architectural choices remain explicitly open and must be resolved by the Owner before the corresponding implementation Phases are authorized.

| ID | Decision Topic | Blocking Phase | Status | Options & Trade-Offs |
|---|---|---|---|---|
| `ODD-05` | **Git Worktree Isolation Default** | Phase 4 | `PENDING OWNER DECISION` | **A) Auto-create isolated worktree** per Executor task (zero parallel file collisions, higher disk/branch cleanup overhead).<br>**B) Shared workspace by default**, opt-in worktree for parallel Executors. |
| `ODD-06` | **Desktop Packaging & Update Mechanism** | Phase 6 | `PENDING OWNER DECISION` | **A) Portable Zip + Two-Phase PowerShell Installer** (zero code-signing cert required, atomic swap + rollback).<br>**B) MSIX / WinGet Package** (native Windows install/update UX, requires signing cert). |

> [!NOTE]
> **Separate Open Technical Sub-Selection (`ODD-01` Host Container):** Under `ODD-01`, the Owner selected **React + TypeScript** as the Desktop UI framework/language, while **Electron vs. Tauri** remains a separate unresolved technical selection prior to Phase 3 host integration.

---

## 2. Resolved Design Decisions (`ODD-01`, `ODD-02`, `ODD-03`, `ODD-04`, `ODD-07`, `ODD-08`)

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
