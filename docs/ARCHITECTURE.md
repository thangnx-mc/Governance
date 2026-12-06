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
   ├──► Local Agent Runner (agy CLI supervisor) [PROPOSED / NOT IMPLEMENTED]
   │       └──► Antigravity CLI (agy -p) [VERIFIED 1.5.25; Runner integration NOT IMPLEMENTED]
   └──X── Antigravity Desktop App (Direction B push = UNSUPPORTED; interactive surface preserved)
```

## 2. Component Responsibilities
*(See [ROADMAP.md](ROADMAP.md) for phased delivery `P0`–`P5`.)*
- **Owner `[AUTHORITY]`:** Defines strategic objectives, architecture direction, and execution scopes/policies; retains authority over strategic changes, permission expansion, and final product acceptance without needing to approve every ordinary task.
- **ChatGPT — Architect / Independent Reviewer `[ROLE]`:** Defines architecture and Execution Contracts, sets acceptance criteria before execution, independently reviews code/diffs/tests/evidence (`PASS` / `FAIL` / `INSUFFICIENT EVIDENCE`), and progresses to the next task within an already authorized scope after a successful review.
- **ChatGPT Web `[EXTERNAL]`:** User-facing conversational surface.
- **Browser Extension `[APPROVED BOUNDARY]`:** Bridges ChatGPT Web and Governance Broker (`EXT-01`–`EXT-04` `[NOT VERIFIED]`); **must not** directly control Antigravity Desktop or bypass Broker.
- **Governance Broker (`implementation/broker/src/`) `[IMPLEMENTED]`:** Central local orchestration authority (task queue, authorization, lifecycle, `120s` leases, `executionGen`, Event Foundation, `.broker.lock`, RBAC HTTP API, webhook delivery, and `stdio` MCP adapter). (`EF-5.1` / `EF-5.1.1` Architect review **`PASS`**; Owner acceptance **`PENDING OWNER`**; `EXT-01`–`EXT-04` **`NOT VERIFIED`**.)
- **Local Agent Runner `[PROPOSED / NOT IMPLEMENTED]`:** Future execution manager for Antigravity CLI (`agy -p`); will supervise process lifecycle, timeout, heartbeat, cancellation, recovery, and telemetry without granting itself or the Agent additional authorization. (`TASK-EF-5.3.0` closed as verification spike only; unattended Runner remains **`NOT APPROVED`**.)
- **Antigravity Agent (Desktop `2.38.0` `[VERIFIED SURFACE]` / CLI `1.5.25` `[VERIFIED BINARY]`):** Primary local execution engine retaining strong file/terminal/coding/testing capabilities within Owner-authorized scope; cannot self-approve, redefine acceptance criteria, or expand authorization. Desktop remains available for interactive work; `broker-mcp.js` integration is `NOT VERIFIED` (`~/.gemini/config/mcp_config.json` unmodified) and Direction B push is `UNSUPPORTED`.
- **Owner Console (`implementation/owner-console/src/`) `[IMPLEMENTED]`:** Official local-first observability and future operational control UI + BFF (`127.0.0.1:5762`) querying Broker via `broker-client.js` (no `Origin` header). Architect review **`PASS`** for `1.0`/`1.1`; Owner acceptance **`PENDING OWNER`**.
- **AgentLoop Daemon `[EXTERNAL / NOT INTEGRATED WITH BROKER]`:** Local daemon observed via `agentloop-readonly` MCP (`TESTED / PASS`), but Broker has no `GET /agentloop/health` endpoint (`UNKNOWN` in Owner Console).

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
