# TASK-08.21 — MCP Events Feasibility & Secure Connectivity Research

- **Date:** 2026-12-03
- **Scope:** Research and documentation only (`C:\PROJECT\Governance` and `C:\PROJECT\broker-test` read-only). No source, test, or configuration changes were made.
- **Governance Baseline:** `98cfa20322fae64469bc4dbfd1b8df69f95daac8` (`TASK-08.19.md`, `TASK-08.20.md`)

---

## 1. Executive Summary

Official OpenAI **MCP Events** can provide the asynchronous event-triggered path (`Antigravity Agent completes task -> Broker records event -> ChatGPT Work chat receives event -> ChatGPT calls Broker tool to read report and decide next action`), **subject to two gating conditions**:
1. **Plan & Workspace Eligibility (UNVERIFIED):** The Owner's ChatGPT plan, workspace RBAC, and Work-chat / MCP Events rollout status must support custom remote MCP servers with event triggers.
2. **Broker Connectivity & Protocol Extensions:** The current Phase 1 Broker (`127.0.0.1:5761` REST + `broker-mcp.js` stdio) cannot be connected directly to ChatGPT Web. It requires a separately approved Streamable HTTP / MCP 2.0 HTTP endpoint, `events/list|subscribe|unsubscribe`, durable subscription storage, SSRF-hardened Standard Webhooks delivery, bounded event history with stable `eventId`s, and outbound-only private connectivity via **OpenAI Secure MCP Tunnel** (`tunnel-client`) or a hardened HTTPS reverse proxy (never exposing port `5761` directly).

**Final Verdict: FEASIBLE WITH CONDITIONS.**

---

## 2. Official Sources and Access Dates

| Source | URL | Access Date |
| :--- | :--- | :--- |
| OpenAI Plugins — MCP Events | `https://developers.openai.com/plugins/build/mcp-events` | `2026-12-03` |
| OpenAI Help Center — Connecting Custom MCP Servers in ChatGPT | `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt` | `2026-12-03` |
| OpenAI API Docs — Tools, Connectors & MCP | `https://developers.openai.com/api/docs/guides/tools-connectors-mcp` | `2026-12-03` |
| OpenAI API Docs — Secure MCP Tunnel | `https://developers.openai.com/api/docs/guides/secure-mcp-tunnel` | `2026-12-03` |

---

## 3. Plan / Workspace Eligibility Matrix

| Plan / Tier | Custom MCP Capability (Documented) | Admin / RBAC Controls | MCP Events / Work Chat Availability | Owner Status |
| :--- | :--- | :--- | :--- | :--- |
| **ChatGPT Business** | Full MCP (read/fetch + write/modify) | Workspace admins/owners control developer mode, custom apps, and publishing | Supported in Work chats (web, desktop with Cloud selected, and "dots") | **UNVERIFIED** |
| **ChatGPT Enterprise / Edu** | Full MCP (read/fetch + write/modify) | RBAC permissions (e.g., "Create plugins with MCPs", developer mode, per-group app access) | Supported in Work chats (web, desktop with Cloud selected, and "dots") | **UNVERIFIED** |
| **ChatGPT Pro** | Read and fetch permissions **only** (write/modify restricted to Business/Enterprise/Edu) | Individual account settings | Eligible Work-chat / rollout surfaces where enabled | **UNVERIFIED** |
| **Other plans (Free / Plus / etc.)** | Not documented as supporting full custom write MCP servers | N/A | Rollout-dependent; not assumed eligible | **UNVERIFIED** |

*Note: Because the Agent cannot inspect the Owner's ChatGPT account or workspace settings, all Owner-specific eligibility items remain **UNVERIFIED** until checked via Section 10.*

---

## 4. MCP Events Protocol Requirements

Based on `developers.openai.com/plugins/build/mcp-events`:

- **Transport & Protocol Versions:** Streamable HTTP (using `initialize`) or MCP 2.0 HTTP (protocol version `2026-07-28`). Local `stdio` transport (`broker-mcp.js`) is not directly connectable from ChatGPT Web.
- **`initialize` Capabilities:** Server must advertise `"events": {}` alongside `"tools": {}` in `result.capabilities`.
- **Required Methods:**
  - `events/list`: Returns catalog of event definitions (name, delivery mode, input parameter schemas, payload schemas) with optional `nextCursor` pagination.
  - `events/subscribe`: Validates user authorization and filter arguments against `events/list` schema, accepts ChatGPT-supplied HTTPS callback URL and `whsec_...` signing secret (base64 decoding to 24–64 bytes), performs callback verification handshake, and durably stores the subscription.
  - `events/unsubscribe`: Deactivates/removes the subscription when the user pauses, deletes, or stops tracking.
