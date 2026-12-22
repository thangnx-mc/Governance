# Phase 1 — Core & Desktop MVP Completion Specification

## 1. Identity and Authority
- **Phase ID & Title:** `Phase 1` — Core & Desktop MVP Completion (including `GOV-P1-4` External HTTPS Custom MCP Connectivity & `P1` Exit Closure)
- **Status:** **`PROPOSED — NOT AUTHORIZED FOR IMPLEMENTATION`** *(Foundation `GOV-P1-1..3`, `GOV-CUA-INTEGRATION-01`, `GOV-P1-5` accepted; `GOV-P1-0` `FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`; remaining `Phase 1` execution awaits explicit Owner authorization)*
- **Purpose:** Complete `Phase 1` (`P1`) by implementing `GOV-P1-4` (standard-compatible HTTPS custom MCP connectivity for ChatGPT Web), verifying MCP security, permissions, and live end-to-end execution, and closing `P1` Exit Review as one autonomous Major Phase.
- **Scope (Internal Work Packages):**
  - **`WP-1.1` (`GOV-P1-4` HTTPS Custom MCP Connectivity Adapter):** Standard-compatible custom MCP endpoint (`127.0.0.1:<port>/mcp` Streamable HTTP) + HTTPS exposure via Cloudflare, Tailscale, or equivalent HTTPS infrastructure (no ChatGPT subscription-tier constraint; OpenAI Secure MCP Tunnel optional).
  - **`WP-1.2` (Core-Centric Security, Permissions & Auth):** Governance Core as sole authority for authorization, permissions, approvals, task lifecycle, execution, and audit; separated read-only tools (`8`) vs. constrained `submit_task_inbox` write tool; path jail; `ADR-011` server-owned fields; zero unrestricted filesystem, terminal, process, or arbitrary execution access.
  - **`WP-1.3` (Automated, Security & Live ChatGPT Web E2E Verification):** `76/76`+ Node, `11/11` xUnit, new `P1-4` unit/security tests, redacted live ChatGPT Web E2E (`list_projects`, `read_project_file`, `submit_task_inbox` → `INBOX_PENDING_OWNER_APPROVAL`), and background-only CUA UIA visibility verification (`ADR-012`).
  - **`WP-1.4` (`P1` Exit Closure):** Reconcile `PHASE-PLAN.md` `P1` Exit checklist and deliver `reports/p1/PHASE-1-COMPLETION-REPORT.md`.
- **Explicit Authorization State:** **NOT AUTHORIZED FOR IMPLEMENTATION.** Requires explicit Owner authorization of `Phase 1` completion (`PHASE-1-SPEC.md`).
- **Relevant Approved Decisions:** `DEC-002`, `DEC-004`–`DEC-008`, `DEC-015`, `DEC-016`, `DEC-017`, `DEC-019`, `DEC-020`, `ADR-002`, `ADR-003`, `ADR-006`, `ADR-009`, `ADR-011`, `ADR-012`, `ADR-016`, `ADR-018`, `ADR-019`.
- **Related Canonical Documents:**
  - [Phase Plan](../PHASE-PLAN.md) | [Roadmap](../ROADMAP.md)
  - [MVP Contracts & Connectivity](../../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)
  - [Security and Permission Model](../../architecture/SECURITY-AND-PERMISSION-MODEL.md)
  - [MCP Access Policy](../../operations/MCP-ACCESS-POLICY.md)
  - [GOV-P1-0 Feasibility Report](../../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md)
  - [Development Workflow](../../operations/DEVELOPMENT-WORKFLOW.md)

---

