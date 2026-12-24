# Governance — Hybrid MCP Architecture & Tool Contract

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `11. MCP Gateway & Server`, `12. App-Backed MCP Request Broker`, `13. Direct MCP Tool Runtime`

---

## 1. Hybrid Operating Model

Governance MCP exposes a unified, authenticated MCP server (Streamable HTTP + OAuth 2.1/PKCE for remote clients such as ChatGPT Web; stdio/loopback for local MCP clients) divided strictly into **Mode A** and **Mode B**:

| Dimension | Mode A — App-Backed Execution (`12`) | Mode B — Direct MCP Execution (`13`) |
|---|---|---|
| **Purpose** | Initiate & inspect real workspace/runtime work (build/test, doc/code edits via policy, Executor delegation, live runtime evidence) without manual CMD copy-paste | Independent, narrowly scoped read, search, metadata, Git status, and stored evidence retrieval |
| **Execution Path** | `MCP -> Request Broker (12) -> Authenticated App Channel -> Desktop App Execution Gateway (9) -> Runtime/Executor (6/8/10)` | `MCP -> Direct Tool Runtime (13) -> Permission Engine (16) -> Local/Cached Read Store` |
| **When Desktop App Is Offline** | **Fails closed** (`APP_OFFLINE`) | Continues operating for permitted read/cached metadata |
| **Authority Boundary** | Subject to Desktop App policy, allowlists, and Owner approval gates | Strictly read-only or narrowly scoped non-destructive operations; **cannot** bypass Execution Gateway |

---

## 2. Mode B Direct Tools (Independent Read/Query Scope)

- `list_workspaces` / `get_workspace_summary`: Registered workspace/project metadata (no local secret paths leaked to remote clients).
- `list_project_docs` / `read_project_file`: Bounded UTF-8 reads (`<= 128 KB`) strictly inside allowed project roots with symlink/traversal blocking and secret redaction.
- `search_project_docs`: Bounded text/pattern search over permitted documentation roots.
- `inspect_git_state`: Read-only Git branch, HEAD SHA, status, and recent commit summary.
- `list_sessions` / `get_session_summary`: Read-only session/worktree status.
- `get_evidence`: Retrieve persisted build/test/audit evidence records.

---

## 3. Mode A App-Backed Tools (Brokered Through Desktop App)

- `run_build_test_profile`: Execute a named, pre-approved build/test profile in a target project/worktree via Execution Gateway (`9`) + Terminal Supervisor (`10`), returning exit code, duration, and structured output.
- `submit_work_request`: Submit a structured `TaskAssignment` / work request to the Desktop App Orchestrator (policy-gated: queued for Owner approval or auto-executed only if explicitly permitted by Owner policy).
- `apply_doc_or_code_change`: Propose or apply a scoped file/doc change through Execution Gateway (`9`) (subject to path policy and Owner approval rules).
- `get_execution_status`: Poll or await a correlated Mode A request (`correlationId`, `requestId`, stage timestamps `enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`).

---

## 4. Reliability, Timing & Connectivity Invariants

- **Positive Timing Margin:** Every Mode A brokered wait enforces `maxAppPollDelay + boundedExecutionTimeout < brokerWaitTimeout < requestTtl` so valid operations never spuriously time out.
- **Correlation & Idempotency:** Every Mode A call requires a `correlationId` and supports `idempotencyKey` to prevent duplicate builds or edits on network retry.
- **Deployment Options (Zero Hidden Billing):**
  1. **Local-Only Mode:** Loopback stdio/HTTP MCP (`$0`, zero cloud dependency).
  2. **Remote Free-Tier Mode:** Edge MCP Gateway + Outbound-only authenticated App channel (`$0/month` free-tier target) or Owner-selected tunnel/self-hosted endpoint (see `ODD-03` in [Unresolved Design Decisions](../planning/UNRESOLVED-DESIGN-DECISIONS.md)).
