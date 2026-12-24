# Governance — Unresolved Design Decisions (`ODD-01` – `ODD-08`)

**Status:** `PROPOSED / PENDING OWNER DECISION`  
These consequential architectural choices are explicitly surfaced with trade-offs for Owner input before the corresponding implementation Phases are authorized.

---

| ID | Decision Topic | Blocking Phase | Options & Trade-Offs |
|---|---|---|---|
| `ODD-01` | **Desktop UI Stack** | Phase 3 | **A) WPF / .NET 10:** Low RAM, native Win32/Job Object/UIA integration, less rich web-style markdown/diff ecosystem.<br>**B) Electron or Tauri + React/TS:** Rich modern chat/diff/terminal UI ecosystem, higher bundle/WebView complexity.<br>**C) WinUI 3:** Modern Fluent look, heavier Windows App SDK packaging. |
| `ODD-02` | **Core Runtime Language** | Phase 0 & 2 | **A) Node.js / TypeScript:** Direct reuse of TypeScript MCP SDK & AI provider SDKs; requires IPC bridge if UI is .NET.<br>**B) .NET 10 (C#):** Single-process with WPF/WinUI and native Win32; fewer off-the-shelf JS/TS provider SDKs.<br>**C) Hybrid (.NET UI + Node/TS Core):** Best of both ecosystems at the cost of a typed local IPC boundary. |
| `ODD-03` | **Remote MCP Connectivity Topology** | Phase 1 | **A) Free-Tier Edge Worker + D1 + Outbound Local Host/App Channel:** `$0/month`, remote read/metadata available anytime; Direct doc/validation runs on local host when online.<br>**B) Localhost + Owner-Managed Tunnel:** Direct to local machine, zero cloud DB; offline when local host is stopped.<br>**C) Local-Only stdio/Loopback MCP:** Zero Internet exposure; no ChatGPT Web remote connectivity. |
| `ODD-04` | **Default Executor Policy for General Source Edits & Build/Test Commands** | Phase 4 | **A) Workspace-Scoped Auto-Approve** for edits inside assigned worktree & allowlisted build/test profiles (prompt only for destructive/external ops).<br>**B) Plan-Level Approval** (approve Orchestrator plan once, Executor runs within plan).<br>**C) Prompt-Every-Mutation** (strictest, highest friction). |
| `ODD-05` | **Git Worktree Isolation Default** | Phase 4 | **A) Auto-create isolated worktree** per Executor task (zero parallel file collisions, higher disk/branch cleanup overhead).<br>**B) Shared workspace by default**, opt-in worktree for parallel Executors. |
| `ODD-06` | **Desktop Packaging & Update Mechanism** | Phase 6 | **A) Portable Zip + Two-Phase PowerShell Installer** (zero code-signing cert required, atomic swap + rollback).<br>**B) MSIX / WinGet Package** (native Windows install/update UX, requires signing cert). |
| `ODD-07` | **Direct MCP Predefined Validation Profile Policy** | Phase 1 | **A) Policy-Auto-Approved (`run_validation_profile`):** Any predefined, Owner-configured profile (`node-tests`, `dotnet-tests`, `doc-link-check`) runs automatically via bounded Job Object (`13B`) without per-call prompt.<br>**B) Owner-Approved Per Run:** Require explicit approval even for predefined profiles (higher friction for external AI verification). |
| `ODD-08` | **Direct MCP Documentation Mutation Approval Policy** | Phase 1 | **A) Auto-Approve Inside `allowedDocRoots`:** Allow `create_doc_file`, `update_doc_file`, `patch_doc_file` inside `allowedDocRoots` with mandatory pre-mutation backup + diff + audit log.<br>**B) Preview + Approval Required:** `dryRun` diff returned first; Owner confirms before write commits. |
