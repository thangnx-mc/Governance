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
| **M4** | **Phase 4** | **Execution Gateway, Orchestrator/Executor, Terminal Supervision & Live App-Backed MCP:** Role-separated Orchestrator + multi-Executor engine, unified `Review`/`Auto`/`Turbo` permission engine with two-level persistence (`ODD-04`), ConPTY + Job Object terminal supervision, and live end-to-end Mode A App-backed MCP integration wired to the Desktop App Execution Gateway. |
| **M5** | **Phase 5** | **Split View & Real-Time Multi-Agent Communication:** Side-by-side Split View showing real persisted `Orchestrator <-> Executor` messages, live role status, nested/forked session inspection, and Event Bus streaming. |
| **M6** | **Phase 6** | **Security Hardening, Integration Acceptance & Release Packaging:** Full security negative matrix, full-platform E2E acceptance, and Windows packaging/installer with rollback. |

**Deferred Beyond `M6`:** `DEF-01` Internal AI Assistant (explicitly excluded from `Phase 0`–`Phase 6`).
