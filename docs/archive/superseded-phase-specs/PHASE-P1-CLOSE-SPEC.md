# PHASE-P1-CLOSE — P1 External Connectivity & Exit Closure Specification

## 1. Identity and Authority
- **Phase ID & Title:** `PHASE-P1-CLOSE` — `P1` External Connectivity (`GOV-P1-0` Resolution, `GOV-P1-4` Adapter & Live ChatGPT Web E2E) & `P1` Exit Closure
- **Status:** **`PROPOSED — NOT AUTHORIZED FOR IMPLEMENTATION`**
- **Purpose:** Resolve the pending `GOV-P1-0` feasibility outcome (`UNKNOWN`), implement and verify `GOV-P1-4` (ChatGPT Web ↔ Governance MCP Gateway connectivity via `openai/tunnel-client` or conditional HTTPS/OAuth fallback), and formally close `P1` Exit Review.
- **Scope:**
  1. Owner/Architect review and resolution of `GOV-P1-0` (`4dd7796`, currently `EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`).
  2. `GOV-P1-4` connectivity adapter (`openai/tunnel-client` `run --mcp.command` preferred; Cloudflare/Tailscale + OAuth 2.1/PKCE fallback if `P1-0` blocks OpenAI Secure MCP Tunnel), DPAPI credential storage (`CONTROL_PLANE_API_KEY`, `CONTROL_PLANE_TUNNEL_ID`), and single-runtime-per-tunnel lifecycle supervision.
  3. Live ChatGPT Web end-to-end verification (read-only tools + write-only `submit_task_inbox` → Desktop approval/audit).
  4. `P1` Exit Review consolidation.
- **Explicit Authorization State:** **NOT AUTHORIZED.** Execution requires: (a) Owner acceptance/resolution of `GOV-P1-0` (`DEC-017` / non-secret `P1-0-A..C` confirmation or fallback selection), and (b) explicit Owner approval of `PHASE-P1-CLOSE`.
- **Relevant Approved Decisions:** `DEC-002`, `DEC-004`, `DEC-005`, `DEC-006`, `DEC-007`, `DEC-015`, `DEC-016`, `DEC-017`, `ADR-002`, `ADR-003`, `ADR-006`, `ADR-008`, `ADR-011`.
- **Related Canonical Documents:**
  - [Phase Plan](../PHASE-PLAN.md)
  - [MVP Contracts & Connectivity](../../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)
  - [Security and Permission Model](../../architecture/SECURITY-AND-PERMISSION-MODEL.md)
  - [MCP Access Policy](../../operations/MCP-ACCESS-POLICY.md)
  - [GOV-P1-0 Task Spec](../GOV-P1-0-TASK-SPEC.md)
  - [PHASE-P1-CLOSE Execution Handoff](PHASE-P1-CLOSE-EXECUTION-HANDOFF.md)
  - [Development Workflow](../../operations/DEVELOPMENT-WORKFLOW.md)

---

## 2. Expected Outcomes
1. Recorded Owner-accepted `GOV-P1-0` resolution (`PASS` for OpenAI Secure MCP Tunnel, or `HTTPS_FALLBACK_CANDIDATE` / `BLOCKED` fallback selection).
2. Supervised connectivity runtime in `implementation/v2/mcp/` launching `tunnel-client-runtime.exe run --mcp.command "node <canonical-path>\mcp-stdio-server.js" --mcp.stdio-failure-policy=exit` (or conditional `127.0.0.1:<port>/mcp` + OAuth 2.1/PKCE fallback) with DPAPI-encrypted `CurrentUser` secrets.
3. Observed, non-fabricated live ChatGPT Web E2E evidence showing read-only tool invocation and `submit_task_inbox` creating an `INBOX_PENDING_OWNER_APPROVAL` item visible in Governance Desktop.
4. Consolidated `PHASE-P1-CLOSE` completion report enabling formal `P1` Exit Review.

---

## 3. Requirements
- **Functional:**
  - `REQ-P1C-001`: Resolve `GOV-P1-0` (`P1-0-A..C`) without storing or printing credentials in Git or logs.
  - `REQ-P1C-002`: Supervise one active `tunnel-client-runtime.exe` per `tunnel_id` with stop-before-start `Recreate` semantics and stdio child pipe isolation (or conditional `/mcp` + OAuth 2.1/PKCE fallback).
  - `REQ-P1C-003`: Verify live ChatGPT Web connector calls `list_projects`, `read_project_file`, and `submit_task_inbox` end-to-end.
- **Non-Functional:**
  - `REQ-P1C-004`: Zero plaintext secrets, DPAPI blobs, or tokens in Git, CLI arguments, URLs, or logs (`NFR-02`).
- **Architectural & Security:**
  - `REQ-P1C-005`: Preserve `GOV-P1-3` path jail, `25s`/`30s` timeouts, server-owned `submissionSource`/`submittedBy`/`submittedAtUtc`/`status` (`ADR-011`), and explicit Owner Desktop `MessageBox` confirmation for Inbox approvals.
- **Compatibility:**
  - `REQ-P1C-006`: Keep frozen v1 (`implementation/`), live Broker `33704`, and `C:\PROJECT\broker-test` untouched.

---