- **Delivery Semantics:**
  - **Webhook delivery only:** Polling, streaming, and draft gap/terminated notifications are not supported by ChatGPT MCP Events.
  - **Signing:** Standard Webhooks HMAC-SHA256 signature over `${webhook-id}.${webhook-timestamp}.${body}` using the `whsec_...` secret.
  - **Retries & Ordering:** Exponential backoff preserving the same `webhook-id` while generating a fresh `webhook-timestamp` and signature per attempt; do **not** retry `410 Gone` or `413 Payload Too Large`. Out-of-order delivery is possible; tools and consumers must be idempotent.
  - **Batching & Agent Wake-up:** ChatGPT can queue/batch multiple incoming events into a Work chat turn, waking the agent in that Work chat so it can invoke MCP tools (e.g., `broker_task_state`) to fetch task/report details. *(Documented behavior: Work chat receives event and triggers agent turn; exact latency/rate-limit thresholds are not publicly specified.)*

---

## 5. Existing Broker Compatibility Assessment

- **Current Architecture (`C:\PROJECT\broker-test`):**
  - `src/broker.js`: Loopback HTTP REST server on `127.0.0.1:5761` with Bearer token auth and Host/Origin checks.
  - `src/broker-mcp.js`: Local `stdio` JSON-RPC 2.0 server exposing 6 tools (`broker_task_state`, `broker_next_task`, `broker_heartbeat`, `broker_report_result`, `broker_cancel_ack`, `broker_cancel_confirm`).
  - `src/store.js`: Candidate-state persistence (`tasks.json`), `1 MB` peak quota, `<= 2 x 64 KB` logs, 8-state lifecycle, Owner Approval gate, STOP fail-closed verification.
- **Compatible As-Is:** Core 8-state machine, Owner Approval gate, STOP fail-closed verification, `1 MB` peak quota, and `broker-mcp.js` stdio for local Antigravity Agent.
- **Missing for ChatGPT MCP Events:**
  1. Streamable HTTP / MCP 2.0 HTTP server endpoint (with OAuth/Bearer auth compatible with ChatGPT custom MCP).
  2. `capabilities.events` + `events/list`, `events/subscribe`, `events/unsubscribe`.
  3. Private-to-ChatGPT connectivity (Secure MCP Tunnel `tunnel-client` or hardened HTTPS reverse proxy).
  4. Bounded event history with stable monotonic `eventId`s.
  5. Durable subscription store + SSRF-hardened callback verifier + Standard Webhooks signer + bounded retry dispatcher.

---

## 6. Required Architectural Changes

```text
Antigravity Agent ---(stdio)---> broker-mcp.js ---> Broker (127.0.0.1:5761)
                                                      |-- Authoritative task state (unchanged)
                                                      |-- Bounded event log + monotonic eventId [NEW]
                                                      |-- Subscriptions store + SSRF-safe dispatcher [NEW]
                                                      |-- Read-only /events?since= feed ---> Governance Pet [NEW]
                                                      |-- Streamable HTTP MCP + events/* [NEW]
                                                            ^
                                                            | outbound-only HTTPS
                                                      OpenAI tunnel-client [NEW] <---> ChatGPT Work Chat
```

- **Unchanged:** `src/store.js` core 8-state transitions, Owner Approval gate, STOP fail-closed verifier trust boundary, and `broker-mcp.js` stdio for Antigravity.
- **Separately Approved Future Additions:**
  1. Bounded event ring-buffer with stable `eventId`s (shared by both MCP Events dispatcher and Governance Pet).
  2. Streamable HTTP MCP endpoint + `events/list|subscribe|unsubscribe`.
  3. Durable subscription store (`subscriptions.json`) + SSRF-hardened callback verification + Standard Webhooks HMAC-SHA256 signing + bounded retry queue.
  4. **OpenAI Secure MCP Tunnel** (`tunnel-client`) initiating outbound-only HTTPS to OpenAI, avoiding public exposure of port `5761`.

---

## 7. Security Threat Assessment

