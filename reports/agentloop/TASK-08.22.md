# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-03
- **Version:** `1.3` (Revised per `TASK-08.22c`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `669967195b976ddfdb8190548977e6dddf0aaf9d` (`TASK-08.22b` v1.2), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1` | `TASK-08.22a` | Incorporated binding Owner decisions (shared `1 MB` quota with `512 KB` event allocation, strictly read-only Pet, independent ChatGPT/Pet consumers) and technical corrections (contiguous ACK, `CURSOR_EXPIRED` + snapshot resync, single-envelope `tasks.json` persistence, webhook delivery vs processing ACK, durable `lastCommittedSeq`, `FAILED` preservation). |
| `1.2` | `TASK-08.22b` | Adopted prefix-only pruning; clarified consumer ACK trust model; added consumer/subscription recovery matrix; corrected shared quota accounting (no double-counting); tightened snapshot resync validation. |
| `1.3` | `TASK-08.22c` | Enforced **terminal-event retention safety** (events cannot be pruned solely because their task is terminal; requires cumulative ACK by all `ACTIVE` entitled consumers); added explicit **subscription lifecycle & transition table** (`ACTIVE`, `OFFLINE`, `INACTIVE`, `EXPIRED`, `RE_REGISTERED`); settled `tasks.json` filename; separated settled requirements from unresolved Owner decisions. |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Settled Architecture:** Persist `tasks` and contiguous `events` together in the existing authoritative `tasks.json` envelope (`schemaVersion: 2`) with **prefix-only pruning**, a durable `lastCommittedSeq` watermark, and **terminal-event retention safety** (no event is pruned until every `ACTIVE` entitled consumer has cumulatively ACKed it), while keeping independent consumer cursors (`consumers.json`) and webhook subscriptions (`subscriptions.json`) in separate files within the **shared `1,048,576`-byte (`1 MB`) `state/` quota** (`<= 524,288` bytes / `512 KB` allocated to Event Foundation).

---

## 1. Revised Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (v2 envelope: tasks + contiguous events + lastCommittedSeq)
                                                    |-- consumers.json (independent contiguous cursors/acks + lifecycle state)
                                                    |-- subscriptions.json (ChatGPT MCP Events webhooks + lifecycle state)
                                                    |-- logs/broker.log(.1) (<= 2 x 64 KB)
                                                    |   [All within shared 1,048,576 B state/ peak quota]
                                                    |
            +---------------------------------------+---------------------------------------+
            | (local authenticated HTTP, READ-ONLY)                                         | (outbound-only)
            v                                                                               v
  Governance Pet Controller [NEW]                                                MCP Events Dispatcher [NEW]
    |-- Polls GET /events?sinceSeq=...                                             |-- Signs Standard Webhooks
    |-- Contiguous ACK via POST /consumers/pet/ack                                 |-- Tracks lastDeliveredSeq (HTTP 2xx)
    |-- Snapshot resync on CURSOR_EXPIRED                                          |-- Exposed via Secure MCP Tunnel
    |-- Drives Activity Tray + Sprite state                                                 |
    |-- FORBIDDEN: approve/cancel/pause/mutate                                              v
                                                                                   ChatGPT Work Chat [UNVERIFIED]
                                                                                     |-- Receives webhook wake-up
                                                                                     |-- Calls broker_task_state
```

---

## 2. Canonical Event Contract

- **Required Fields:** `schemaVersion` (`1`), `seq` (`>= 1`, monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventType` (`task.created`, `task.approved`, `task.aborted`, `task.started`, `task.completed`, `task.failed`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `broker.paused`, `broker.resumed`), `taskId` (`string | null`), `executionGen` (`integer | null`), `timestamp` (ISO-8601 UTC), `payload` (`<= 512` bytes minimal safe metadata).
- **Optional Fields:** `correlationId` (`requestId`), `causationId`, `severity` (`info | success | warning | action_required | error`), `requiresOwnerAction` (`boolean` for `AWAITING_APPROVAL`, `INTERRUPTED`, `FAILED`).
- **Minimization Rule:** Never include Bearer tokens, `whsec_` secrets, full prompts, full result reports, or raw logs.

---

## 3. Consumer ACK Trust Model & Contiguous Cursor Contract

- **Consumer Assertion, Not Proof:** Broker validates ACK sequence progression (`ackSeq`, `expectedPrevSeq`), **not** whether the consumer actually processed the event. `expectedPrevSeq` guards against concurrent cursor races, not unverified local processing.
- **Durable Local Processing Before ACK:** Consumers must persist their local side effect (e.g., Pet Activity Tray state) **before** calling `POST /consumers/:id/ack`.
- **Idempotent Replay:** Consumers deduplicate by `eventId` / `seq <= localProcessedSeq`. On crash between local processing and ACK, Broker replays `[lastAckedSeq + 1 .. lastCommittedSeq]` at-least-once and the consumer safely ignores already-applied events.
- **Contiguous Cumulative ACK (`POST /consumers/:id/ack`):**
  - Request: `{ ackSeq, expectedPrevSeq? }`. Out-of-order events (e.g., `10` before `9`) are buffered locally until `9` is processed.
  - Validation: `ackSeq <= lastAckedSeq` -> idempotent `200`; `ackSeq > lastCommittedSeq` -> `409 INVALID_ACK_SEQ`; `expectedPrevSeq !== lastAckedSeq` -> `409 ACK_SEQUENCE_GAP`; `lastAckedSeq < oldestAvailableSeq - 1` -> `410 CURSOR_EXPIRED`.
- **Independence:** Pet and ChatGPT maintain separate cursors/states; neither advances the other.

---

## 4. Terminal-Event Retention Safety & Prefix-Only Pruning (P0)

### Core Retention Invariant
> **An event may be pruned ONLY when every `ACTIVE` (non-expired, non-inactive) consumer subscription entitled to receive that event has cumulatively ACKed it (`e.seq <= consumer.lastAckedSeq`).**

- **Terminal Task State ≠ Event Delivery or ACK:** A task transitioning to `COMPLETED`, `CANCELLED`, or `FAILED` does **not** make its event eligible for pruning. The event must remain retained in `tasks.json` while any `ACTIVE` entitled consumer has `lastAckedSeq < e.seq`.
- **Task-State Retention vs Event-Notification Retention:**
  - *Task-state retention* (`tasks` array): governed by Phase 1 FIFO/7-day terminal task retention, preserving all non-terminal tasks (`AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`).
  - *Event-notification retention* (`events` array): governed by prefix-only pruning and `minActiveAckedSeq = min(c.lastAckedSeq for all ACTIVE entitled consumers)` (including `OFFLINE` consumers within their permitted offline window).
- **Snapshot Resync ≠ Historical Notification Recovery:** Snapshot resync restores **current authoritative task state** (`snapshot.tasks` at `snapshotSeq`). It **must not** be treated as recovery of a historical transition notification that was already pruned.
- **When Expired/Inactive Subscriptions Release Events:** When a lagging subscription validly transitions to `EXPIRED` (or `INACTIVE` per policy), it is excluded from `minActiveAckedSeq`, making older events eligible for prefix-only pruning once all remaining `ACTIVE` entitled consumers have ACKed them.

### Prefix-Only Pruning & Replay Algorithm
1. **Prefix-Only (`events[0]`):** `events` always holds a contiguous range `[oldestAvailableSeq, lastCommittedSeq]` (or `[]` when `oldestAvailableSeq === lastCommittedSeq + 1`).
2. **Safe Pruning Condition:** Under normal retention (`age > 7 days` or `events.length > 500`) or quota pressure, Broker may pop `events[0]` **only if** `events[0].seq <= minActiveAckedSeq` (every `ACTIVE` entitled consumer has cumulatively ACKed it) **and** (under normal retention) it is not an unacknowledged unresolved-task event (`AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, `FAILED`). Advance `oldestAvailableSeq = popped.seq + 1`.
3. **Fail-Closed on Quota Exhaustion:** If `events[0].seq > minActiveAckedSeq` (an `ACTIVE` consumer has not ACKed `events[0]`), prefix-only pruning **stops** (never skipping `events[0]` and never silently dropping unacknowledged events). If the `512 KB` event sub-cap or `1 MB` peak quota is reached, Broker **fails closed with HTTP `429`** and cleans up `.tmp`.
4. **Sequence Durability & Gap Validation:** `lastCommittedSeq` is persisted in `tasks.json`, never reused, and startup fails closed if `lastCommittedSeq < max(events.seq)` or any internal gap `events[i].seq !== oldestAvailableSeq + i` exists.

---

## 5. Consumer Subscription Lifecycle (P1)

| State / Transition | Trigger / Condition | Cursor Pins Events? | Replay Possible? | Snapshot Resync Required? | Owner Approval Required? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ACTIVE`** | Registered & polling/delivering normally | **Yes** (included in `minActiveAckedSeq`) | **Yes** (`GET /events?sinceSeq=`) | No | On initial ChatGPT `events/subscribe` |
| **`OFFLINE`** (Temporarily Offline) | No poll/delivery within short liveness window, but within `MAX_OFFLINE_DURATION` | **Yes** (still pins retained events) | **Yes** (replays on reconnect) | No (unless later expired) | No |
| **`INACTIVE`** | Explicit `events/unsubscribe` / Pet disabled, OR `OFFLINE > MAX_OFFLINE_DURATION` *(see Owner Decision 1–2)* | **No** (excluded from `minActiveAckedSeq`) | Only if `lastAckedSeq >= oldestAvailableSeq - 1` | **Yes** on reactivation if `CURSOR_EXPIRED` | *Owner Decision 2* if timeout-driven |
| **`EXPIRED`** | Past `expiresAt`, `410 Gone` received, or `MAX_RETRY_EXHAUSTION` | **No** (releases pinned events for prefix pruning) | **No** for pruned events; old cursor cannot be restored past `oldestAvailableSeq` | **Yes** (upon re-registration) | For ChatGPT re-subscription |
| **`RE_REGISTERED`** | Consumer re-subscribes / Pet re-registers after `EXPIRED` | **Yes** (new baseline `lastAckedSeq = snapshotSeq`) | **Yes** for events `> snapshotSeq` | **Yes** (mandatory before `ACTIVE`) | Yes for ChatGPT `events/subscribe`; No for read-only Pet |

- **No Silent Abandoned-Pinning Without Bound:** To prevent a permanently abandoned consumer from pinning the `512 KB` event log forever, `OFFLINE` must transition to `INACTIVE`/`EXPIRED` after a bounded duration (`MAX_OFFLINE_DURATION`), whose exact value and automatic vs Owner-authorized transition rule are recorded in **Section 10 (Unresolved Owner Decisions)**.

---

## 6. Snapshot Resynchronization Protocol & Validation

1. **Atomic Snapshot:** `GET /events?sinceSeq=<C>` with `C < oldestAvailableSeq - 1` returns `CURSOR_EXPIRED` + synchronous `{ snapshotSeq: lastCommittedSeq, paused, tasks }` (restoring current task state only, not pruned historical notifications).
2. **Apply Before Resync:** Consumer applies `snapshot.tasks` locally **before** calling `POST /consumers/:id/resync` with `{ snapshotSeq }`.
3. **Validation:** Reject `409` if `!Number.isInteger(snapshotSeq)`, `snapshotSeq > lastCommittedSeq`, `snapshotSeq < oldestAvailableSeq - 1`, or `snapshotSeq < consumer.lastAckedSeq`.
4. **Crash Recovery:** Crash between local apply and `resync` leaves Broker `lastAckedSeq < oldestAvailableSeq - 1`; next poll receives `CURSOR_EXPIRED` again for idempotent re-resync.

---

## 7. Atomic Persistence, Recovery Matrix & Webhook Semantics

- **Authoritative Envelope (`tasks.json`):** Keeps `tasks.json` filename for Phase 1 compatibility (`{ schemaVersion: 2, paused, lastCommittedSeq, oldestAvailableSeq, tasks, events }`), committed via single `.tmp` + `fs.renameSync(tmp, tasksPath)` (process-crash consistent; **not** `fsync` power-loss durable).
- **Consumer/Subscription Recovery:** Leftover `.tmp` unlinked on start; corrupted `consumers.json` or `subscriptions.json` **fails closed** (`500`) until Owner recovery; missing `consumers.json` when `lastCommittedSeq > 0` reinitializes `{}` with no pre-advanced cursors (forcing `CURSOR_EXPIRED` -> snapshot resync).
- **Webhook Delivery vs Processing:** HTTP `2xx` updates `lastDeliveredSeq` (transport acceptance only). OpenAI MCP Events does **not** provide an application-level `events/ack` proving ChatGPT read the report or decided the next action; ChatGPT Work-chat MCP Events eligibility remains **UNVERIFIED**.

---

## 8. Shared Quota Accounting & Pet Read-Only Invariants

- **Total `state/` Hard Cap:** `currentStateDirBytes + incomingTmpBytes <= 1,048,576` bytes (`1 MB`) at persistence peak (including `logs/broker.log(.1) <= 2 x 64 KB`).
- **Event Foundation `512 KB` (`524,288 B`) Sub-Cap (No Double-Counting):**
  `eventFoundationBytes = eventArrayBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B`, where `eventArrayBytes = size(tasksJsonV2) - size(tasksJsonV2_with_empty_events)`.
- **Effect of Inactive/Expired Subscriptions:** `INACTIVE`/`EXPIRED` metadata in `consumers.json`/`subscriptions.json` still counts toward `eventFoundationBytes` until removed, but no longer pins `events` in `tasks.json`. Quota pressure is **never** solved by deleting unacknowledged events for `ACTIVE` consumers.
- **Pet Read-Only:** Permitted (`GET /events`, `GET /tasks`, `GET /tasks/:id`, `GET /health`, `POST /consumers/pet/ack`, `POST /consumers/pet/resync`); Forbidden (`approve`, `cancel`, `abort`, `pause`, `resume`, task/approval mutation).

---

## 9. Consistency Cross-Check (v1.3)

- **Retention vs Expiration:** Only `EXPIRED`/`INACTIVE` subscriptions stop pinning events; `ACTIVE` (and bounded `OFFLINE`) subscriptions always pin unacknowledged events even for terminal tasks.
- **Prefix Pruning vs Cumulative ACK:** `events[0]` is pruned only when `events[0].seq <= minActiveAckedSeq`, preserving a contiguous `[oldestAvailableSeq, lastCommittedSeq]` range.
- **Quota vs Fail-Closed:** If `events[0]` is unacknowledged by any `ACTIVE` consumer and quota is full, Broker fails closed (`429`) without dropping events or tasks.
- **Snapshot Resync vs Historical Recovery:** Snapshot resync restores current task state only and explicitly does not recover pruned notifications.
- **Pet Read-Only vs ACK:** Pet ACK updates `consumers.json["pet"]` only and never touches `tasks.json` or ChatGPT cursors.

---

## 10. Unresolved Owner Decisions (Separate from Settled Requirements)

1. **Maximum Offline Duration (`MAX_OFFLINE_DURATION`):** Exact bounded duration (e.g., `24h` or `72h`) before an `OFFLINE` consumer transitions to `INACTIVE`/`EXPIRED` so an abandoned consumer cannot pin `512 KB` indefinitely.
2. **Timeout Expiration Authority:** Whether `OFFLINE -> INACTIVE/EXPIRED` unpinning occurs automatically at `MAX_OFFLINE_DURATION` or requires explicit Owner authorization.
3. **ChatGPT Plan / Workspace Eligibility:** Owner confirmation of Work-chat MCP Events and write-tool eligibility (**UNVERIFIED**).
