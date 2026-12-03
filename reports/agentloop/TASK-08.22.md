# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-03
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). No code, tests, or configurations were modified.
- **Governance Baseline:** `7ec9b01b9758770c025bcb871f4131521c52a8b6` (`TASK-08.20.md`, `TASK-08.21.md`)

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker that serves three independent consumers — **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** — using one authoritative, bounded, durably persisted event log with **per-consumer independent cursors and acknowledgements**.

**Recommendation:** Adopt an **at-least-once, monotonically sequenced event log (`seq`)** with **consumer-side idempotency** and **independent consumer subscription/cursor records** stored separately from task state. Implement the **Event Foundation + read-only `GET /events` & Pet Ack API** first (unblocking Governance Pet immediately), and layer the **MCP Events Streamable HTTP + Standard Webhooks dispatcher** on top once Owner ChatGPT plan/workspace eligibility (currently **UNVERIFIED**) is confirmed.

---

## 1. Component Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (8-state authoritative store)
                                                    |-- events.json (bounded log, monotonic seq) [NEW]
                                                    |-- consumers.json (independent cursors/acks) [NEW]
                                                    |-- subscriptions.json (MCP Events webhooks)  [NEW]
                                                    |
            +---------------------------------------+---------------------------------------+
            | (local authenticated HTTP)                                                    | (outbound-only)
            v                                                                               v
  Governance Pet Controller [NEW]                                                MCP Events Dispatcher [NEW]
    |-- Polls GET /events?sinceSeq=...                                             |-- Signs Standard Webhooks
    |-- Persists Pet ack via POST /consumers/pet/ack                               |-- Delivers to ChatGPT callback URL
    |-- Drives Activity Tray + Sprite state                                        |-- Exposed via Secure MCP Tunnel
                                                                                            |
                                                                                            v
                                                                                   ChatGPT Work Chat [UNVERIFIED]
                                                                                     |-- Receives event wake-up
                                                                                     |-- Calls broker_task_state
```

---

## 2. Canonical Event Data Model (Event Contract)

### Required Fields
| Field | Type | Description |
| :--- | :--- | :--- |
| `schemaVersion` | `integer` (`1`) | Event schema version for forward-compatible parsing. |
| `seq` | `integer` (`>= 1`) | Strictly monotonic, gap-free-per-commit sequence number assigned by Broker. |
| `eventId` | `string` | Globally unique stable ID (`evt-<seq>-<8hex>`), preserved across retries and replays. |
| `eventType` | `string` | Canonical event name (e.g. `task.created`, `task.approved`, `task.started`, `task.completed`, `task.failed`, `task.interrupted`, `task.cancel_requested`, `task.cancelled`, `broker.paused`, `broker.resumed`). |
| `taskId` | `string \| null` | Authoritative Broker task ID (`null` for broker-level events like `broker.paused`). |
| `executionGen` | `integer \| null` | Task `executionGen` at the moment the event was emitted (`null` for broker-level events). |
| `timestamp` | `string` (ISO-8601) | UTC timestamp of state commit. |
| `payload` | `object` | Minimal safe metadata only (e.g. `{ state, previousState, interruptedReason, safeSummary }`, capped `<= 512` bytes). |

### Optional Fields
| Field | Type | Description |
| :--- | :--- | :--- |
| `correlationId` | `string \| null` | Ties related events to an originating request (`task.requestId`). |
| `causationId` | `string \| null` | ID of the prior event or API action that caused this transition. |
| `severity` | `string` | `info \| success \| warning \| action_required \| error` (hint for Pet/UI; non-authoritative). |
| `requiresOwnerAction` | `boolean` | `true` for `AWAITING_APPROVAL`, `INTERRUPTED`, or `FAILED` intervention cues. |

**Minimization Rule:** Events must **never** include Bearer tokens, `whsec_` secrets, full prompts, full result reports, or raw logs.

---

## 3. Event Lifecycle

```text
[State Transition Validated]
        |
        v
[Candidate Task + Candidate Event (seq+1) Persisted Atomically]
        |
        +---> [Stored in bounded events.json]
        |           |
        |           +---> [Pet Polls GET /events?sinceSeq=N] ---> [Pet Ack (consumers.json)]
        |           |                                               (does NOT remove event)
        |           +---> [MCP Dispatcher Enqueues] ------------> [Webhook POST] ---> [MCP Ack]
        |           |
        |           +---> [Future Consumer] --------------------> [Independent Cursor]
        |
        v
