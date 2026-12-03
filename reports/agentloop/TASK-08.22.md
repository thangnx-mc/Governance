# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-04
- **Version:** `1.5` (Revised per `TASK-08.22e`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `e2516ade8b19e48a9c3fa0ad60ff5cce76c93967` (`TASK-08.22d` v1.4), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1` | `TASK-08.22a` | Incorporated shared `1 MB` quota (`512 KB` event allocation), strictly read-only Pet, independent ChatGPT/Pet consumers, contiguous ACK, `CURSOR_EXPIRED` + snapshot resync, single-envelope `tasks.json`, webhook delivery vs processing ACK, durable `lastCommittedSeq`, `FAILED` preservation. |
| `1.2` | `TASK-08.22b` | Adopted prefix-only pruning; clarified consumer ACK trust model; added consumer/subscription recovery matrix; corrected shared quota accounting; tightened snapshot resync validation. |
| `1.3` | `TASK-08.22c` | Enforced terminal-event retention safety; added explicit subscription lifecycle & transition table; settled `tasks.json` filename. |
| `1.4` | `TASK-08.22d` | Added empty `ACTIVE` consumer set policy; added complete `subscriptions.json` fail-closed recovery matrix; tightened `EXPIRED` transition safety. |
| `1.5` | `TASK-08.22e` | Settled `MAX_OFFLINE_DURATION = 72 hours`; added **`EXPIRATION_PENDING`** state with mandatory **Owner-authorized unpinning** (no automatic unpin on `410`, retry exhaustion, or 72h timeout); defined **audit tombstone** schema within `512 KB` budget; clarified post-unpin prefix pruning. |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Settled Architecture:** Persist `tasks` and contiguous `events` together in `tasks.json` (`schemaVersion: 2`) with **prefix-only pruning**, a durable `lastCommittedSeq` watermark, **terminal-event retention safety**, and **Owner-authorized subscription expiration** (`MAX_OFFLINE_DURATION = 72 hours` -> `EXPIRATION_PENDING` -> Owner-authorized `INACTIVE/EXPIRED` + compact audit tombstone), while keeping independent consumer cursors (`consumers.json`) and webhook subscriptions (`subscriptions.json`) in separate files within the **shared `1,048,576`-byte (`1 MB`) `state/` quota** (`<= 524,288` bytes / `512 KB` allocated to Event Foundation).

---

## 1. Revised Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (v2 envelope: tasks + contiguous events + lastCommittedSeq)
                                                    |-- consumers.json (independent contiguous cursors/acks + lifecycle state)
                                                    |-- subscriptions.json (ChatGPT MCP Events webhooks + audit tombstones)
                                                    |-- logs/broker.log(.1) (<= 2 x 64 KB)
                                                    |   [All within shared 1,048,576 B state/ peak quota]
                                                    |
            +---------------------------------------+---------------------------------------+
            | (local authenticated HTTP, READ-ONLY)                                         | (outbound-only)
            v                                                                               v
  Governance Pet Controller [NEW]                                                MCP Events Dispatcher [NEW]
    |-- Polls GET /events?sinceSeq=...                                             |-- Signs Standard Webhooks
    |-- Contiguous ACK via POST /consumers/pet/ack                                 |-- Tracks lastDeliveredSeq (HTTP 2xx)
    |-- Snapshot resync on CURSOR_EXPIRED                                          |-- 72h offline -> EXPIRATION_PENDING
    |-- Displays expiration_pending Owner alerts                                   |-- Exposed via Secure MCP Tunnel
    |-- FORBIDDEN: approve/cancel/pause/mutate                                              |
                                                                                            v
                                                                                   ChatGPT Work Chat [UNVERIFIED]
                                                                                     |-- Receives webhook wake-up
                                                                                     |-- Calls broker_task_state
```

---

## 2. Canonical Event Contract & Consumer ACK Trust Model

- **Required Event Fields:** `schemaVersion` (`1`), `seq` (`>= 1`, monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventType` (`task.created`, `task.approved`, `task.aborted`, `task.started`, `task.completed`, `task.failed`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `broker.paused`, `broker.resumed`, `subscription.expiration_pending`), `taskId`, `executionGen`, `timestamp`, `payload` (`<= 512` bytes minimal safe metadata; never tokens, secrets, full prompts, or raw logs).
- **Optional Fields:** `correlationId`, `causationId`, `severity`, `requiresOwnerAction` (`true` for `AWAITING_APPROVAL`, `INTERRUPTED`, `FAILED`, `subscription.expiration_pending`).
- **ACK Trust Model:** `POST /consumers/:id/ack` (`{ ackSeq, expectedPrevSeq? }`) is a **consumer assertion**, not proof of execution. Consumers must durably persist local side effects before ACKing, buffer out-of-order events until contiguous, and deduplicate replays by `eventId` / `seq <= localProcessedSeq`. `ackSeq <= lastAckedSeq` -> `200` (idempotent); `ackSeq > lastCommittedSeq` -> `409 INVALID_ACK_SEQ`; `expectedPrevSeq !== lastAckedSeq` -> `409 ACK_SEQUENCE_GAP`; `lastAckedSeq < oldestAvailableSeq - 1` -> `410 CURSOR_EXPIRED`.

---

## 3. Terminal-Event Retention, Prefix Pruning & Empty Consumer Policy

- **Core Retention Invariant:** An event may be pruned **only** when **every** entitled consumer (`ACTIVE`, `OFFLINE`, or `EXPIRATION_PENDING`) has cumulatively ACKed it (`e.seq <= minEntitledAckedSeq`).
- **Post-Owner-Authorization Pruning Behavior:**
  1. When Owner authorizes unpinning a specific subscription, Broker marks **only that subscription** as no longer entitled to pin events and writes its compact audit tombstone.
  2. Broker **does not** delete task records and **does not** immediately delete events.
  3. Broker recalculates `minEntitledAckedSeq` across all **remaining** entitled consumers (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`).
  4. If Governance Pet or any other entitled consumer has not ACKed an event, that event **must remain retained**.
  5. Eligible prefix events (`events[0].seq <= minEntitledAckedSeq`) are pruned prefix-only (`oldestAvailableSeq = popped.seq + 1`) when retention or quota conditions require it.
  6. If quota is exhausted and safe prefix pruning is impossible, Broker **fails closed with HTTP `429`** and cleans up `.tmp`.
- **Empty Entitled Consumer Set Policy:** When zero entitled consumers exist, events are eligible for normal prefix-only retention pruning (`age > 7 days` or `events.length > 500`, or quota pressure), and newly registered consumers receive an authoritative **snapshot baseline** (`snapshotSeq === lastCommittedSeq`) rather than unlimited historical replay.

---

## 4. Subscription Lifecycle & Owner-Authorized Expiration (72-Hour Rule)

`MAX_OFFLINE_DURATION = 72 hours` (`259,200,000 ms`).

| State / Transition | Trigger / Condition | Cursor Pins Events? | Replay Possible? | Snapshot Resync Required? | Owner Approval Required? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ACTIVE`** | Registered & operating normally | **Yes** | **Yes** (`sinceSeq`) | No | On initial ChatGPT `events/subscribe` |
| **`ACTIVE -> OFFLINE`** | Transient delivery failure, `MAX_RETRY_EXHAUSTION` (`8` retries), `410 Gone` delivery suspension, or liveness timeout | **Yes** (pins up to 72h) | **Yes** (on reconnect) | No | No |
| **`OFFLINE -> ACTIVE`** | Consumer reconnects / recovers within `72 hours` | **Yes** | **Yes** | No | No |
| **`OFFLINE -> EXPIRATION_PENDING`** | Offline duration reaches **`72 hours`** (or `410 Gone` awaiting Owner confirmation) | **Yes** (preserves all data; no auto-unpin) | **Yes** (until Owner unpins) | No (until unpinned) | Notifies Owner (`requiresOwnerAction: true`) |
| **`EXPIRATION_PENDING -> INACTIVE/EXPIRED`** | **Explicit Owner authorization** to unpin the specific subscription | **No** (releases pin for this sub only; writes tombstone) | **No** for pruned events | **Yes** on future re-registration | **YES (Mandatory)** |
| **`EXPIRED -> RE_REGISTERED`** | New subscription registration (`events/subscribe` / Pet re-register) | **Yes** (`lastAckedSeq = snapshotSeq`) | **Yes** for `> snapshotSeq` | **Yes** (mandatory snapshot baseline) | Yes for ChatGPT `events/subscribe`; No for Pet |

- **Owner Authorization Semantics:** Authorizing unpinning grants permission to stop preserving events **solely for that specific subscription**. It does **not** authorize deleting all events or task records.
- **No Automatic Unpinning:** HTTP `410 Gone`, `MAX_RETRY_EXHAUSTION`, `expiresAt`, or reaching `72 hours` offline **never** automatically unpin events; they suspend delivery / enter `EXPIRATION_PENDING` and await explicit Owner authorization. Other consumers (including Governance Pet) remain completely independent and unaffected.

---

## 5. Audit Tombstone Schema & Quota Impact

Upon Owner-authorized `EXPIRATION_PENDING -> INACTIVE/EXPIRED`, Broker records a compact audit tombstone inside `subscriptions.json` / `consumers.json`:

```json
{
  "subscriptionId": "sub-chatgpt-01",
  "consumerId": "chatgpt-work-1",
  "previousState": "EXPIRATION_PENDING",
  "lastAckedSeq": 42,
  "expirationPendingAt": "2026-12-06T12:00:00.000Z",
  "ownerAuthorizedAt": "2026-12-06T13:15:00.000Z",
  "authorizationReason": "owner_confirmed_work_chat_retired",
  "unpinnedAt": "2026-12-06T13:15:00.000Z"
}
```

- **Quota Impact:** Each tombstone is ~`250–350` bytes and counts inside `eventFoundationBytes = eventArrayBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (`512 KB`) within the shared `1,048,576 B` (`1 MB`) `state/` peak quota. No external audit service or additional storage budget is introduced.

---

## 6. Recovery, Snapshot Resync, Webhook & Phase 1 Invariants

- **`subscriptions.json` & `consumers.json` Recovery:** Leftover `.tmp` unlinked on start; missing `subscriptions.json` on non-empty state, corrupted JSON/schema, or cursor/subscription mismatch **fails closed** until explicit Owner recovery.
- **Snapshot Resync:** `CURSOR_EXPIRED` returns synchronous `{ snapshotSeq: lastCommittedSeq, paused, tasks }` (restoring current task state only, never pruned historical notifications). Validated `POST /consumers/:id/resync` rejects `409` on forward jump, stale snapshot, or rewind.
- **Webhook Delivery vs Processing:** HTTP `2xx` updates `lastDeliveredSeq` only; OpenAI MCP Events has no app-level `events/ack`. ChatGPT Work-chat MCP Events eligibility remains **UNVERIFIED**.
- **Preserved Invariants:** `tasks.json` envelope, Phase 1 8-state machine, Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, `<= 2 x 64 KB` logs, Pet strictly read-only (except own ACK/resync), and existing 6 stdio MCP tools.

---

## 7. Consistency Cross-Check & Remaining Owner Decisions

- **Cross-Check (`v1.5`):** `72h` offline -> `EXPIRATION_PENDING` (still pins) -> Owner authorization -> tombstone + unpin for that subscription only -> prefix pruning recalculates `minEntitledAckedSeq` across remaining entitled consumers -> Pet unacked events remain pinned -> quota exhaustion fails closed (`429`). Zero contradictions.
- **Remaining Unresolved Owner Decisions:**
  1. **ChatGPT Plan / Workspace Eligibility:** Owner confirmation of Work-chat MCP Events and write-tool eligibility (**UNVERIFIED**).
