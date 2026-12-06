# Requirements

## 1. Functional Requirements

### 1.1 Governance Broker (`implementation/broker/`)
- **`[IMPLEMENTED]`** Manage task lifecycle (`AWAITING_APPROVAL`, `QUEUED`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, `COMPLETED`, `CANCELLED`, `FAILED`) with idempotent creation (`idempotencyKey`), `executionGen` fencing, and `120s` leases (`store.js`).
- **`[IMPLEMENTED]`** Maintain `v2` Event Foundation (`tasks.json`, `consumers.json`, `subscriptions.json`), contiguous `seq`, `ownerAttention` consistency, `CURSOR_EXPIRED` resync snapshots, and 11-case unpin recovery (`store.js`).
- **`[IMPLEMENTED]`** Deliver webhook events sequentially (`1` event/POST) with HMAC-SHA256 signatures and SSRF IP-pinning (`webhook.js`).
- **`[PROPOSED EF-5.1 — OWNER AUTHORIZED]`** Implement `events/subscribe` (fail-closed `DEC-07`, bounded TTL `60,000 ms`–`259,200,000 ms` `DEC-08`), `events/unsubscribe`, `PENDING_VERIFICATION` / `VERIFICATION_FAILED` challenge flow, `INV-U1`–`INV-U4`, pre-send DNS linearization, `W1`–`W7` + `dispatcher.stop()`, `.broker.lock`, and `DEC-09` hard bounds (`TASK-EF-5.0.1.md` `v2.3`, `TASK-EF-5.0.4.md`). Excludes live external tunnel/platform deployment.

### 1.2 Owner Console (`implementation/owner-console/`)
- **`[IMPLEMENTED]`** Provide 5 local-first read-only views: **Dashboard** (4-layer Broker status + component health), **Connections**, **Task Monitor**, **Event Timeline** (with `CURSOR_EXPIRED` automatic recovery from `oldestAvailableSeq - 1` and cache preservation on failure), and **Diagnostics** (safe read-only Broker checks).
- **`[IMPLEMENTED]`** Display `UNKNOWN` for unobservable subsystems (`AgentLoop`, `Broker MCP`, `Antigravity Desktop`) rather than fabricating connectivity.
- **`[PROPOSED]`** Future Owner Console versions may add Broker-mediated observability endpoints (`GET /agentloop/health`, `GET /mcp/status`) and explicit authenticated mutating Owner actions once authorized.

## 2. Non-Functional & Local-First Constraints
- **`[IMPLEMENTED]`** Zero external runtime dependencies (pure Node.js `node:http`, `node:crypto`, `node:fs`, `node:path`, `node:test`).
- **`[IMPLEMENTED]`** Strict loopback binding (`127.0.0.1:5761` Broker, `127.0.0.1:5762` Owner Console); no cloud hosting, no cloud relays, no external telemetry.
- **`[IMPLEMENTED]`** Bounded logical quotas in Broker: `MAX_TASKS = 50`, `MAX_TASK_BYTES = 8 KB`, `MAX_EVENT_PAYLOAD_BYTES = 512 B`, `MAX_EVENTS = 500`, `MAX_EVENT_FOUNDATION_BYTES = 512 KB`, `MAX_STATE_BYTES = 1 MB` (`store.js:31-38`).
- **`[NOT VERIFIED]`** Worst-case Broker storage capacity remains unverified until `EF-5.1` implements the `DEC-09` hard bounds (`MAX_ACTIVE_SUBSCRIPTIONS`, tombstone/unpin-tx retention bounds, `callbackUrl` UTF-8 byte limit) and boundary tests pass; logical `stat.size` checks also do not bound physical filesystem cluster slack.

## 3. Current vs. Planned Capabilities Summary

| Capability | Status |
| --- | --- |
| Broker REST + Pull Consumers + Webhooks + `broker-mcp.js` (`EF-4`) | `[IMPLEMENTED]` |
| Antigravity Desktop `stdio` MCP (`agentloop-readonly`) / `broker-mcp.js` integration | Generic `stdio` `[VERIFIED]`; `agentloop-readonly` `[TESTED / PASS]`; `broker-mcp.js` `[NOT VERIFIED]` |
| Owner Console Read-Only Observability MVP + Cursor Recovery (`1.0` / `1.1`) | `[IMPLEMENTED]` |
| Broker MCP Events (`EF-5.1`: `events/subscribe`, `events/unsubscribe`, `.broker.lock`, `DEC-07`–`09`) | `[OWNER AUTHORIZED / NOT YET IMPLEMENTED]` (Contract freeze pending Architect review) |
| Broker-to-Antigravity Desktop Push Task Submission | `[UNSUPPORTED]` (No official Desktop push API) |
| External OpenAI MCP Events / Tunnel (`EXT-01`–`EXT-04`) | `[NOT VERIFIED]` |
