# Decisions

*(Single canonical decision log. Open decisions remain `PENDING OWNER`; agent recommendations are advice only.)*

| ID / Topic | Decision / Question | Status | Rationale & Evidence |
| --- | --- | --- | --- |
| **Broker Centrality** | Governance Broker (`127.0.0.1:5761`) is the sole central local orchestration and persistence boundary; Extension and Owner Console must not bypass Broker to control agents directly. | **`[APPROVED]`** | Enforced in `implementation/broker/` (`e5a4a7d`) and `implementation/owner-console/` (`f17653b8`). |
| **Local-First / No Cloud Relay** | Reject cloud relays (including Google Remote Control) for core local orchestration. | **`[APPROVED]`** | `ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md` Sec. 6–8. |
| **Owner Console Read-Only BFF** | Owner Console serves a local-first UI on `127.0.0.1:5762` backed by a server-side BFF holding `BROKER_OWNER_TOKEN` and omitting `Origin` headers (since Broker rejects `Origin` with `403`). | **`[IMPLEMENTED]`** (Architect review `PASS`; Owner acceptance `PENDING OWNER`) | `implementation/owner-console/src/{server.js,broker-client.js}`, `TASK-OWNER-CONSOLE-1.0.md`. |
| **Direction B (Broker → Antigravity Desktop Push)** | Do not build a direct Broker-to-Antigravity Desktop push adapter; no official local Desktop push API exists (`UNSUPPORTED`). | **`[VERIFIED LIMITATION]`** | `ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md` (Desktop `2.38.0`). Execution surface choice (pull-only `broker-mcp.js` `[NOT VERIFIED]` vs. headless runner) is **`PENDING OWNER`**. |
| **Event Cursor Recovery (`OWNER-CONSOLE-1.1`)** | Owner Console recovers from Broker `CURSOR_EXPIRED` by retrying `Math.max(0, oldestAvailableSeq - 1)` and preserving cached events on failure. | **`[IMPLEMENTED]`** (Architect review `PASS`; Owner acceptance `PENDING OWNER`) | `TASK-OWNER-CONSOLE-1.1.md` (`f17653b8`). |
| **GitHub Sole Handoff Location** | GitHub (`thangnx-mc/Governance`, `main`) is the sole official handoff location; external ZIP bundles are prohibited. | **`[APPROVED]`** | `TASK-REPO-HANDOFF-1.0` (`47a31d6d`). |
| **`DEC-07`** | Expired replay cursor behavior for MCP Events `events/subscribe` (fail-closed resync error vs. truncated marker). | **`PENDING OWNER`** | Architect recommends fail-closed resync error (`TASK-EF-5.0.3.md` Sec. 3, 9). |
| **`DEC-08`** | Subscription `ttlMs` / `refreshBefore` bounds for MCP Events. | **`PENDING OWNER`** | Architect recommends bounded TTL (e.g., `60s` min, `72h` max) (`TASK-EF-5.0.3.md` Sec. 3, 9). |
| **`DEC-09`** | `MAX_ACTIVE_SUBSCRIPTIONS` hard cap (and tombstone/URL bounds). | **`PENDING OWNER`** | Architect recommends explicit cap; **worst-case capacity remains `NOT VERIFIED`** (`TASK-EF-5.0.3.md` Sec. 3, 5, 9). |
| **`Authorize EF-5.1`** | Authorize implementation of MCP Events (`events/subscribe`, `events/unsubscribe`, `.broker.lock`, `W1`–`W7`, defect fixes). | **`PENDING OWNER`** | Blocked on `DEC-07`–`DEC-09` and Owner authorization (`TASK-EF-5.0.3.md` Sec. 7, 9). |
