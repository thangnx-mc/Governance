# Governance — Decision Log & Unresolved Design Decisions

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Note:** Historical pre-greenfield decisions (`DEC-001`–`DEC-022`) remain in Git history (`647a966`) for traceability and do not constrain the greenfield architecture.

---

## 1. Binding Greenfield Owner Decisions

| ID | Date | Decision | Scope | Status |
|---|---|---|---|---|
| `DEC-G01` | `2026-12-25` | **Full Greenfield Product & Architecture Rebaseline:** Redefine Governance as a provider-agnostic Multi-Provider AI Agent Workspace (chat-centric UI, Settings-only provider/model config, Orchestrator+Executor, Split View, supervised terminals, Hybrid MCP Mode A/B, Internal AI Assistant DEFERRED). Archive obsolete Phase 1/2 baseline specs. Documentation-only authorization; no implementation yet. | Repository-wide | `OWNER AUTHORIZED (DOC REBASELINE ONLY)` |

---

## 2. Unresolved Design Decisions Requiring Owner Input (`ODD-01` – `ODD-06`)

Rather than silently making consequential architectural choices, the following decisions are surfaced for Owner resolution prior to Phase 0 / Phase 2 / Phase 5 implementation:

| ID | Decision Topic | Option A | Option B | Option C | Key Trade-Offs |
|---|---|---|---|---|---|
| `ODD-01` | **Desktop UI Stack (Phase 2)** | **WPF / .NET 10** (native Windows, low RAM, proven ConPTY/UIA) | **Electron / Tauri + React/TypeScript** (rich web-style markdown/diff/split-view ecosystem) | **WinUI 3** (modern Fluent UI, Windows App SDK) | Rich markdown/diff/terminal UI velocity (WebView/Tauri) vs. native Windows footprint & Job Object/DPAPI simplicity (.NET 10). |
| `ODD-02` | **Core Runtime Language (Phase 0)** | **Node.js / TypeScript** (shares MCP/Cloud SDKs, fast adapter ecosystem) | **.NET 10 (C#)** (single-process with WPF/WinUI, strong typing, native Win32/DPAPI) | **Hybrid (.NET UI + Node/TS Core)** | Single-runtime simplicity vs. reusing TypeScript MCP SDK & provider SDKs directly. |
| `ODD-03` | **Remote MCP Connectivity Topology (Phase 5)** | **Cloudflare Workers Free + D1 Free + Outbound App Channel** (`$0/month`, always-on) | **Localhost + Owner-managed Cloudflare Named Tunnel** (direct to app, requires app online) | **Local-only stdio/loopback MCP** (no ChatGPT Web remote access) | Always-on Mode B availability + `$0` serverless vs. direct-to-app simplicity vs. zero cloud footprint. |
| `ODD-04` | **Default Executor Policy for File Edits & Build/Test Commands (Phase 3)** | **Workspace-Scoped Auto-Approve** for edits inside worktree & allowlisted build/test profiles; prompt only for destructive/external ops | **Prompt-Per-Batch / Plan Approval** (Orchestrator plan approved once, then Executor runs autonomously within plan) | **Prompt-Every-Mutation** (strictest, highest friction) | Developer velocity in Split View vs. friction of repeated approval prompts. |
| `ODD-05` | **Git Worktree Isolation Default (Phase 3/4)** | **Auto-create isolated worktree** per Executor task | **Shared workspace by default**, opt-in worktree for parallel Executors | — | Zero merge conflicts on parallel tasks vs. disk space & branch cleanup overhead. |
| `ODD-06` | **Desktop Packaging & Update Mechanism (Phase 6)** | **Portable Zip + Two-Phase PowerShell Installer** | **MSIX / WinGet package** | — | Zero-signing-cert simplicity vs. Windows Store/MSIX trust & auto-update UX. |