## 4. Dependencies and Prerequisites
- **Completed Prerequisites:** `GOV-P1-1` (`2959ada`), `GOV-P1-2` (`36c5717`), `GOV-P1-3` (`5b0e74c`), `GOV-CUA-INTEGRATION-01` (`04e0a5b`), `GOV-P1-5` (`ac48638`, `DEC-016`), `GOV-P1-0` execution (`4dd7796`).
- **Independence vs. `DEC-015` Governance Ordering:** `PHASE-P1-CLOSE` and `PHASE-P1B` have no technical implementation dependency on each other; however, under `DEC-015` (`P1` completion in Phase Plan order before `P1` Exit), executing `PHASE-P1B` before `P1` Exit is **`PENDING EXPLICIT OWNER DECISION`**. Both Phases remain `PROPOSED — NOT AUTHORIZED`.
- **Blocking Decisions Required Before Start:**
  1. Owner acceptance of `GOV-P1-0` report (`4dd7796`) and non-secret `P1-0-A..C` confirmations (or fallback path approval).
  2. Explicit Owner authorization of `PHASE-P1-CLOSE`.

---

## 5. Implementation Boundaries
- **Agent May Change:** `implementation/v2/mcp/` adapter/supervisor code & tests, Desktop MCP status integration if required by contract, and `reports/p1/` completion evidence.
- **Must Remain Unchanged:** `implementation/v2/core/` authorization/validator rules, frozen v1 `implementation/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, live `%LOCALAPPDATA%\Governance\v2\inbox.json` (except authorized E2E test verification or isolated `--data-dir`).
- **Prohibited Operations:** Printing/logging secrets, bypassing `P1-0` gate, weakening path jail, modifying OpenAI account settings without Owner action, or intermediate remote Git pushes.
- **Allowed Internal Refactoring:** Internal helper extraction inside `implementation/v2/mcp/` preserving public contracts.
- **Escalation Conditions:** `P1-0` denies both OpenAI Tunnel and HTTPS fallback; OAuth/tunnel protocol mismatch with upstream OpenAI docs; any security boundary change.

---

## 6. Acceptance Criteria
- `REQ-P1C-001`: `GOV-P1-0` outcome is accepted/resolved in `DECISION-LOG.md` (`PASS` or documented fallback) with zero leaked credentials.
- `REQ-P1C-002`: Automated tests verify DPAPI env-only secret loading (never CLI args), single-active-runtime `Recreate` lifecycle, and `CONTROL_PLANE_API_KEY` scrubbing from MCP child env.
- `REQ-P1C-003`: Live ChatGPT Web E2E test (or explicitly Owner-confirmed interactive ChatGPT Web step) demonstrates `list_projects`, `read_project_file`, and `submit_task_inbox` → `INBOX_PENDING_OWNER_APPROVAL` in Governance Desktop, with all `76/76`+ Node and `11/11` xUnit tests passing.
- `REQ-P1C-004`: Secret scan and `git diff` confirm zero plaintext secrets, DPAPI blobs, or tokens in Git, CLI args, URLs, or logs (`NFR-02`).
- `REQ-P1C-005`: Automated and integration tests confirm `GOV-P1-3` path jail, `25s`/`30s` timeouts, server-owned `submissionSource`/`submittedBy`/`submittedAtUtc`/`status` (`ADR-011`), and explicit Desktop `MessageBox` Owner confirmation; `P1` Exit checklist in `PHASE-PLAN.md` is updated accurately.
- `REQ-P1C-006`: Frozen v1 (`implementation/`), live Broker `33704`, `implementation/broker/state/`, and `C:\PROJECT\broker-test` remain untouched.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P1C-001` | Inspect Owner decision record | Signed-off `P1-0` resolution (`0` secrets) | `docs/decisions/DECISION-LOG.md` |
| `REQ-P1C-002` | Node unit/integration tests (`--test`) | DPAPI env-only & `Recreate` lifecycle pass | `implementation/v2/mcp/test/` + completion report |
| `REQ-P1C-003` | Live E2E trace (redacted) + full `P1` Node/xUnit suite | Redacted E2E `inbox.json` entry; `76/76`+ Node & `11/11` xUnit pass | `reports/p1/evidence/p1-close/` + completion report |
| `REQ-P1C-004` | Secret scan + `git diff` | `0` leaked secrets in Git/logs/CLI | Completion report |
| `REQ-P1C-005` | Path-jail, timeout, `ADR-011` & `PHASE-PLAN.md` checks | Server-owned fields & `P1` Exit checklist verified | Completion report |
| `REQ-P1C-006` | `git diff` + `Test-Path` on protected state | Frozen v1, Broker `33704`, & `broker-test` untouched | Completion report |

- **Independent Verification:** Orchestrator verifies all test outputs and secret scans before Phase push; independent Architect reviews final commit on `origin/main`.

---

## 8. Failure Handling and Recovery
- **Tunnel Auth / Network Drop:** Fail closed (`TUNNEL_DISCONNECTED` / `UNKNOWN`), terminate orphaned child via process handle/Job Object, never fall back silently to unauthenticated HTTP.
- **Checkpoints & Rollback:** Maintain local commits/stashable checkpoints; revert failing adapter edits cleanly without touching `implementation/broker/state/`.
- **Stop / Escalate:** Stop immediately if `P1-0` fails or if ChatGPT Web requires paid tier upgrade or external DNS/OAuth infrastructure not approved by Owner.

---

## 9. Completion Report
Final Phase completion report (`reports/p1/PHASE-P1-CLOSE-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, parent SHA, verified test results, redacted E2E evidence paths, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P1C-001` | `GOV-P1-0` resolution recorded & accepted (`0` secrets) | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1C-002` | DPAPI env-only secret handling & single-runtime supervision | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1C-003` | Live ChatGPT Web E2E + full `P1`/`P1-4` suites pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1C-004` | Zero plaintext secrets/tokens in Git, CLI, URLs, or logs | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1C-005` | Path jail, `ADR-011` server fields, Desktop confirmation & `P1` Exit checklist | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1C-006` | Frozen v1, Broker `33704`, & `C:\PROJECT\broker-test` untouched | `PASS/FAIL/BLOCKED` | Evidence path | Method |
