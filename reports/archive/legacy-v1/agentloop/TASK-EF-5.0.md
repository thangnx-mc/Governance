# TASK-EF-5.0 — ChatGPT Web Integration Architecture Audit

**Date:** 2026-12-05
**Baseline Commit:** `e5a4a7d` (`main`)
**Mode:** Read-Only Architecture Audit (no code, tests, specs, or runtime state modified)
**Final Verdict:** `READY WITH CONDITIONS`

---

## 1. Audited Components & References

### Local Broker & Event Foundation (`e5a4a7d`)
- `implementation/broker/src/broker.js` — Loopback HTTP server (`127.0.0.1:5761`), RBAC (`owner`, `worker`, `pet`), task/event/consumer/subscription HTTP routes, `autoDispatchWebhooks` opt-in hook.
- `implementation/broker/src/broker-mcp.js` — Stdio JSON-RPC 2.0 MCP server (`PROTOCOL_VERSION = '2025-06-18'`, 6 fixed task-lifecycle tools: `broker_task_state`, `broker_next_task`, `broker_heartbeat`, `broker_report_result`, `broker_cancel_ack`, `broker_cancel_confirm`).
- `implementation/broker/src/store.js` — Single-envelope `tasks.json` (`schemaVersion: 2`), `consumers.json`, `subscriptions.json` (`sub-<regSeq>-<16hex>`, tombstones, `utx-<16hex>` unpin journal), W1 watermark, prefix-only pruning, `512 KB` / `1 MB` quotas.
- `implementation/broker/src/webhook.js` — Outbound `createWebhookDispatcher`, Standard Webhooks HMAC-SHA256 (`webhook-id`, `webhook-timestamp`, `webhook-signature`), DNS + socket `remoteAddress` SSRF guard, persisted retry/halt/`OFFLINE`/`EXPIRATION_PENDING` state.
- `implementation/broker/README.md`
- Specifications & Audit Baselines: `reports/agentloop/TASK-08.22.md` (v2.0), `TASK-EF-4.0.md`, `TASK-EF-4.0.1.md`, `TASK-EF-4.4.md`, `TASK-EF-4.4.1.md`.

---

## 2. Current End-to-End Event Flow

1. **Event Creation:** Owner or Worker mutates task/pause/subscription state via `broker.js` HTTP or `broker-mcp.js` stdio -> `store.js` atomically increments `lastCommittedSeq`, appends a canonical `schemaVersion: 1` event (`evt-<seq>-<8hex>`) and `ownerAttention` state to `tasks.json`.
2. **Pull Consumer Flow:** `pet`, `orch`, and `owner` poll `GET /events?sinceSeq=` and acknowledge contiguously via `POST /consumers/:id/ack` (or `resync`).
3. **Push Subscription Flow:** Owner registers `sub-<regSeq>-<16hex>` via `POST /subscriptions`. `webhook.js` (`dispatchOnce`) delivers one event per `HTTP POST` in ascending `seq = lastDeliveredSeq + 1` order using Standard Webhooks HMAC-SHA256. HTTP `2xx` advances `lastDeliveredSeq` only (W1 semantics: never advances pull `lastAckedSeq` or resolves `ownerAttention`).
4. **Current Integration Gap:** `broker-mcp.js` is local `stdio`-only (`2025-06-18`) with 6 task tools and no `events/*` methods; `webhook.js` does not emit `X-MCP-Subscription-Id` or handle callback verification challenges; `broker.js` does not start `dispatcher` in standalone mode without `autoDispatchWebhooks: true`.

---

## 3. Verified ChatGPT Web & MCP Capabilities (Accessed `2026-12-05`)

### Verified Facts (`[FACT]`)
1. **Remote MCP Client (Developer Mode / Connectors):** ChatGPT Web connects as an MCP client to **remote HTTPS MCP servers** (SSE / Streamable HTTP) or private servers via **Secure MCP Tunnel** (available on Business, Enterprise, and Edu plans; `help.openai.com`, `openai.com`).
2. **Standard MCP Turn Model (`modelcontextprotocol.io`):** In Streamable HTTP MCP, the **client dictates turns**. Servers cannot send unsolicited JSON-RPC requests to initiate a client turn; `subscriptions/listen` and SSE streams only exist inside client-initiated requests.
3. **OpenAI MCP Events (`developers.openai.com`, `openai.com`):** ChatGPT supports **MCP Events** (MCP `2026-07-28`) in **Work chats on ChatGPT web**, desktop Work chats with Cloud selected, and ChatGPT Dots:
   - The server advertises `capabilities.events` and implements `events/list`, `events/subscribe`, and `events/unsubscribe`.
   - When a user instructs ChatGPT in a Work chat to monitor an external system, ChatGPT calls `events/subscribe`, supplying a **ChatGPT-hosted HTTPS callback URL** and a `whsec_` signing secret.
   - When an event occurs, the server sends an **outbound HTTPS POST** (capped at `256 KiB`, 1 event/request) signed with Standard Webhooks HMAC-SHA256 (`webhook-id`, `webhook-timestamp`, `webhook-signature`) plus **`X-MCP-Subscription-Id`** to ChatGPT's callback URL.
   - Upon receipt, **ChatGPT resumes processing inside the subscribed Work chat thread** and executes the user's standing instructions without manual copy-paste.
