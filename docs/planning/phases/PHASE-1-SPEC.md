# Phase 1 Specification — MCP Server, Direct Runtime, Direct Validation & Broker Contract

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-03`, `ODD-07`, `ODD-08`

## 1. Objective
Rebuild Governance MCP **first** as an independently testable subsystem: MCP Gateway & Server (`11`), Direct MCP Runtime (`13A`: read, search, git state, evidence, and bounded documentation create/update/patch), Direct MCP Validation Runtime (`13B`: predefined validation profiles), and Mode A Request Broker (`12` contract + `APP_OFFLINE` fail-closed handling), verified with external AI connectivity (ChatGPT Web) before the Desktop App exists.

## 2. Scope
- Streamable HTTP + OAuth 2.1 PKCE + Origin/Host guard (plus local stdio/loopback mode).
- `13A` Direct MCP tools: `list_workspaces`, `list_project_docs`, `read_project_file`, `search_project_docs`, `inspect_git_state`, `get_evidence`, `create_doc_file`, `update_doc_file`, `patch_doc_file` (with `allowedDocRoots` confinement, atomic writes, diff/preview, pre-mutation backups, and audit/evidence).
- `13B` Direct Validation Runtime: `run_validation_profile` (predefined `profileId` only, no arbitrary shell, Job Object execution, exit code/stdout/stderr/duration/timeout/cancel, commit SHA + worktree evidence).
- `12` Mode A Request Broker contract (`submit_work_request`, `apply_app_code_change`, `get_execution_status`): queue, `correlationId`, `idempotencyKey`, stage timestamps, and fail-closed `APP_OFFLINE` behavior.
- **Explicit Boundary:** Do **not** claim live App-backed E2E completion in Phase 1 (deferred to Phase 4 when Desktop App Execution Gateway exists).

## 3. Dependencies
- Phase 0 (`2`, `3`, `15`, `16`, `17`, `18`, `19`) and Owner resolution of `ODD-03`, `ODD-07`, `ODD-08`.

## 4. Deliverables
- MCP Gateway (`11`), Direct MCP Runtime (`13A`), Direct Validation Runtime (`13B`), Request Broker (`12`).
- Official MCP SDK compatibility suite, OAuth/scope/path/validation negative matrix, and live external AI client Direct MCP verification report.

## 5. Acceptance Criteria
- External AI client connects via OAuth 2.1 PKCE, reads/searches files, creates/updates/patches permitted docs cleanly with backup/diff, inspects Git state, and runs predefined validation profiles returning commit-SHA-bound evidence.
- General source-code paths (`implementation/`, `src/`) and arbitrary shell commands are rejected by Direct MCP.
- Mode A broker endpoints enqueue/correlate deterministically and fail closed (`APP_OFFLINE`) when no Desktop App is connected.

## 6. Security Gates
- Server-side OAuth audience/scope enforcement; zero secret leakage; zero arbitrary shell execution; zero general source-code mutation via Direct MCP.

## 7. Test Strategy
- Official MCP SDK client tests, OAuth/origin/scope negative matrix, doc-mutation backup/rollback/confinement tests, validation profile timeout/cancel tests, simulated-App broker contract tests, and live external AI Direct MCP test.

## 8. Exit Criteria
- 100% Phase 1 tests + live external AI Direct MCP verification passing, Independent Architect Review `PASS`, and Owner Phase 1 acceptance.