| Threat | Mitigation Required |
| :--- | :--- |
| **SSRF / Internal Network Probing** | Enforce `https://` callback URLs only; resolve DNS and block RFC1918, `127.0.0.0/8`, `169.254.0.0/16`, IPv6 ULA/link-local; pin resolved IP to prevent DNS rebinding; disable HTTP redirects; enforce strict TLS hostname verification. |
| **Forged Webhooks / Replay** | Sign every delivery with Standard Webhooks (`${webhook-id}.${webhook-timestamp}.${body}`) using `whsec_...` secret; generate fresh timestamp on each retry; store secrets outside `tasks.json` and logs. |
| **Unauthorized Subscriptions** | Bind each subscription to authenticated caller/workspace identity; authorize `events/unsubscribe` against subscription owner. |
| **Prompt Injection via Event Payload** | Minimize webhook payloads to `{ eventId, taskId, executionGen, state, timestamp }`; never include raw user prompts, untrusted logs, or secrets in event notifications. |
| **Unbounded Retries / Storage Exhaustion** | Cap retry count/backoff; stop immediately on `410`/`413`; bound event history and subscription records within strict storage quotas. |
| **Direct Port Exposure** | Never expose `127.0.0.1:5761` directly to the public internet; prefer OpenAI Secure MCP Tunnel (`tunnel-client`) outbound-only connectivity. |

---

## 8. Alternatives Comparison

| Approach | Pros | Cons / Risks | Recommendation |
| :--- | :--- | :--- | :--- |
| **Official MCP Events + Secure MCP Tunnel** | Supported async wake-up in Work chats; no inbound firewall ports; standard webhook signing; shares event log with Pet | Requires eligible ChatGPT plan/workspace + Streamable HTTP MCP + webhook dispatcher implementation | **Preferred** (if Owner eligibility verified) |
| **Manual Owner-Triggered Turns** | Zero new infrastructure; zero policy/ToS risk; works today | Requires Owner to manually prompt ChatGPT (using Pet notification as cue) | **Safe Baseline Fallback** |
| **OpenAI Responses / Agents API** | Full programmatic control; supports `server_url` and `tunnel_id` | Separate from ChatGPT Web UI; incurs API billing; requires explicit Owner architectural approval | **Not authorized unless Owner approves** |
| **ChatGPT Web DOM Automation** | Works without MCP Events rollout | High ToS/account-enforcement risk (`TASK-08.1/08.3/08.4`); brittle UI selectors; broad browser permissions | **Not recommended as default** |

---

## 9. Proposed Implementation Stages

1. **Stage 1 (Owner Gate):** Owner completes Section 10 UI checklist to confirm plan, workspace RBAC, and Work-chat / MCP Events availability.
2. **Stage 2 (Shared Event Foundation):** Add bounded event history + monotonic `eventId`s to Broker (unblocks both Governance Pet and MCP Events).
3. **Stage 3 (MCP Events + Tunnel Spike):** Implement Streamable HTTP MCP (`events/list|subscribe|unsubscribe`), durable subscription store, SSRF-hardened Standard Webhooks dispatcher, and `tunnel-client` in an isolated test environment.
4. **Stage 4 (E2E Acceptance):** Verify Work chat subscription, task-completion webhook delivery, ChatGPT tool read-back, and Governance Pet co-existence.

---

## 10. Owner-Side Verification Checklist

To establish account/workspace eligibility (**currently UNVERIFIED**), the Owner should check in ChatGPT Web / Desktop:
1. **Plan Tier:** Confirm whether the active workspace is **Business**, **Enterprise**, **Edu**, or **Pro** (noting Pro is documented as read/fetch-only for custom MCP).
2. **Developer Mode / Custom MCP:** Open **Settings -> Apps / Connectors / Developer mode** (or Workspace Admin Settings) and verify custom MCP server creation/connection is enabled (or delegated via RBAC).
3. **Work Chats Surface:** Verify **Work chats** (on ChatGPT web or Desktop with **Cloud** selected) are available in the workspace.
4. **Event Triggers:** Confirm whether event-triggered tasks / MCP event subscriptions appear when configuring an automation/monitoring prompt in a Work chat.
5. **Secure MCP Tunnel:** Confirm whether `tunnel_id` / Secure MCP Tunnel provisioning is available in the Owner's OpenAI organization/workspace.

---

## 11. Final Verdict

**FEASIBLE WITH CONDITIONS** — Officially supported by OpenAI's MCP Events + Secure MCP Tunnel architecture, conditioned on Owner plan/workspace verification and separately approved Broker HTTP/event/tunnel extensions.

---

## 12. Recommended Next Task

Have the Owner complete the **Section 10 Verification Checklist** (and optionally scope the shared **Bounded Event History + `eventId` Specification** that serves both Governance Pet and future MCP Events).
