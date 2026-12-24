# Phase 5 Specification — Hybrid MCP Integration (Mode B Direct + Mode A App-Backed)

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-03` (Remote MCP connectivity topology)

## 1. Objective
Implement the Hybrid MCP Gateway & Server (`11`), Mode B Direct MCP Tool Runtime (`13`), and Mode A App-Backed MCP Request Broker (`12`) connected to the Desktop App Execution Gateway (`9`), enabling external AI clients (including ChatGPT Web) to query projects and trigger/inspect real local work safely.

## 2. Scope
- Streamable HTTP + OAuth 2.1 PKCE + Origin/Host guard (plus local stdio/loopback mode).
- Mode B Direct tools (`list_workspaces`, `list_project_docs`, `read_project_file`, `search_project_docs`, `inspect_git_state`, `list_sessions`, `get_evidence`).
- Mode A App-Backed tools (`run_build_test_profile`, `submit_work_request`, `apply_doc_or_code_change`, `get_execution_status`) with positive timing margin, `correlationId`, `idempotencyKey`, and fail-closed `APP_OFFLINE`.

## 3. Dependencies
- Phase 0, Phase 3 (`9`, `10`), and Owner resolution of `ODD-03`.

## 4. Deliverables
- MCP Gateway (`11`), Mode A Broker (`12`), Mode B Direct Runtime (`13`).
- Official MCP SDK compatibility suite, Mode A/B E2E tests, offline fail-closed tests, and live AI Web client verification.

## 5. Acceptance Criteria
- External AI client connects via OAuth 2.1 PKCE, invokes Mode B read/git/evidence tools directly, and invokes Mode A `run_build_test_profile` / `submit_work_request` through the Desktop App without manual CMD copy-paste.
- When Desktop App is closed, Mode A returns `APP_OFFLINE` fail-closed while Mode B continues operating within policy.

## 6. Security Gates
- Server-side scope/audience enforcement; Mode B cannot mutate or run shell commands; Mode A cannot bypass Execution Gateway (`9`) or Owner approval policies.

## 7. Test Strategy
- OAuth/scope/origin negative matrix, atomic metadata sync tests, Mode A positive-margin timing tests, and live ChatGPT Web E2E verification.

## 8. Exit Criteria
- 100% Phase 5 tests passing + live AI Web client verification, Independent Architect Review `PASS`, and Owner Phase 5 acceptance.
