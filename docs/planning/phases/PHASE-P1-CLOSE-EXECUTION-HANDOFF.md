# PHASE-P1-CLOSE — Autonomous Execution Handoff & Readiness Package

**Phase ID:** `PHASE-P1-CLOSE`  
**Status:** **`PREPARED — BLOCKED PENDING OWNER P1-0 CONFIRMATIONS & PHASE AUTHORIZATION`**  
**Authoritative Spec:** [PHASE-P1-CLOSE-SPEC.md](PHASE-P1-CLOSE-SPEC.md) (`PROPOSED — NOT AUTHORIZED`)  
**Governing Workflow:** [Development Workflow](../../operations/DEVELOPMENT-WORKFLOW.md) (`DEC-019`)  
**Date:** `2026-12-22`

> [!IMPORTANT]
> This handoff package prepares `PHASE-P1-CLOSE` for single-unit autonomous execution **only after** the Owner resolves the `GOV-P1-0` `UNKNOWN` gate and explicitly authorizes `PHASE-P1-CLOSE`. Nothing in this document authorizes `GOV-P1-4`, tunnel creation, or `P2`.

---

## 1. Phase Dependency Map

| Prerequisite / Gate | State | Evidence / Reference |
|---|---|---|
| `P0 / P0-C1` | `OWNER APPROVED & CLOSED` | `b111a67`..`dc78c64` |
| `GOV-P1-1` (Core Store, Registry, SID, Inbox) | `OWNER APPROVED` | `2959ada` |
| `GOV-P1-2` (5-State Local Evidence) | `OWNER APPROVED` | `36c5717` |
| `GOV-P1-3` (Minimal Stdio MCP Gateway) | `OWNER APPROVED` | `5b0e74c` |
| `GOV-CUA-INTEGRATION-01` (Background-Only CUA) | `OWNER APPROVED` | `04e0a5b`, `DEC-008` |
| `GOV-P1-5` (Native Desktop Workspace MVP) | `OWNER ACCEPTED & CLOSED` | `ac48638`, `DEC-016` |
| `GOV-P1-0` (`R3` Feasibility Execution) | **`EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`** | `4dd7796` ([Feasibility Report](../../../reports/p1/GOV-P1-0-FEASIBILITY-REPORT.md)) — **BLOCKS `GOV-P1-4`** |
| `DEC-015` Execution Order | `AUTHORITATIVE` | `P1` completes before `P1` Exit (`PHASE-P1B` execution before `P1` Exit is `PENDING EXPLICIT OWNER DECISION`) |

---

## 2. Requirement-to-Task Execution Map (`REQ-P1C-001`–`REQ-P1C-006`)

| REQ ID | Internal Task(s) | Verification Target |
|---|---|---|
| `REQ-P1C-001` | `T1`: Record Owner `P1-0-A..C` resolution & transport mode (`Tunnel` vs. `cloudflare`/`tailscale` fallback) in `DECISION-LOG.md` | Non-secret `DECISION-LOG.md` entry |
| `REQ-P1C-002` | `T2`: Implement DPAPI env-only secret loader + single-runtime `Recreate` supervisor (`tunnel-client-runtime.exe run --mcp.command ...` or conditional `/mcp` + OAuth 2.1/PKCE) | Automated unit/lifecycle tests in `implementation/v2/mcp/test/` |
| `REQ-P1C-003` | `T3` + `T5`: Wire Desktop MCP status if needed, execute `76/76`+ Node & `11/11` xUnit suites, and run live ChatGPT Web E2E (`list_projects`, `read_project_file`, `submit_task_inbox`) | Test logs + redacted E2E trace + `inbox.json` entry |
| `REQ-P1C-004` | `T4`: Run secret/env/log hygiene scan confirming `CONTROL_PLANE_API_KEY` scrubbed from MCP child env and `0` secrets in Git/CLI/URLs | Secret-scan log + `git diff` |
| `REQ-P1C-005` | `T4` + `T5`: Verify `GOV-P1-3` path jail, `25s`/`30s` timeouts, `ADR-011` server-owned fields, explicit Desktop `MessageBox` confirmation, and update `P1` Exit checklist | Security regression tests + `PHASE-PLAN.md` |
| `REQ-P1C-006` | `T6`: Verify frozen v1 `implementation/`, live Broker `33704`, `implementation/broker/state/`, and `C:\PROJECT\broker-test` remain untouched | `git diff --name-only` + read-only metadata check |

---

## 3. Exact Preconditions & Authorization Gates

