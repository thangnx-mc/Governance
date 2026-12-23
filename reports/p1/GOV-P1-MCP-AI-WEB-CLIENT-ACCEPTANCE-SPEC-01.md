# GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01 — AI Web MCP Client Acceptance Specification Report

**Task ID:** `GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01`  
**Repository:** `thangnx-mc/Governance` (`main`)  
**Baseline SHA:** `475c109fc735ffe56f25b1d68df326bf9a1bca7e`  
**Date:** `2026-12-23`  
**Status:** **`DOCUMENTATION UPDATE COMPLETE — PENDING INDEPENDENT REVIEW AND OWNER ACCEPTANCE`**

---

## 1. Changed-File Inventory & Diff Summary (Documentation-Only)

| File | Change Summary |
|---|---|
| [`docs/planning/phases/PHASE-1-SPEC.md`](../../docs/planning/phases/PHASE-1-SPEC.md) | Added §6.2.1 (6 distinct acceptance layers); strengthened `GATE-P1-B` and `GATE-P1-C` in §6.3; added §6.3.1 (7-step official AI Web MCP client installation/execution procedure, explicit non-equivalent evidence list, isolated `submit_task_inbox` E2E rules, negative security cases, and sanitized evidence requirements); expanded §6.4 (`FINDING-P1-RETRY-AFTER-01` 5-point code+test closure criteria, kept `OPEN`). |
| [`docs/README.md`](../../docs/README.md) | Linked `GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01.md`. |
| [`reports/p1/GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01.md`](GOV-P1-MCP-AI-WEB-CLIENT-ACCEPTANCE-SPEC-01.md) | This specification update report. |

**Code / Runtime / Deployment / Protected State Changes:** `0` (`NON_MD_CHANGES=0`).

---

## 2. New Acceptance Criteria & Gate Mapping

- **Six Distinct Acceptance Layers (`PHASE-1-SPEC.md` §6.2.1):** Separates (1) Automated unit/integration, (2) MCP SDK protocol verification, (3) Agent self-test through a real MCP client, (4) AI Web client installation/auth/discovery/execution, (5) Actual ChatGPT Web connector acceptance, and (6) 24–72h production operational soak.
- **Official AI Web Client Integration Gate (`GATE-P1-B` & §6.3.1, mapped to `REQ-P1-001`–`003`, `REQ-P1-007`):** Requires installing and configuring the deployed `*.workers.dev` MCP server through the target AI Web client's officially supported UI/workflow (primary target: ChatGPT Web), completing OAuth 2.1 + PKCE consent, verifying `initialize` and `tools/list`, and recording individual `tools/call` results for all 9 tools (including isolated unique `submit_task_inbox` landing in `INBOX_PENDING_OWNER_APPROVAL` with zero auto-approval/dispatch). Explicitly prohibits substituting unit tests, SDK harness, direct Worker HTTP, internal service tokens, mocks, or materially different clients.
- **Local Agent & Security Isolation (`GATE-P1-C`, `GATE-P1-D`, `GATE-P1-E`, mapped to `REQ-P1-001`–`005`):** Preserves isolated test data, zero inbound network listeners, zero private machine exposure, negative security cases (401/403/CSRF/Origin/Host/expired/quota), and sanitized evidence (zero tokens, secrets, passcodes, or private file contents).
- **`FINDING-P1-RETRY-AFTER-01` (§6.4, `OPEN`):** Remains `OPEN` until code + automated tests verify `3600s` `Retry-After` handling, missing/malformed/zero fallbacks, safe ceiling, zero repeated requests while exhausted, and post-window recovery.

---

## 3. Consistency Checks, Review & Remaining Blockers

- **Consistency & Governance:** Aligned with `DEC-013` (`Phase 2` `ON HOLD`), `DEC-015` (Phase 1 order), `DEC-022` (`Phase 1` `OPEN / NOT COMPLETE`), `PHASE-PLAN.md`, and `PHASE-1-SPEC.md` 9-tool inventory.
- **Automated Checks:** `NON_MD_CHANGES=0`, `BROKEN_LINKS=0`, protected V1 state and live Owner inbox untouched.
- **Independent Reviewer Verdict:** `PASS` (verified prior to commit).
- **Remaining Blockers:**
  1. `FINDING-P1-RETRY-AFTER-01` code remediation & automated tests (`OPEN`).
  2. `GATE-P1-A` Owner Cloudflare Free login, D1 creation/migration, `wrangler secret put`, and `wrangler deploy` (`BLOCKED`).
  3. `GATE-P1-B`–`GATE-P1-F` live AI Web / ChatGPT Web 9-tool execution, Local Agent offline/recovery, and 24–72h Free-tier soak (`BLOCKED`).
  4. `GATE-P1-G` Independent Architect Review & explicit Owner acceptance (`PENDING`).
