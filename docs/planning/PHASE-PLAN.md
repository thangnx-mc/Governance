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
- **Corrected Dependency Graph (`GOV-P1-R6` Approved by Owner):**
  - After `GOV-P1-R6` approval, **`GOV-P1-1`** may start immediately (NOT blocked by `GOV-P1-0`).
  - `GOV-P1-2` depends on `GOV-P1-1`; `GOV-P1-3` depends on `GOV-P1-1`, `GOV-P1-2`; `GOV-P1-5` depends on `GOV-P1-1`, `GOV-P1-2`, `GOV-P1-3`.
  - **`GOV-P1-0`** is a prerequisite **only for `GOV-P1-4`** (ChatGPT Web E2E). If `GOV-P1-0` fails, local Core/Gateway/Desktop work (`P1-1`–`P1-3`, `P1-5`) proceeds and only `GOV-P1-4` is marked `BLOCKED` with documented fallback.

| Task ID | Scope | Dependencies | Verification |
|---|---|---|---|
| **GOV-P1-0** | **ChatGPT Plan/Workspace & Secure MCP Tunnel Feasibility Gate:** Verify Owner's ChatGPT workspace (`Create plugins with MCPs` / Developer Mode) and OpenAI Platform Org (`Tunnels Read + Manage` / `Use`) without disclosing credentials. Gates `GOV-P1-4` only. | `GOV-P1-R6` approved | Recorded workspace/Platform capability check |
| **GOV-P1-1** | Core Local Store (`%LOCALAPPDATA%\Governance\v2\`), Project Registry, Owner SID Bootstrap (`owner-policy.json`), & Task Inbox strict schema validator (`implementation/v2/core/`) | `GOV-P1-R6` approved | `APPROVED` (`GOV-P1-1-R3`: `core-foundation.test.js` 17/17 passed, `extension.test.js` 13/13 passed) |
| **GOV-P1-2** | Local Evidence Collector (`PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, `STALE` + SHA-256 provenance) | `GOV-P1-1` | `APPROVED` (`GOV-P1-2-R4`: `evidence-collector.test.js` 13/13 passed; total 43/43 with `core-foundation.test.js` & `extension.test.js`) |
| **GOV-P1-3** | Minimal MCP Gateway (Primary: stdio `mcp-stdio-server` for `tunnel-client run --mcp.command` / `MCP_COMMAND`; `25s`/`30s` tool timeout + Path Jail + bounded traversal + 8 read-only tools + `submit_task_inbox`) | `GOV-P1-1`, `GOV-P1-2` | `APPROVED` (`GOV-P1-3-R3`: `mcp-gateway.test.js` 11/11 passed; total 54/54 with `core-foundation.test.js`, `evidence-collector.test.js` & `extension.test.js`) |
| **GOV-P1-4** | Connectivity Adapter (**OpenAI Secure MCP Tunnel `openai/tunnel-client` runtime `run --mcp.command` preferred**; Cloudflare/Tailscale fallback) & ChatGPT Web E2E test | `GOV-P1-0`, `GOV-P1-3` | Live ChatGPT Web read + Task Inbox submission + single-instance/offline/reconnect/rotation verification |
| **GOV-P1-5** | Native Desktop Workspace MVP (.NET 10 WPF direct launch without mandatory login, 7 modules: Dashboard/Projects/Documents/Tasks/Evidence/MCP Status/Activity + stdio Core Bridge) | `GOV-P1-1`, `GOV-P1-2`, `GOV-P1-3` | `COMPLETE — PENDING REVIEW` (`Governance.V2.Desktop.Tests` 5/5 passed; Node suite 56/56 passed; real Windows WPF smoke launch `EXIT_CODE=0`) |
| **GOV-CUA-INTEGRATION-01** | Independent Background-only CUA Adapter (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver 0.76.7` + Antigravity `governance-cua-background` MCP entry; `R1`–`R5` nested `run_steps`, `AUDIT_DEGRADED_*`, 64 KiB base64 raw evidence + `fsyncSync` crash-safe recovery, late/unknown response isolation) | `GOV-P1-5`, `GOV-CUA-RESEARCH-01/02` | `COMPLETE — PENDING REVIEW` (`cua-proxy.test.js` 16/16 passed; 14/14 Phase E acceptance tests passed; live Antigravity MCP verified) |

- **Exit Criteria for `P1`:** End-to-end verified flow `ChatGPT Web → MCP Gateway → Project Docs/Evidence` and `ChatGPT Web → Task Inbox → Owner Approval → Antigravity Desktop Agent` (or documented fallback if `GOV-P1-0` blocks ChatGPT Web).
