# Architecture

## 1. Component Topology

```text
ChatGPT Web
   │
   ▼
Browser Extension (browser-side bridge only; NOT a direct Antigravity controller)
   │  (HTTP loopback / authorized channel)
   ▼
Governance Broker (127.0.0.1:5761)  ◄── Local Central Orchestration Boundary
   ├──► Owner Console BFF & UI (127.0.0.1:5762) [IMPLEMENTED, Read-Only]
   │       (server-side GET without Origin header; holds BROKER_OWNER_TOKEN)
   ├──► Webhook Dispatcher (outbound HTTPS + HMAC-SHA256 + SSRF pinning) [IMPLEMENTED]
   ├──► Broker MCP Server (broker-mcp.js, stdio JSON-RPC 2.0) [IMPLEMENTED]
   │       ▲
   │       │ Antigravity + broker-mcp.js integration: [NOT VERIFIED]
   │       │ (Generic stdio MCP client VERIFIED via agentloop-readonly; mcp_config.json unmodified)
   └──X── Antigravity Desktop App (Direction B push = UNSUPPORTED)
```

## 2. Component Responsibilities
- **ChatGPT Web `[EXTERNAL]`:** User-facing conversational surface.
- **Browser Extension `[APPROVED BOUNDARY]`:** Bridges ChatGPT Web and Governance Broker; **must not** directly control Antigravity Desktop or bypass Broker.
- **Governance Broker (`implementation/broker/src/`) `[IMPLEMENTED]`:** Central local orchestration, task/event/attention persistence (`store.js`), `.broker.lock` state-directory exclusivity (`broker.js`), RBAC HTTP API (`broker.js`), webhook delivery (`webhook.js`, `W1`–`W7`, DNS linearization, bounded `stop()`), and `stdio` MCP adapter (`broker-mcp.js`, including `events/subscribe` & `events/unsubscribe`). (`EF-5.1` / `EF-5.1.1` Architect review **`PASS`**; Owner acceptance **`PENDING OWNER`**; `EXT-01`–`EXT-04` **`NOT VERIFIED`**.)
- **Owner Console (`implementation/owner-console/src/`) `[IMPLEMENTED]`:** Local-first read-only observability UI + BFF (`127.0.0.1:5762`) querying Broker via `broker-client.js` (no `Origin` header, because Broker rejects any request carrying an `Origin` header with `403`).
- **Antigravity Desktop (`Antigravity.exe` `2.38.0`) `[VERIFIED SURFACE]`:** Coding-agent execution environment. Generic `stdio` MCP client support is `SUPPORTED / VERIFIED` (`agentloop-readonly`: `TESTED / PASS`), whereas `broker-mcp.js` integration is `NOT VERIFIED` (`~/.gemini/config/mcp_config.json` unmodified) and Direction B push is `UNSUPPORTED`.
- **AgentLoop Daemon `[EXTERNAL / NOT INTEGRATED WITH BROKER]`:** Local daemon observed via `agentloop-readonly` MCP, but Broker has no `GET /agentloop/health` endpoint (`UNKNOWN` in Owner Console).

## 3. Data Flows & Trust Boundaries
1. **Console ↔ Broker:** Read-only `GET` over `127.0.0.1` (`Host: 127.0.0.1:5761`, `Authorization: Bearer <ownerToken>`, **no `Origin` header**). Browser JS never sees `BROKER_OWNER_TOKEN`.
2. **Antigravity Desktop ↔ Broker (`Direction A` via `broker-mcp.js`) `[PROPOSED / NOT VERIFIED]`:** Local `stdio` child process (`broker-mcp.js`) polling `broker_next_task` / calling `broker_task_state`; not yet configured in `~/.gemini/config/mcp_config.json` or tested (requires explicit Owner authorization before modifying config).
3. **Broker → External Callbacks:** Outbound HTTPS with DNS-pinned socket validation and HMAC-SHA256 (`whsec_*`).

## 4. Supported vs. Unsupported Integration Directions

| Direction | Classification | Evidence |
| --- | --- | --- |
| Owner Console BFF → Broker REST (`GET`) | **Supported & Implemented** | `owner-console.test.js` (`3/3 PASS`) |
| Antigravity Desktop → Local `stdio` MCP (generic / `agentloop-readonly`) | **Supported / Verified (`agentloop-readonly`: `TESTED / PASS`)** | `ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md` (`agentloop_status` PASS) |
| Antigravity Desktop → Governance `broker-mcp.js` (`Direction A`) | **`NOT VERIFIED`** (`broker-mcp.js` `[IMPLEMENTED]`, not configured/tested) | `mcp_config.json` intentionally unmodified; `broker_task_state` / `broker_next_task` not run from Antigravity |
| Governance Broker → Antigravity Desktop Push (`Direction B`) | **Unsupported** | No public local Desktop API; internal `50829`–`51010` ports & `ConversationService` are not external APIs |
| Google Remote Control (`agy remote-control`) | **Cloud-Mediated (Rejected for Local-First)** | Relies on Google cloud relay infrastructure |
| Console → AgentLoop / Antigravity Direct | **Prohibited** | Violates Broker-central architecture |
