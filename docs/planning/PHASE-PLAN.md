# Phase Plan

**Owner:** Project Owner  
**Purpose:** Current phase breakdown, ordered MVP implementation tasks, entry/exit criteria, and dependencies aligned with [Roadmap](ROADMAP.md).  
**Status:** `AUTHORITATIVE — P1-R6 ACTIVE`  
**Last Updated:** `2026-12-17`

---

## Closed Phase: `P0 / P0-C1 — Reset, Workspace Audit & Canonical Docs`
- **Status:** `APPROVED & CLOSED` by Owner (`GOV-RESET-P0` `b111a672bd1e768c731663a8165b08a500cca1e0`, `GOV-RESET-P0-C1/R1/R2` `0964420`..`dc78c64f67de9b2859b4b7886366cf62a5cf81fd`).

---

## Active Phase: `P1 — MVP Architecture & Vertical Slice`
- **Architecture Spec:** `GOV-P1` / `R1` / `R2` / `R3` / `R4` / `R5` / `R6` ([MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)).
- **Corrected Dependency Graph (Implementation Pending Review & Owner Approval of `GOV-P1-R6`):**
  - After `GOV-P1-R6` approval, **`GOV-P1-1`** may start immediately (NOT blocked by `GOV-P1-0`).
  - `GOV-P1-2` depends on `GOV-P1-1`; `GOV-P1-3` depends on `GOV-P1-1`, `GOV-P1-2`; `GOV-P1-5` depends on `GOV-P1-1`, `GOV-P1-2`, `GOV-P1-3`.
  - **`GOV-P1-0`** is a prerequisite **only for `GOV-P1-4`** (ChatGPT Web E2E). If `GOV-P1-0` fails, local Core/Gateway/Desktop work (`P1-1`–`P1-3`, `P1-5`) proceeds and only `GOV-P1-4` is marked `BLOCKED` with documented fallback.

| Task ID | Scope | Dependencies | Verification |
|---|---|---|---|
| **GOV-P1-0** | **ChatGPT Plan/Workspace & Secure MCP Tunnel Feasibility Gate:** Verify Owner's ChatGPT workspace (`Create plugins with MCPs` / Developer Mode) and OpenAI Platform Org (`Tunnels Read + Manage` / `Use`) without disclosing credentials. Gates `GOV-P1-4` only. | `GOV-P1-R6` approved | Recorded workspace/Platform capability check |
| **GOV-P1-1** | Core Local Store (`%LOCALAPPDATA%\Governance\v2\`), Project Registry, Owner SID Bootstrap (`owner-policy.json`), & Task Inbox strict schema validator (`submissionSource`/`approvalSource` vs `approvedPrincipal`) | `GOV-P1-R6` approved | Unit tests for path normalization, deny-list, **no silent auto-enrollment or silent SID replacement**, **fail-closed missing/corrupt/mismatched SID**, **identity/timestamp spoofing rejection** (`FORBIDDEN_SERVER_OWNED_FIELD`), payload/rate limits, idempotency |
| **GOV-P1-2** | Local Evidence Collector (`OBSERVED`, `NOT_OBSERVED`, `UNKNOWN`, `STALE`, `ERROR` + provenance) | `GOV-P1-1` | Unit/integration tests for allowlisted process/health/log scope, TTL staleness, fail-closed `UNKNOWN`/`ERROR` |
| **GOV-P1-3** | Minimal MCP Gateway (Primary: stdio `mcp-stdio-server` for `tunnel-client run --mcp.command` / `MCP_COMMAND`; Conditional Fallback: `/mcp` Streamable HTTP + OAuth 2.1; `25s`/`30s` tool timeout + Path Jail) | `GOV-P1-1`, `GOV-P1-2` | Integration tests for all 8 read-only tools, `submit_task_inbox` spoofing/rate/conflict checks, `TOOL_TIMEOUT`, traversal rejection |
| **GOV-P1-4** | Connectivity Adapter (**OpenAI Secure MCP Tunnel `openai/tunnel-client` runtime `run --mcp.command` preferred**; Cloudflare/Tailscale fallback) & ChatGPT Web E2E test | `GOV-P1-0`, `GOV-P1-3` | Live ChatGPT Web read + Task Inbox submission + single-instance/offline/reconnect/rotation verification |
| **GOV-P1-5** | Native Desktop Workspace MVP (direct launch without mandatory login, Projects/Docs/Kanban/Evidence/MCP Status/Activity) | `GOV-P1-1`, `GOV-P1-2`, `GOV-P1-3` | UI/ViewModel tests + real Windows launch smoke test |

- **Exit Criteria for `P1`:** End-to-end verified flow `ChatGPT Web → MCP Gateway → Project Docs/Evidence` and `ChatGPT Web → Task Inbox → Owner Approval → Antigravity Desktop Agent` (or documented fallback if `GOV-P1-0` blocks ChatGPT Web).