`PHASE-P1-CLOSE` **cannot** legally or safely begin until:
1. Owner reviews/accepts `GOV-P1-0` (`4dd7796`) and supplies the non-secret `P1-0-A..C` confirmations (Section 8 below) or selects a documented fallback (`cloudflare` / `tailscale`).
2. Owner explicitly authorizes `PHASE-P1-CLOSE` execution in Git/`DECISION-LOG.md`.

---

## 4. Internal Autonomous Execution Breakdown (Post-Authorization)

Once authorized, Orchestrator + Executor execute autonomously without micro-task approvals:
- **`T1` (Gate & Config Lock):** Record resolved `P1-0` path (Primary OpenAI Tunnel vs. Fallback) and verify clean baseline.
- **`T2` (Connectivity Adapter & DPAPI Supervisor):** Implement `implementation/v2/mcp/` tunnel/fallback supervisor with DPAPI `CurrentUser` secret loading and `Recreate` lifecycle.
- **`T3` (Automated Unit, Security & Regression Suite):** Add `P1-4` tests and run sequential `76/76`+ Node and `11/11` xUnit suites inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
- **`T4` (Live E2E & GUI Acceptance):** Execute redacted ChatGPT Web E2E (`list_projects`, `read_project_file`, `submit_task_inbox`) and verify `INBOX_PENDING_OWNER_APPROVAL` visibility in Governance Desktop via background-only CUA UIA observation (without triggering protected Owner approval controls per `ADR-012`).
- **`T5` (Orchestrator Independent Verification & Remediation):** Independently verify all test outputs, secret scans, and acceptance criteria; remediate any failure locally before committing.
- **`T6` (Consolidation & Phase-End Push):** Update `PHASE-PLAN.md` (`P1` Exit checklist), write `reports/p1/PHASE-P1-CLOSE-COMPLETION-REPORT.md` (with 5-column matrix from `PHASE-P1-CLOSE-SPEC.md` §9), create one consolidated commit, and push to `origin/main`.

---

## 5. Verification, GUI Acceptance, Recovery & Security Boundaries

- **Test & Verification Strategy:** Controlled-workspace Node `--test`, `dotnet test` (`Release`), negative `ADR-011` / path-jail / secret-scrubbing tests, and redacted live E2E evidence.
- **GUI Acceptance Strategy:** Background-only CUA (`governance-cua-mcp-proxy.js --mode background-only`) confirms `GovernanceV2Desktop.exe` renders `INBOX_PENDING_OWNER_APPROVAL` item from `submit_task_inbox` without foreground activation or touching approval buttons (`ADR-012`).
- **Recovery & Rollback:** Local git checkpoints only (zero intermediate remote pushes); on tunnel/auth drop, fail closed (`TUNNEL_DISCONNECTED` / `UNKNOWN`) and terminate child runtime via handle/Job Object.
- **Protected Data & Security Boundaries:** Never touch `implementation/broker/state/`, `C:\PROJECT\broker-test`, or frozen v1 `implementation/`; never log/commit `CONTROL_PLANE_API_KEY`, `OPENAI_ADMIN_KEY`, or OAuth tokens.

---

## 6. Required Owner Decisions (Concise Request — Separated from Engineering)

To unblock `PHASE-P1-CLOSE`, **only** these two Owner inputs are needed (zero secrets or API keys):
1. **Non-secret `GOV-P1-0` confirmations (`P1-0-A..C`):**
   - `P1-0-A`: ChatGPT plan/workspace tier (`Business` / `Enterprise` / `Edu` vs. `Free` / `Plus` / `Pro`).
   - `P1-0-B`: Observed custom MCP UI (`Plugins → Add custom MCP server` or legacy Developer Mode) and available `Connection` modes (`Tunnel` and/or `HTTPS`).
   - `P1-0-C`: OpenAI Platform Org `Tunnels Read + Manage` / `Read + Use` availability (or, if unavailable, explicit selection of `cloudflare` vs. `tailscale` fallback).
2. **Explicit Phase Authorization:** Authorize `PHASE-P1-CLOSE` execution under [PHASE-P1-CLOSE-SPEC.md](PHASE-P1-CLOSE-SPEC.md).

---

## 7. Consolidated Phase Completion Report Structure

Upon completion, deliver `reports/p1/PHASE-P1-CLOSE-COMPLETION-REPORT.md` following [PHASE-P1-CLOSE-SPEC.md §9](PHASE-P1-CLOSE-SPEC.md#L105-L115), including baseline/final SHAs, parent SHA, `REQ-P1C-001`–`REQ-P1C-006` traceability matrix, redacted E2E evidence paths, and protected-state confirmation.
