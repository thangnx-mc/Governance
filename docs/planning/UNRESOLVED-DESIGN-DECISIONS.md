# Governance — Design Decisions (`ODD-01` – `ODD-08`)

**Status:** `PROPOSED GREENFIELD BASELINE — PARTIALLY RESOLVED (ODD-03, ODD-07, ODD-08 RESOLVED; ODD-01, ODD-02, ODD-04, ODD-05, ODD-06 PENDING OWNER DECISION)`

---

## 1. Unresolved Owner Design Decisions (`PENDING OWNER DECISION`)

These consequential architectural choices remain explicitly open and must be resolved by the Owner before the corresponding implementation Phases are authorized.

| ID | Decision Topic | Blocking Phase | Status | Options & Trade-Offs |
|---|---|---|---|---|
| `ODD-01` | **Desktop UI Stack** | Phase 3 | `PENDING OWNER DECISION` | **A) WPF / .NET 10:** Low RAM, native Win32/Job Object/UIA integration, less rich web-style markdown/diff ecosystem.<br>**B) Electron or Tauri + React/TS:** Rich modern chat/diff/terminal UI ecosystem, higher bundle/WebView complexity.<br>**C) WinUI 3:** Modern Fluent look, heavier Windows App SDK packaging. |
| `ODD-02` | **Core Runtime Language** | Phase 0 & 2 | `PENDING OWNER DECISION` | **A) Node.js / TypeScript:** Direct reuse of TypeScript MCP SDK & AI provider SDKs; requires IPC bridge if UI is .NET.<br>**B) .NET 10 (C#):** Single-process with WPF/WinUI and native Win32; fewer off-the-shelf JS/TS provider SDKs.<br>**C) Hybrid (.NET UI + Node/TS Core):** Best of both ecosystems at the cost of a typed local IPC boundary. |
| `ODD-04` | **Default Executor Policy for General Source Edits & Build/Test Commands** | Phase 4 | `PENDING OWNER DECISION` | **A) Workspace-Scoped Auto-Approve** for edits inside assigned worktree & allowlisted build/test profiles (prompt only for destructive/external ops).<br>**B) Plan-Level Approval** (approve Orchestrator plan once, Executor runs within plan).<br>**C) Prompt-Every-Mutation** (strictest, highest friction). |
| `ODD-05` | **Git Worktree Isolation Default** | Phase 4 | `PENDING OWNER DECISION` | **A) Auto-create isolated worktree** per Executor task (zero parallel file collisions, higher disk/branch cleanup overhead).<br>**B) Shared workspace by default**, opt-in worktree for parallel Executors. |
| `ODD-06` | **Desktop Packaging & Update Mechanism** | Phase 6 | `PENDING OWNER DECISION` | **A) Portable Zip + Two-Phase PowerShell Installer** (zero code-signing cert required, atomic swap + rollback).<br>**B) MSIX / WinGet Package** (native Windows install/update UX, requires signing cert). |

---

## 2. Resolved Design Decisions (`ODD-03`, `ODD-07`, `ODD-08`)

### `ODD-03` — Remote MCP Connectivity Topology
- **Status:** `OWNER DECIDED (Option B: Local MCP + Owner-Managed Secure Tunnel)`
- **Target Phase:** Phase 1
- **Decision Statement:**
  - The MCP Server, Local Runtime, and MCP Direct Runtime run **locally on the Owner's Windows PC**, bound strictly to loopback (`127.0.0.1` / `localhost`) — never exposed directly to the public Internet.
  - External AI clients (such as ChatGPT Web) connect to the local MCP Server through an **Owner-managed secure tunnel** (**Cloudflare Tunnel** is the preferred candidate).
  - **On-Demand Lifecycle (Not 24/7):** 1) Owner starts PC → 2) Owner starts Governance Local Runtime / MCP Server → 3) Owner starts secure tunnel → 4) ChatGPT Web connects → 5) MCP requests execute locally → 6) Owner stops MCP Server and tunnel when finished.
  - **Zero Cloud Platform Dependencies for Direct MCP:** No Cloudflare Workers Gateway, no Cloudflare D1, no Durable Objects, no cloud-hosted request queue, and no persistent cloud application state. Source code, docs, build/test, and evidence stay local.
