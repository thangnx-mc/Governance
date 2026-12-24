# Phase 1 Specification — MCP Server, Direct Runtime, Direct Validation & Broker Contract

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** None (`ODD-02`, `ODD-03`, `ODD-07`, `ODD-08` resolved)

## 1. Objective
Rebuild Governance MCP **first** as an independently testable, locally hosted **Node.js / TypeScript** subsystem (`11`, `12`, `13A`, `13B`) bound strictly to loopback (`127.0.0.1`) and reachable remotely on demand via an Owner-managed secure tunnel (Cloudflare Tunnel preferred, transport-only). Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state** (remote access depends on Internet connectivity and the selected tunnel provider's transport infrastructure; local-only operation requires no tunnel). Verify external AI connectivity (ChatGPT Web) with OAuth 2.1 + PKCE, bounded Direct documentation editing (`ODD-08`), immutable hash-verified validation profiles (`ODD-07`), and Mode A `APP_OFFLINE` fail-closed behavior before the Desktop App exists.

## 2. Scope
- **Local Loopback MCP + On-Demand Tunnel Transport (`ODD-03`):**
  - Bind MCP Gateway & Server (`11`) strictly to `127.0.0.1` (Streamable HTTP + OAuth 2.1 PKCE + Origin/Host/DNS-rebinding guard, plus local stdio mode).
  - Support on-demand Owner-managed secure tunnel (Cloudflare Tunnel preferred) as transport-only: safe startup, graceful shutdown, reconnection, and interrupted-request handling; explicit unavailable/connection error when PC, local MCP, or tunnel is offline (no fabricated results).
  - Explicitly investigate and verify compatibility between ChatGPT Web remote MCP OAuth 2.1 + PKCE, the selected MCP SDK, and Cloudflare Tunnel / Cloudflare Access (confirming Access never substitutes for MCP OAuth and does not break `/.well-known/*`, `/oauth/*`, or `/mcp` metadata/preflight).
- **`13A` Direct MCP Tools (`ODD-08` Resolved):**
  - Read/query tools: `list_workspaces`, `list_project_docs`, `read_project_file`, `search_project_docs`, `inspect_git_state`, `get_evidence`.
  - Policy-auto-approved bounded doc mutation tools: `create_doc_file`, `update_doc_file`, `patch_doc_file` strictly within Owner-configured `allowedDocRoots` and approved doc types; canonical path validation, symlink/junction/traversal/protected-file blocking, atomic writes, `dryRun` preview, `diffSummary`, pre-mutation `backupRef`, `preMutationSha256`/`postMutationSha256`, and append-only audit/evidence. Policy/root changes require Owner authorization.
- **`13B` Direct Validation Runtime (`ODD-07` Resolved):**
  - Policy-auto-approved `run_validation_profile` accepting `profileId` only (never arbitrary shell or caller-supplied `manifestHash`). The server resolves the Owner-approved, versioned manifest and verifies its `manifestHash` internally (fixing exe, args, cwd, env, timeout, resource limits, and output handling).
  - Prohibit modifying and executing a profile in the same authorization context; reject unknown/modified/unverified/unauthorized profiles fail-closed.
  - Execute under Windows Job Object (`KILL_ON_JOB_CLOSE`), returning `profileId`, `profileVersion`, `manifestHash`, `commitSha`, `worktreePath`, `exitCode`, `durationMs`, `timedOut`, `cancelled`, and `evidenceId`.
- **`12` Mode A Request Broker Contract:**
  - `submit_work_request`, `apply_app_code_change`, `get_execution_status`: queue, `correlationId`, `idempotencyKey`, stage timestamps, and fail-closed `APP_OFFLINE` when Desktop App Execution Gateway (`9`) is offline.
- **Explicit Boundary:** Do **not** claim live App-backed E2E completion in Phase 1 (deferred to Phase 4 when Desktop App Execution Gateway exists). Direct MCP has zero cloud-hosted compute, Gateway, database, queue, or persistent application state.

## 3. Dependencies
- Phase 0 (`2`, `3`, `15`, `16`, `17`, `18`, `19`) completion (`ODD-02` resolved: Node.js / TypeScript Core Runtime).

## 4. Deliverables
- Local Loopback MCP Gateway (`11`), Direct MCP Runtime (`13A`), Direct Validation Runtime (`13B`), Mode A Request Broker (`12`), and Owner-managed tunnel runbook/config validation.
- Official MCP SDK compatibility suite, ChatGPT Web + Cloudflare Tunnel/Access OAuth compatibility report, OAuth/origin/Host/replay/scope/path/profile negative matrix, and live external AI client Direct MCP verification report.

## 5. Acceptance Criteria
- External AI client connects via Owner-managed tunnel + OAuth 2.1 PKCE, reads/searches files, creates/updates/patches permitted docs with pre/post SHA-256 hashes, backup, and diff, inspects Git state, and runs immutable manifest-hash validation profiles returning commit-SHA-bound evidence.
- General source-code paths (`implementation/`, `src/`), arbitrary shell commands, and unverified/modified validation profiles are rejected fail-closed by Direct MCP.
- Mode A broker endpoints enqueue/correlate deterministically and fail closed (`APP_OFFLINE`) when no Desktop App is connected; interrupted requests during tunnel/server shutdown fail cleanly without partial corruption.

## 6. Security Gates
- Loopback-only bind; tunnel strictly transport-only; server-side OAuth audience/scope/expiry/replay enforcement; Origin/Host DNS-rebinding protection; zero secret/tunnel-credential leakage; zero arbitrary shell execution; zero general source-code mutation via Direct MCP.

## 7. Test Strategy
- Official MCP SDK client tests, OAuth/Origin/Host/replay/scope negative matrix, doc-mutation backup/pre-post-hash/rollback/confinement tests, validation profile manifest-hash/tamper/timeout/cancel tests, tunnel shutdown/reconnection/interrupted-request tests, simulated-App broker contract tests, and live ChatGPT Web Direct MCP E2E verification.

## 8. Exit Criteria
- 100% Phase 1 tests + ChatGPT Web OAuth/Tunnel compatibility verification + live external AI Direct MCP verification passing, Independent Architect Review `PASS`, and Owner Phase 1 acceptance.