## 2. Expected Outcomes
1. Standard-compatible custom MCP HTTPS integration (`GOV-P1-4`) operating over `127.0.0.1:<port>/mcp` with evaluated HTTPS exposure (Cloudflare, Tailscale, or equivalent HTTPS infrastructure) and DPAPI-protected credentials.
2. Governance Core enforces separated read-only (`8` tools) vs. write-only `submit_task_inbox` permissions, path jail, `25s`/`30s` timeouts, `ADR-011` server-owned metadata, and explicit Desktop Owner confirmation.
3. Redacted live ChatGPT Web E2E evidence demonstrates read-only tool invocation and `submit_task_inbox` creating an `INBOX_PENDING_OWNER_APPROVAL` item visible in Governance Desktop.
4. Consolidated `Phase 1` completion report closes `P1` Exit Review.

---

## 3. Requirements
- **Functional:**
  - `REQ-P1-001`: Implement `GOV-P1-4` standard-compatible custom MCP connectivity with HTTPS as the preferred ChatGPT Web integration path (evaluating Cloudflare, Tailscale, or equivalent HTTPS infrastructure; OpenAI Secure MCP Tunnel optional; independent of ChatGPT subscription tier).
  - `REQ-P1-002`: Enforce Governance Core as sole authority over authorization, permissions, approvals, task lifecycle, execution, and audit; separate read-only access (`8` tools) from constrained write-only `submit_task_inbox`; deny unrestricted filesystem, terminal, process, or arbitrary execution access.
  - `REQ-P1-003`: Verify live ChatGPT Web E2E execution (read-only tool calls + `submit_task_inbox` → `INBOX_PENDING_OWNER_APPROVAL` visible in Governance Desktop) alongside `76/76`+ Node and `11/11` xUnit suites.
- **Non-Functional:**
  - `REQ-P1-004`: Zero plaintext secrets, DPAPI blobs, OAuth tokens, or session cookies in Git, CLI arguments, URLs, or logs (`NFR-02`).
- **Architectural & Security:**
  - `REQ-P1-005`: Preserve `GOV-P1-3` path jail, `25s`/`30s` timeouts, `ADR-011` server-owned fields (`FORBIDDEN_SERVER_OWNED_FIELD`), explicit Desktop `MessageBox` Owner confirmation, and `P1` Exit checklist accuracy (`DEC-015`).
- **Compatibility:**
  - `REQ-P1-006`: Keep frozen v1 (`implementation/`), live Broker `33704`, `implementation/broker/state/`, and `C:\PROJECT\broker-test` untouched.

---

## 4. Dependencies and Prerequisites
- **Completed & Owner-Accepted Prerequisites:**
  - `GOV-P1-1` (`2959ada`), `GOV-P1-2` (`36c5717`), `GOV-P1-3` (`5b0e74c`), `GOV-CUA-INTEGRATION-01` (`04e0a5b`), `GOV-P1-5` (`ac48638`, `DEC-016`), and `GOV-P1-0` (`FEASIBILITY APPROVED — OWNER ACCEPTED` via `DEC-020`).
- **Governance Execution Order (`DEC-015` + `DEC-020`):** `Phase 1` completes `GOV-P1-4` and `P1` Exit Review before `Phase 2` begins (unless Owner explicitly overrides `DEC-015`).
- **Blocking Gate:** Explicit Owner authorization of `Phase 1` completion (`PHASE-1-SPEC.md`).

---

