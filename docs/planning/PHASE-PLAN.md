# Phase Plan

**Owner:** Project Owner  
**Purpose:** Current phase breakdown, ordered MVP implementation tasks, entry/exit criteria, and dependencies aligned with [Roadmap](ROADMAP.md).  
**Status:** `AUTHORITATIVE — P1 ACTIVE`  
**Last Updated:** `2026-12-17`

---

## Closed Phase: `P0 / P0-C1 — Reset, Workspace Audit & Canonical Docs`
- **Status:** `APPROVED & CLOSED` by Owner (`GOV-RESET-P0` `b111a672bd1e768c731663a8165b08a500cca1e0`, `GOV-RESET-P0-C1/R1/R2` `0964420`..`dc78c64f67de9b2859b4b7886366cf62a5cf81fd`).

---

## Active Phase: `P1 — MVP Architecture & Vertical Slice`
- **Architecture Spec:** `GOV-P1` ([MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md)).
- **Ordered MVP Implementation Breakdown (Not Started — Pending Owner Approval of `GOV-P1`):**

| Task ID | Scope | Dependencies | Verification |
|---|---|---|---|
| **GOV-P1-1** | Core Local Store (`%LOCALAPPDATA%\Governance\v2\`), Project Registry, & Task Inbox strict schema validator | `GOV-P1` approved | Unit tests for path normalization, deny-list, schema validation errors |
| **GOV-P1-2** | Local Evidence Collector (`OBSERVED`, `NOT_OBSERVED`, `UNKNOWN`, `STALE`, `ERROR` + provenance) | `GOV-P1-1` | Unit/integration tests for process, health, log tail, TTL staleness, fail-closed `UNKNOWN`/`ERROR` |
| **GOV-P1-3** | Minimal MCP Gateway (`/mcp` Streamable HTTP + Local OAuth 2.1/PKCE + Path Jail) | `GOV-P1-1`, `GOV-P1-2` | Integration tests for all 8 read-only tools, `submit_task_inbox`, OAuth 401/200, traversal rejection |
| **GOV-P1-4** | Outbound HTTPS Tunnel Adapter (`cloudflared` / Tailscale Funnel) & ChatGPT Web E2E test | `GOV-P1-3` | Live ChatGPT Web read + Task Inbox submission + offline/reconnect verification |
| **GOV-P1-5** | Native Desktop Workspace MVP (direct launch without mandatory login, Projects/Docs/Kanban/Evidence/MCP Status/Activity) | `GOV-P1-1`, `GOV-P1-2`, `GOV-P1-3` | UI/ViewModel tests + real Windows launch smoke test |

- **Exit Criteria for `P1`:** End-to-end verified flow `ChatGPT Web → MCP Gateway → Project Docs/Evidence` and `ChatGPT Web → Task Inbox → Owner Approval → Antigravity Desktop Agent`.
