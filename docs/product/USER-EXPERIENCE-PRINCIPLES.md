# Governance — UX & UI Design Principles

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Source of Truth:** [Product Constitution](PRODUCT-CONSTITUTION.md)

---

## 1. Design Philosophy

Governance delivers a **clean, modern, minimal, chat-centric desktop workspace** built with **React + TypeScript** (`ODD-01`; Electron vs. Tauri host container open) inspired by contemporary AI coding applications and IDEs — focused on clarity, high signal-to-noise ratio, and real-time operational visibility.

## 2. Primary Workspace Layout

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

## 3. Non-Negotiable UX Rules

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
