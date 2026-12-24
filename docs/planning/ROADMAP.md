# Governance — Product Roadmap (MCP-First Greenfield Sequence)

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## Strategic Milestones (`M0` – `M6`)

| Milestone | Phase | Target Outcome |
|---|---|---|
| **M0** | **Phase 0** | **Foundation, Source Replacement & Shared Contracts:** Remove obsolete source/tests/packaging; establish single Node.js/TypeScript Core Runtime (`ODD-02`) with scoped Windows native helpers, SQLite WAL store, canonical path confinement, atomic file/backup/diff, DPAPI secrets, bounded Job Object profile runner, Policy Engine, and shared Audit/Evidence contracts. |
| **M1** | **Phase 1** | **MCP Server, Direct Runtime, Direct Validation & Broker Contract (MCP First):** Independently testable loopback-bound Local MCP server + on-demand Owner-managed secure tunnel (Cloudflare Tunnel preferred) with OAuth 2.1 PKCE, policy-auto-approved Direct read/search/doc-edit/patch (`allowedDocRoots` + pre/post hashes + backups), immutable hash-verified validation profiles, Mode A Request Broker contract (`APP_OFFLINE` fail-closed), and live external AI client Direct MCP verification. |
| **M2** | **Phase 2** | **Provider Integration Layer & Runtime Adapters:** `IProviderAdapter`, capability discovery, CLI/API/MCP/Custom adapters, untrusted-output isolation. |
| **M3** | **Phase 3** | **Desktop Application Shell, Workspace & Session Engine:** Clean chat-centric **React + TypeScript** desktop UI (`ODD-01`; Electron vs. Tauri host container open), direct launch, Settings-only provider/role/Global Default permission config, per-chat permission override selector, session tree, nested & forked sessions, file/diff inspector. |
| **M4** | **Phase 4** | **Execution Gateway, Orchestrator/Executor, Terminal Supervision & Live App-Backed MCP:** Role-separated Orchestrator + multi-Executor engine, unified `Review`/`Auto`/`Turbo` permission engine (`ODD-04`), Adaptive Workspace Isolation (B+) with File Ownership Lock and Stage 1–2 progressive foundations (`ODD-05`; no full Swarm in V1), ConPTY + Job Object terminal supervision, and live Mode A App-backed MCP integration. |
| **M5** | **Phase 5** | **Split View & Real-Time Multi-Agent Communication:** Side-by-side Split View showing real persisted `Orchestrator <-> Executor` messages, live role status, nested/forked session inspection, and Event Bus streaming. |
| **M6** | **Phase 6** | **Security Hardening, Integration Acceptance & Release Packaging:** Full security negative matrix, full-platform E2E acceptance, and `Governance-Setup.exe` Windows installer + user-controlled in-app auto-update with staging, verification, `Restart to Update`, and rollback (`ODD-06`; concrete tech pending `Electron vs. Tauri`). |

**Future Roadmap Capabilities (Post-V1 / Beyond `M6`):**
- `DEF-01` Internal AI Assistant (explicitly excluded from `Phase 0`–`Phase 6`).
- Progressive Multi-Agent Stages 3–4: Swarm / Agent Teams and Advanced Orchestration (`ODD-05` foundations in V1 only).
- Future **Agent Resource Manager** (concurrency, per-Agent/session, token, monetary, and context budgets, delegation depth, rate-limit-aware model routing).
- Optional future **WinGet** distribution channel (`ODD-06` V1 uses `Governance-Setup.exe`) and future V2 hybrid runtime (`ODD-02` V1 uses single Node.js/TS Core).