- **Consequences & Security Implications:**
  - **Offline Behavior:** When the PC is off/sleeping/disconnected or the local MCP Server/tunnel is stopped, ChatGPT Web cannot access local MCP and receives an explicit unavailable/connection error (no fabricated results, no remote/background execution assumed). Mode A App-backed execution continues failing closed with `APP_OFFLINE` when the Desktop App Execution Gateway (`9`) is offline.
  - **Transport-Only Boundary:** The tunnel is transport/connectivity **only** — never the MCP Server, authorization engine, execution runtime, or cloud broker.
  - **Mandatory Application-Layer Auth & Compatibility Verification:** Application-layer MCP OAuth 2.1 + PKCE remains mandatory. Phase 1 must explicitly investigate and verify compatibility between ChatGPT Web remote MCP auth, the selected MCP SDK, and Cloudflare Tunnel / Cloudflare Access (Cloudflare Access alone does **not** substitute for MCP OAuth).
  - **Cost & Operations:** No mandatory paid cloud infrastructure; Cloudflare Tunnel availability, account requirements, auth compatibility, and free-plan limits must be verified rather than assumed.

### `ODD-07` — Direct MCP Predefined Validation Profile Policy
- **Status:** `RESOLVED (Architect Delegated: Policy-Auto-Approve Immutable, Owner-Configured Validation Profiles)`
- **Target Phase:** Phase 1
- **Decision Statement:**
  - Policy-auto-approve **only** immutable, explicitly Owner-configured validation profiles (`run_validation_profile` accepts `profileId` only — never arbitrary shell or raw command strings).
  - Each profile is predefined, versioned, and bound to an immutable, integrity-verified manifest hash (`manifestHash`) specifying fixed executable, arguments, working directory (`cwd`), environment policy, timeout, resource limits, and output handling.
  - Profile registration and modification require explicit Owner authorization; an AI caller cannot modify a profile and execute it in the same authorization context.
- **Consequences & Security Implications:**
  - Every validation run executes under Windows Job Object supervision (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) and records `profileId`, `profileVersion`, `manifestHash`, `commitSha`, `worktreePath`, execution result (`exitCode`), `durationMs`, timeout/cancel status, and `evidenceId`.
  - Unknown, modified, unverified, or unauthorized profiles are rejected fail-closed; zero unrestricted CMD/PowerShell/shell execution is permitted via Direct MCP.

### `ODD-08` — Direct MCP Documentation Mutation Approval Policy
- **Status:** `RESOLVED (Architect Delegated: Policy-Auto-Approve Bounded Documentation Mutations inside allowedDocRoots)`
- **Target Phase:** Phase 1
- **Decision Statement:**
  - Policy-auto-approve bounded documentation mutations (`create_doc_file`, `update_doc_file`, `patch_doc_file`) strictly inside explicitly Owner-configured `allowedDocRoots` and approved documentation file types; never expands into general source-code modification (`implementation/`, `src/`, build configs, secrets).
  - Dry-run preview (`dryRun: true`) remains available, but a separate per-write Owner prompt is not required for mutations covered by the approved policy.
  - Changes to policy rules, `allowedDocRoots`, or protected-file lists require explicit Owner authorization.
- **Consequences & Security Implications:**
  - Mandatory canonical path validation (`realpath`), rejecting traversal (`..`), symlinks, NTFS junctions, dangling links, protected files, secrets, `.git`, and outside-root paths.
  - Every mutation performs an atomic write, captures a pre-mutation backup/snapshot (`backupRef`), returns a diff (`diffSummary`), records pre-mutation and post-mutation SHA-256 hashes (`preMutationSha256`, `postMutationSha256`), and emits an append-only audit record + structured evidence entry preserving rollback/recovery.