[Retention / Pruning: only when expired OR over cap, preserving unresolved-task events]
```

1. **Creation & Persistence:** Event is constructed alongside the candidate task transition and persisted before in-memory commit (matching Phase 1 candidate-state rules).
2. **Retrieval & Delivery:** Consumers read via `GET /events?sinceSeq=<lastSeq>&limit=<n>` (pull) or receive signed webhooks (push).
3. **Independent Acknowledgement:** Acknowledging an event updates **only** that consumer's cursor (`consumers.json`). Events are **never** deleted when one consumer acknowledges them.
4. **Replay & Deduplication:** On reconnect, a consumer requests `sinceSeq = lastAckedSeq` and deduplicates by `eventId` (or `seq <= lastAckedSeq`).

---

## 4. Consumer Subscription Model

Each consumer has an independent record in `consumers.json` / `subscriptions.json`:

| Consumer | Delivery Mode | Progress Tracking | Authority |
| :--- | :--- | :--- | :--- |
| **Governance Pet** | Authenticated local pull (`GET /events?sinceSeq=...`) | `consumerId: "pet"`, `lastAckedSeq`, `ackedAt` | Read/ack only; cannot alter task state |
| **ChatGPT MCP Events** | Outbound signed webhook (`events/subscribe`) | `subscriptionId`, `lastDeliveredSeq`, `retryCount`, `expiresAt` | Notification only; ChatGPT must call MCP tools to read/act |
| **Future Orchestration** | Local pull or internal listener | Independent `consumerId` + `lastAckedSeq` | Subject to Broker auth & state machine |

**Invariant:** A Pet acknowledgement updates `consumers["pet"].lastAckedSeq` only; it never modifies `subscriptions["chatgpt-*"]` or `tasks.json`.

---

## 5. Failure and Recovery Scenarios

- **Delivery Guarantee:** **At-least-once delivery** with consumer-side idempotency (`eventId` / `seq` deduplication). Exactly-once delivery is not claimed across network/process boundaries.
- **Duplicate Delivery:** Consumers ignore `seq <= lastAckedSeq` or previously seen `eventId`s.
- **Out-of-Order Events:** Consumers order by monotonic `seq` (not wall-clock `timestamp`).
- **Consumer Disconnect / Reconnect:** Events remain in `events.json` within retention limits; reconnecting consumer replays from `sinceSeq`.
- **Broker Restart:** `seq` continues monotonically from `max(events.seq, lastSeq)` persisted on disk; `loadAndRecover()` emits `task.interrupted` events for any reconciled `RUNNING`/`CANCELLING` tasks.
- **Partial Delivery Failure & Retry Limits:** MCP Events webhook dispatcher retries with exponential backoff (keeping `webhook-id = eventId`, refreshing `webhook-timestamp` and signature), capped at `MAX_RETRIES = 8` (stopping immediately on `410 Gone` or `413 Payload Too Large`).
- **Expired Subscriptions:** Subscriptions past `expiresAt` or returning `410 Gone` are marked `EXPIRED` and pruned without affecting other consumers.
- **Event Storage Quota Exhaustion:** Prune oldest events for terminal tasks that have been acknowledged by active consumers first; if still full, drop oldest **resolved** events while preserving unresolved-task events (`AWAITING_APPROVAL`, `INTERRUPTED`, `CANCELLING`). If even unresolved events hit hard cap, reject new non-essential event-creating requests with `429` (never silently corrupting `tasks.json`).

---

## 6. Security Boundaries

- **Consumer Authentication:** All `/events` and `/consumers` endpoints require Bearer token auth + loopback `Host` (`127.0.0.1:5761`) + no `Origin` header (preserving Phase 1 controls).
- **Subscription Authorization:** `events/subscribe` and `events/unsubscribe` bind each subscription to the authenticated caller/workspace identity.
- **Payload Minimization & Prompt Injection:** Webhook payloads carry only `{ eventId, seq, eventType, taskId, executionGen, timestamp, state }`. Untrusted task summaries/reports are never pushed in webhook bodies; ChatGPT fetches full details on demand via `broker_task_state` within structured tool-output framing.
- **Replay & SSRF Protection:** Outbound webhooks use Standard Webhooks HMAC-SHA256 (`${webhook-id}.${webhook-timestamp}.${body}`), HTTPS-only callbacks, private-IP/loopback blocking, DNS-rebinding pinning, and no redirects (`TASK-08.21`).
- **No Public Exposure:** Port `5761` remains bound to `127.0.0.1` only; remote ChatGPT connectivity uses OpenAI Secure MCP Tunnel (`tunnel-client`).

---

## 7. Data Retention and Resource Limits

| Limit | Value | Policy |
| :--- | :--- | :--- |
| `MAX_EVENTS` | `500` events | Bounded ring/list; triggers pruning when exceeded. |
| `MAX_EVENT_BYTES` | `2,048` bytes (`2 KB`) | Hard per-event serialized cap enforced before commit. |
| `MAX_EVENT_STORE_BYTES` | `524,288` bytes (`512 KB`) | Hard cap on `events.json` + `consumers.json` (including atomic `.tmp` peak). |
| `EVENT_RETENTION_MS` | `7 days` (`604,800,000 ms`) | Matches existing Broker `RETENTION_MS`. |
| **Preservation Rule** | Non-terminal / unresolved | Events for `AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED` tasks are preserved ahead of terminal-task events during pruning. |
| **Terminal Cleanup** | Post-completion | Events for `COMPLETED`/`CANCELLED`/`FAILED` tasks are eligible for FIFO pruning once `> EVENT_RETENTION_MS` or when `MAX_EVENTS` / `MAX_EVENT_STORE_BYTES` pressure occurs. |

---

## 8. Broker Integration Proposal

- **Existing (Verified Phase 1):** `src/store.js` candidate-state `persist()`, 8-state machine, `executionGen`, Owner Approval, STOP fail-closed, `1 MB` peak quota.
- **Proposed Additions (Future Approved Task):**
  1. `events.json` + `consumers.json` with candidate-state atomic persistence and peak-quota enforcement.
  2. Emit canonical event inside every state-transition commit (`createTask`, `approveTask`, `abortTask`, `pullNextTask`, `reportResult`, `requestCancel`, `confirmCancel`, `expireStaleLeases`, `loadAndRecover`, `setPaused`).
  3. Add authenticated read-only `GET /events?sinceSeq=&limit=` and `POST /consumers/:id/ack` (`{ lastAckedSeq }`).

---

## 9. Governance Pet Integration Proposal

- **Activity Tray & Unread Indicators:** Pet Controller polls `GET /events?sinceSeq=lastAckedSeq`, groups items by `taskId`, and tracks unread count locally + via `POST /consumers/pet/ack`.
- **Notifications & Sprite Mapping:** Maps `eventType` + `severity` to Pet states (`task.created` -> `Needs Owner`, `task.started` -> `Running`, `task.completed` -> `Ready`, `task.failed`/`task.interrupted` -> `Blocked`, `broker.paused` -> `Paused`). Custom sprite packs remain strictly decoupled in Pet settings (`TASK-08.19`).
- **Reconnect & Authority:** On Pet restart/wake, Pet fetches `sinceSeq = lastAckedSeq` from Broker without duplicating already-acknowledged tray items. Pet never becomes the task-state database.

---

## 10. ChatGPT MCP Events Integration Proposal

- **End-to-End Flow:**
  1. **Event Notification:** Agent completes task (`broker_report_result`) -> Broker commits `COMPLETED` + `task.completed` event -> MCP Events dispatcher sends minimal signed webhook to ChatGPT callback URL.
  2. **Reading Report:** ChatGPT Work chat wakes up and calls `broker_task_state({ taskId })` to read the authoritative task/report summary.
  3. **Next Action & Approval:** ChatGPT proposes or creates a new `AWAITING_APPROVAL` task (`POST /tasks`), which **cannot** execute until explicit **Owner Approval** (`POST /tasks/:id/approve`).
- **Eligibility Caveat:** Do **not** assume ChatGPT Free or Pro supports MCP Events or write tools merely because custom MCP discovery/read succeeds experimentally. Account-specific MCP Events eligibility remains **UNVERIFIED**.

---

## 11. Compatibility with Existing Phase 1 Broker

- **Preserved Invariants:** Canonical 8-state machine, Owner Approval gate, STOP fail-closed verifier trust boundary, `executionGen` fencing, `120s` lease, `127.0.0.1:5761` loopback binding, Bearer auth, and `1 MB` peak quota on `tasks.json` + logs.
- **Zero Breaking Changes:** Existing 6 MCP tools in `broker-mcp.js` and existing Phase 1 REST endpoints remain completely unchanged.

---

## 12. Migration & Implementation Stages + Unresolved Owner Decisions

### Proposed Stages
1. **Stage 1 (Owner Decision Gate):** Resolve open design decisions below + complete `TASK-08.21` Owner UI eligibility checklist.
2. **Stage 2 (Broker Event Foundation):** Implement `events.json`, `consumers.json`, `GET /events`, and `POST /consumers/:id/ack` in `C:\PROJECT\broker-test` with full unit/quota/rollback tests.
3. **Stage 3 (Governance Pet Prototype):** Connect Pet Controller to `GET /events` and `POST /consumers/pet/ack` in an isolated workspace.
4. **Stage 4 (MCP Events + Tunnel):** Add `subscriptions.json`, Streamable HTTP `events/*`, Standard Webhooks dispatcher, and `tunnel-client` (only if Owner eligibility is confirmed).

### Unresolved Decisions Requiring Owner Approval
1. **Quota Co-Budgeting:** Should `MAX_EVENT_STORE_BYTES` (`512 KB`) be carved out of the existing `1 MB` `state/` cap (`512 KB` tasks/logs + `512 KB` events/consumers) or use a separate `1 MB` cap in a dedicated `events/` directory?
2. **ChatGPT Plan / Workspace Eligibility:** Owner confirmation of Business/Enterprise/Edu vs Pro/Free and Work-chat MCP Events availability (**UNVERIFIED**).
3. **Pet Action Surface:** Which Broker actions (if any, e.g., `approve`, `cancel`, `pause`) the Pet Activity Tray will be permitted to trigger directly vs read-only monitoring.
