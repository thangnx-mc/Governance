# Governance — Product Roadmap

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## Strategic Milestones (`M0` – `M6`)

| Milestone | Phase | Target Outcome |
|---|---|---|
| **M0** | **Phase 0** | **Foundation, Core Runtime & Security Baseline:** SQLite WAL store, Workspace/Project manager, Permission Engine, DPAPI secrets, File/Worktree manager, and Audit/Evidence foundation. |
| **M1** | **Phase 1** | **Provider Integration Layer & Runtime Adapters:** `IProviderAdapter`, capability discovery, CLI/API/MCP/Custom adapters, untrusted-output isolation. |
| **M2** | **Phase 2** | **Desktop Application Shell, Workspace & Session Engine:** Clean chat-centric desktop UI, direct launch, Settings-only provider/role/policy config, session tree, nested & forked sessions, file/change inspector. |
| **M3** | **Phase 3** | **Orchestrator, Executor & Terminal Supervision:** Role-separated Orchestrator + multi-Executor engine, ConPTY + Windows Job Object terminal supervision, live stdout/stderr, cancellation/timeout, worktree isolation. |
| **M4** | **Phase 4** | **Split View & Real-Time Multi-Agent Communication:** Side-by-side Split View showing real persisted `Orchestrator <-> Executor` messages, live role status, nested/forked session inspection, and Event Bus streaming. |
| **M5** | **Phase 5** | **Hybrid MCP Integration (Mode B Direct + Mode A App-Backed):** Direct MCP read/query/git/evidence tools + App-backed Request Broker with OAuth 2.1 PKCE, correlation/idempotency, and ChatGPT Web compatibility. |
| **M6** | **Phase 6** | **Security Hardening, Integration Acceptance & Release Packaging:** Full security negative matrix, E2E acceptance (Desktop + Split View + Terminal + Hybrid MCP), Windows packaging/installer with rollback, and legacy retirement. |

**Deferred Beyond `M6`:** `DEF-01` Internal AI Assistant (explicitly excluded from `Phase 0`–`Phase 6`).