4. **Secure MCP Tunnel (`openai.com`):** Runs an outbound-only `tunnel-client` (`api.openai.com:443`) to forward **inbound** OpenAI MCP requests to a private/local MCP server without opening inbound firewall ports. It is for private/workspace testing only (not public plugin distribution).

### Unverified / Constrained Capabilities (`[UNKNOWN]` / `[CONSTRAINT]`)
- **No Unsolicited Turn Creation:** ChatGPT Web does **not** support arbitrary unsubscribed inbound webhooks creating new conversations or triggering turns without a prior user-initiated `events/subscribe` in a supported Work chat.
- **Workspace Eligibility (`[UNKNOWN]`):** Whether the Owner's specific ChatGPT plan/workspace has **Developer Mode**, **Secure MCP Tunnel**, and **Work-chat MCP Events (`2026-07-28`)** enabled is not yet verified in the target ChatGPT account.
- **Tunnel Directionality:** Secure MCP Tunnel proxies OpenAI → Local MCP **inbound** calls only; Broker's **outbound** webhook POSTs must still egress directly over HTTPS `443` to ChatGPT's callback URL.

---

## 4. Capability Matrix

| Capability | Supported? | Evidence / Mechanism | Sufficient Alone for Autonomous ChatGPT Continuation? |
| --- | --- | --- | --- |
| **Broker → external HTTPS endpoint** | **Yes (Verified)** | `webhook.js` delivers 1 event/POST with Standard Webhooks HMAC-SHA256 + SSRF guard (needs `X-MCP-Subscription-Id` + `autoDispatchWebhooks` opt-in). | **No** — requires a valid ChatGPT `events/subscribe` callback URL. |
| **MCP pull initiated by ChatGPT** | **Yes (Verified)** | Remote MCP / Developer Mode (`tools/call`) over HTTPS or Secure MCP Tunnel. | **No** — eliminates content copy-paste, but still requires a user prompt to trigger each check. |
| **Unsolicited inbound event to ChatGPT Web** | **No (Not Supported)** | ChatGPT Web has no generic unsubscribed webhook ingress (`openai.com` / `modelcontextprotocol.io`). | **No** — blocked without prior `events/subscribe`. |
| **Externally initiated ChatGPT Web turn** | **Conditional (MCP Events Only)** | OpenAI **MCP Events** (`2026-07-28` in Work chats) resumes a **subscribed** chat thread when Broker POSTs to the `events/subscribe` callback URL (`developers.openai.com`). | **Yes (within a subscribed Work chat)**, subject to account eligibility. |
| **Secure MCP Tunnel** | **Yes (Inbound Proxy Only)** | Outbound `tunnel-client` (`api.openai.com:443`) forwards OpenAI → local MCP requests (`openai.com`). | **No** — solves private inbound MCP reachability, not outbound webhook delivery or turn initiation. |

---

## 5. Feasible Architecture Options

### Option A — Private Streamable HTTP MCP Events (`2026-07-28`) Adapter + Secure MCP Tunnel (Recommended)
- **Design:**
  1. Add a new **HTTP MCP Events Adapter** (separate from `broker-mcp.js` stdio so the 6 Phase 1 stdio tools remain untouched) implementing MCP `2026-07-28` (`capabilities.events`, `events/list`, `events/subscribe`, `events/unsubscribe`, and read-only event/task tools).
  2. Connect OpenAI → Local Adapter privately via **Secure MCP Tunnel** (no public inbound port/firewall exposure).
  3. On `events/subscribe`, the adapter maps the ChatGPT callback URL + `whsec_` secret into Broker's `POST /subscriptions` (Owner-authorized).
  4. Extend `webhook.js` to include `X-MCP-Subscription-Id`, handle callback verification challenges if sent, and enable `BROKER_AUTO_DISPATCH_WEBHOOKS=1` opt-in. Broker pushes events outbound over HTTPS `443` directly to ChatGPT's callback URL.
- **Pros:** True autonomous continuation in a subscribed ChatGPT Work chat without manual copy-paste; zero inbound firewall exposure.
- **Cons / Assumptions:** Assumes Owner's ChatGPT workspace has Business/Enterprise/Work-chat MCP Events (`2026-07-28`) and Secure MCP Tunnel enabled; requires OAuth/token scoping on the HTTP adapter.