## 5. Implementation Boundaries
- **Agent May Change:** `implementation/v2/mcp/` adapter/HTTP/auth/supervisor code & tests, Desktop MCP status integration if required by contract, and `reports/p1/` completion evidence.
- **Must Remain Unchanged:** `implementation/v2/core/` authorization/validator invariants, frozen v1 `implementation/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, live `%LOCALAPPDATA%\Governance\v2\inbox.json` (except authorized E2E verification or isolated `--data-dir`).
- **Prohibited Operations:** Printing/logging secrets, copying unverified security assumptions from public MCP demos, enabling unrestricted fs/terminal/process access, starting `Phase 2`, or intermediate remote Git pushes.
- **Allowed Internal Refactoring:** Helper extraction inside `implementation/v2/mcp/` preserving public contracts.
- **Escalation Conditions:** HTTPS/OAuth infrastructure requires paid service or DNS not approved by Owner; any security boundary change; blocked ChatGPT Web E2E criterion.

---

## 6. Acceptance Criteria
- `REQ-P1-001`: `GOV-P1-4` standard-compatible HTTPS custom MCP adapter is implemented, tests verify loopback `127.0.0.1` binding + HTTPS transport/auth lifecycle, and no ChatGPT subscription-tier constraint is imposed (`DEC-020`, `ADR-018`).
- `REQ-P1-002`: Automated security tests prove Core remains sole authority, read-only tools vs. `submit_task_inbox` permissions are separated, and unrestricted fs/terminal/process access is denied.
- `REQ-P1-003`: All `76/76`+ Node tests, `11/11` xUnit tests, new `P1-4` tests, redacted live ChatGPT Web E2E, and background-only CUA UIA `INBOX_PENDING_OWNER_APPROVAL` visibility check pass.
- `REQ-P1-004`: Secret scan and `git diff` confirm zero plaintext secrets, DPAPI blobs, or tokens in Git, CLI args, URLs, or logs (`NFR-02`).
- `REQ-P1-005`: Automated tests confirm `GOV-P1-3` path jail, `25s`/`30s` timeouts, `ADR-011` server-owned fields, and explicit Desktop `MessageBox` Owner confirmation; `PHASE-PLAN.md` `P1` Exit checklist is updated accurately (`DEC-015`).
- `REQ-P1-006`: Frozen v1 (`implementation/`), live Broker `33704`, `implementation/broker/state/`, and `C:\PROJECT\broker-test` remain untouched.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P1-001` | Node unit/integration tests + HTTPS config inspection | Loopback `/mcp` + HTTPS adapter tests pass | `implementation/v2/mcp/test/` + completion report |
| `REQ-P1-002` | Negative security & permission-separation tests | Unrestricted fs/exec denied; read vs. write separated | `implementation/v2/mcp/test/` + completion report |
| `REQ-P1-003` | `76/76`+ Node, `11/11` xUnit, redacted E2E + CUA UIA | Test logs, redacted E2E trace, CUA audit/screenshot | `reports/p1/evidence/phase-1/` |
| `REQ-P1-004` | Secret scan + `git diff` | `0` leaked secrets in Git/logs/CLI/URLs | Completion report |
| `REQ-P1-005` | Path-jail, timeout, `ADR-011` & `PHASE-PLAN.md` checks | Server-owned fields & `P1` Exit checklist verified | Completion report |
| `REQ-P1-006` | `git diff` + read-only protected-state check | Frozen v1, Broker `33704`, & `broker-test` untouched | Completion report |

---

## 8. Failure Handling and Recovery
- **Tunnel / HTTPS Drop or Auth Failure:** Fail closed (`TUNNEL_DISCONNECTED` / `UNKNOWN`), terminate child runtime via handle/Job Object, never fall back to unauthenticated HTTP.
- **Checkpoints & Rollback:** Local git checkpoints only (zero intermediate remote pushes); revert failing edits cleanly without touching `implementation/broker/state/`.
- **Stop / Escalate:** Stop immediately if external HTTPS infrastructure requires unapproved paid services or if ChatGPT Web blocks all documented HTTPS/tunnel modes.

---

## 9. Completion Report
Final Phase completion report (`reports/p1/PHASE-1-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, parent SHA, verified test results, redacted E2E evidence paths, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P1-001` | Standard-compatible HTTPS custom MCP adapter (`GOV-P1-4`, tier-independent) | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1-002` | Core sole authority, separated read/write, no unrestricted fs/exec | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1-003` | `76/76`+ Node, `11/11` xUnit, live ChatGPT Web E2E & CUA UIA pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1-004` | Zero plaintext secrets/tokens in Git, CLI, URLs, or logs | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1-005` | Path jail, `ADR-011` server fields, Desktop confirmation & `P1` Exit checklist | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1-006` | Frozen v1, Broker `33704`, `broker/state/`, & `broker-test` untouched | `PASS/FAIL/BLOCKED` | Evidence path | Method |
