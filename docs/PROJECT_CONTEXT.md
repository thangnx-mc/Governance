# Project Context

**Status Legend:** `[IMPLEMENTED]` = verified in repository code; `[APPROVED]` = Owner-approved architecture/direction; `[PROPOSED]` = designed/pending authorization; `[UNKNOWN]` / `[NOT VERIFIED]` = unverified.

## 1. Purpose and Objectives
Governance is a local-first personal orchestration and observability platform connecting AI interfaces (ChatGPT Web + Browser Extension), a local central **Governance Broker**, local coding-agent execution environments (**Antigravity Desktop** / **AgentLoop**), and an independent **Owner Console** under strict human-in-the-loop governance.

## 2. Current Project Status (Baseline `f17653b8`)
- **Governance Broker (`implementation/broker/`, baseline `e5a4a7d`) `[IMPLEMENTED]`:** Local-only Node.js (`127.0.0.1:5761`) task state machine, Event Foundation (`v2` envelope, `512 KB` / `1 MB` quotas), Pull Consumer cursors, Webhook delivery with SSRF/HMAC protections, and 11-case unpin crash recovery (`28/28` `phase1.test.js` pass).
- **Broker MCP Server (`implementation/broker/src/broker-mcp.js`) `[IMPLEMENTED]`:** Zero-dependency `stdio` JSON-RPC 2.0 MCP server exposing `broker_task_state`, `broker_next_task`, `broker_heartbeat`, `broker_report_result`, `broker_cancel_ack`, `broker_cancel_confirm`, `events/subscribe`, and `events/unsubscribe`.
- **EF-5.1 MCP Events Implementation (`TASK-EF-5.1.md`, `TASK-EF-5.1.1.md`) `[IMPLEMENTED]`:** Local `EF-5.1` implemented (`events/subscribe`, `events/unsubscribe`, `PENDING_VERIFICATION` / `VERIFICATION_FAILED`, `INV-U1`–`INV-U4`, pre-send DNS linearization, `W1`–`W7` + bounded `dispatcher.stop()` including pending DNS, `.broker.lock`, and `DEC-07`–`DEC-09` bounds); Independent Architect review **`PASS`** for `TASK-EF-5.1` and `TASK-EF-5.1.1` (`ARCHITECT-REVIEW-TASK-EF-5.1.md`); Owner acceptance remains **`PENDING OWNER`**. `EXT-01`–`EXT-04` remain **`[NOT VERIFIED]`**.
- **Antigravity Desktop Local Integration Audit (`reports/agentloop/ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md`) `[VERIFIED]`:** Generic Antigravity Desktop `2.38.0` `stdio` MCP client support is `SUPPORTED / VERIFIED` and `Antigravity + agentloop-readonly` (`agentloop_status`) is `TESTED / PASS`, whereas `Antigravity + broker-mcp.js` integration is **`NOT VERIFIED`** (`~/.gemini/config/mcp_config.json` intentionally unmodified) and Direction B (external Broker-to-Desktop push task submission) is **`UNSUPPORTED`**.
- **Owner Console (`implementation/owner-console/`, `f17653b8`) `[IMPLEMENTED]`:** Functional read-only local observability MVP (`127.0.0.1:5762`) with Dashboard, Connections, Task Monitor, Event Timeline (including `CURSOR_EXPIRED` recovery in `TASK-OWNER-CONSOLE-1.1`), and safe read-only Diagnostics (`3/3` `owner-console.test.js` pass; Architect review **`PASS`** for `OWNER-CONSOLE-1.0` and `OWNER-CONSOLE-1.1`; final Owner acceptance remains separate / `PENDING OWNER`).

## 3. Scope and Non-Goals
- **In Scope:** Local-first orchestration via Broker, auditable task/event/attention persistence, read-only Owner observability, and explicit Owner approval gates before state-mutating or external integrations.
- **Explicit Non-Goals:** Cloud-hosted relays (e.g., Google Remote Control), direct Extension-to-Antigravity control, direct Owner Console-to-AgentLoop/Antigravity control bypassing Broker, and unverified external platform assumptions (`EXT-01`–`EXT-04`).

## 4. Major Workstreams
1. **Broker Core & Event Foundation (`EF-1`–`EF-4` `[IMPLEMENTED]`, `EF-5.1` / `EF-5.1.1` `[IMPLEMENTED]`):** Task lifecycle, quotas, unpin recovery, and local MCP Events (`events/subscribe`, `events/unsubscribe`, `.broker.lock`, `W1`–`W7`, bounded `dispatcher.stop()`, `DEC-07`–`DEC-09`); Architect review **`PASS`**, Owner acceptance **`PENDING OWNER`** (`EXT-01`–`EXT-04` remain **`[NOT VERIFIED]`**).
2. **Owner Console (`OWNER-CONSOLE-1.0` / `1.1` `[IMPLEMENTED]`):** Local-first read-only observability UI/BFF; future mutating Owner actions `[PROPOSED]`.
3. **Agent Execution Integration (`[PROPOSED]` / `[UNKNOWN]`):** Evaluating Antigravity Desktop pull-only (`broker-mcp.js`) vs. an Owner-approved headless runner, given Test B = `UNSUPPORTED`.