### Option B — Pull-Only Remote MCP Adapter via Secure MCP Tunnel (Fallback)
- **Design:** Expose a standard MCP (`2025-06-18`) Streamable HTTP adapter over Secure MCP Tunnel with pull tools (`broker_task_state`, `get_events`, `ack_events`), without `events/*` or outbound webhooks.
- **Pros:** Works on any Developer Mode plan supporting custom MCP servers; zero reliance on `2026-07-28` MCP Events or outbound webhook callbacks.
- **Cons:** User must prompt ChatGPT ("check Broker") to start each turn; does not achieve autonomous background wake-up.

---

## 6. Security & Operational Implications

- **SSRF & Outbound Whitelisting:** `webhook.js` already blocks private/loopback/link-local/NAT64/documentation/SRv6 IPs and redirects, and verifies `socket.remoteAddress` before sending bytes. Production ChatGPT callback URLs are public HTTPS endpoints and will pass `isProhibitedIp()`, while `allowLoopbackMockCallbacksForTest` must remain `false` in production.
- **Secret & Token Isolation:** `whsec_` secrets from `events/subscribe` must stay exclusively in `subscriptions.json`; Broker Owner/Worker tokens must never be exposed to ChatGPT tool outputs or logs.
- **Quota & Retention Coupling:** If ChatGPT's callback URL fails for 72h or returns `410`, Broker transitions to `EXPIRATION_PENDING` and continues pinning events up to the `512 KB` / `1 MB` quota (`429` fail-closed) until Owner unpins (`EF-4.2`).
- **Two-Surface MCP Isolation:** Keep `broker-mcp.js` (stdio, 6 Phase 1 tools) completely separate from any new HTTP MCP adapter so existing Worker/AgentLoop contracts cannot regress.

---

## 7. Blockers, Unknowns, and Risks

1. **Workspace Eligibility Unknown (`[UNKNOWN]`):** Owner's ChatGPT account/workspace access to **Work chats**, **MCP Events (`2026-07-28`)**, and **Secure MCP Tunnel** has not been empirically verified.
2. **Protocol & Header Gaps (`[FACT]`):** Current Broker lacks `X-MCP-Subscription-Id` header emission (`webhook.js`), callback verification challenge handling, HTTP MCP `2026-07-28` (`events/list`, `events/subscribe`, `events/unsubscribe`), and standalone `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in (`broker.js`).
3. **Reserved Consumer IDs (`[FACT]`):** Resolved in `e5a4a7d` (`EF-4.4.1`), so `events/subscribe` adapters cannot collide with `pet`/`orch`/`owner`.
4. **Operational Risk:** Unattended ChatGPT Work-chat loops triggered by rapid Broker events could cause unintended tool calls if `events/list` schemas and `ownerAttention` filtering are not narrowly scoped.

---

## 8. Recommended Next Step & Scope

**Recommended Next Task: `TASK-EF-5.1` — ChatGPT Eligibility Verification & Local HTTP MCP Events (`2026-07-28`) Adapter**
- **Step 1 (Pre-condition Gate):** Owner confirms in ChatGPT Web whether **Developer Mode**, **Secure MCP Tunnel**, and **Work-chat MCP Events (`2026-07-28`)** are available in their workspace (if unavailable, fall back to **Option B** pull-only adapter).
- **Step 2 (Narrow Implementation Scope):**
  1. Add `X-MCP-Subscription-Id` (optional/when provided) and callback challenge handling in `webhook.js` + `BROKER_AUTO_DISPATCH_WEBHOOKS` env opt-in in `broker.js`.
  2. Implement a standalone HTTP MCP (`2026-07-28`) adapter module exposing `events/list`, `events/subscribe`, `events/unsubscribe`, and read-only Broker state/event tools, tested against a local mock MCP Events client (no external tunnels or public endpoints yet).

---

## 9. Final Verdict

**`READY WITH CONDITIONS`**

The Event Foundation (`e5a4a7d`) provides a verified, crash-safe event store, W1 subscription watermark, Owner unpin recovery, and SSRF-hardened webhook dispatcher. Integration with ChatGPT Web for autonomous turn continuation is technically feasible via **OpenAI MCP Events (`2026-07-28`) + Secure MCP Tunnel (Option A)**, conditioned on:
1. Confirming Owner's ChatGPT workspace eligibility for Work-chat MCP Events and Secure MCP Tunnel; and
2. Implementing the Streamable HTTP MCP `2026-07-28` adapter, `X-MCP-Subscription-Id` header support, and explicit `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in in `EF-5.1`.
