# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-04
- **Version:** `1.6` (Revised per `TASK-08.22f`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `70eb84bd112f9620ddb71a56594152925e63678b` (`TASK-08.22e` v1.5), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1` | `TASK-08.22a` | Incorporated shared `1 MB` quota (`512 KB` event allocation), strictly read-only Pet, independent ChatGPT/Pet consumers, contiguous ACK, `CURSOR_EXPIRED` + snapshot resync, single-envelope `tasks.json`, webhook delivery vs processing ACK, durable `lastCommittedSeq`, `FAILED` preservation. |
| `1.2` | `TASK-08.22b` | Adopted prefix-only pruning; clarified consumer ACK trust model; added consumer/subscription recovery matrix; corrected shared quota accounting; tightened snapshot resync validation. |
| `1.3` | `TASK-08.22c` | Enforced terminal-event retention safety; added explicit subscription lifecycle & transition table; settled `tasks.json` filename. |
| `1.4` | `TASK-08.22d` | Added empty `ACTIVE` consumer set policy; added complete `subscriptions.json` fail-closed recovery matrix; tightened `EXPIRED` transition safety. |
| `1.5` | `TASK-08.22e` | Settled `MAX_OFFLINE_DURATION = 72 hours`; added `EXPIRATION_PENDING` with mandatory Owner-authorized unpinning; defined audit tombstone schema within `512 KB` budget. |
| `1.6` | `TASK-08.22f` | Protected **unresolved Owner-attention events** even when the entitled consumer set is empty; designated **`subscriptions.json`** as the single authoritative storage location for audit tombstones with write-order/recovery rules; clarified **HTTP `410 Gone`** transitions immediately to `EXPIRATION_PENDING` (never auto-unpinning even after 72h). |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Settled Architecture:** Persist `tasks` and contiguous `events` together in `tasks.json` (`schemaVersion: 2`) with **prefix-only pruning**, a durable `lastCommittedSeq` watermark, **unresolved Owner-attention event protection** (even when no entitled consumers exist), **terminal-event retention safety**, and **Owner-authorized subscription expiration** (`72h` offline or HTTP `410 Gone` -> `EXPIRATION_PENDING` -> Owner-authorized `INACTIVE/EXPIRED` + authoritative audit tombstone in `subscriptions.json`), all within the **shared `1,048,576`-byte (`1 MB`) `state/` quota** (`<= 524,288` bytes / `512 KB` Event Foundation allocation).

---

## 1. Revised Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (v2 envelope: tasks + contiguous events + lastCommittedSeq)
                                                    |-- consumers.json (independent contiguous cursors/acks + lifecycle state)
                                                    |-- subscriptions.json (AUTHORITATIVE webhooks + audit tombstones)
                                                    |-- logs/broker.log(.1) (<= 2 x 64 KB)
                                                    |   [All within shared 1,048,576 B state/ peak quota]
                                                    |
            +---------------------------------------+---------------------------------------+
            | (local authenticated HTTP, READ-ONLY)                                         | (outbound-only)
            v                                                                               v
  Governance Pet Controller [NEW]                                                MCP Events Dispatcher [NEW]
    |-- Polls GET /events?sinceSeq=...                                             |-- Signs Standard Webhooks
    |-- Contiguous ACK via POST /consumers/pet/ack                                 |-- 410 Gone -> EXPIRATION_PENDING
    |-- Snapshot resync on CURSOR_EXPIRED                                          |-- 5xx/retry-exhausted -> OFFLINE (72h)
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

## 3. Unresolved Owner-Attention Protection, Prefix Pruning & Empty Consumers (Decision A)

### Protecting Unresolved Owner-Attention Events
- **Task-State Persistence vs Event-Notification Retention:** `tasks` retains authoritative task state; `events` retains notification history. Snapshot resync restores current task state only and **never** recovers pruned historical notifications.
- **Unresolved Owner-Attention Predicate (`isUnresolvedOwnerAttention(e)`):** An event `e` is unresolved for Owner attention if its associated task `t` in `tasks.json` is in:
  - `AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, or `INTERRUPTED` (automatically resolved when `t` transitions to `COMPLETED`, `CANCELLED`, or resolved `FAILED`); **OR**
  - `FAILED` with `t.ownerAttentionResolvedAt == null` (resolved when Owner explicitly acknowledges/reviews the failure via `POST /tasks/:id/ack-failure` or aborts/re-creates).
  - *(Bounded metadata cost: one optional ISO timestamp `ownerAttentionResolvedAt` on `FAILED` tasks inside `tasks.json`, ~30 bytes per failed task, within the existing `8 KB` task limit and `1 MB` `state/` peak quota.)*

### Prefix-Only Pruning & Empty Consumer Policy
1. **Prefix-Only (`events[0]`):** `events` always holds a contiguous range `[oldestAvailableSeq, lastCommittedSeq]` (or `[]` when `oldestAvailableSeq === lastCommittedSeq + 1`).
2. **Dual Pruning Gate:** `events[0]` may be popped (`oldestAvailableSeq = popped.seq + 1`) **only if BOTH**:
   - **Consumer Pin Check:** `events[0].seq <= minEntitledAckedSeq` across all entitled consumers (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`), or the entitled consumer set is empty; **AND**
   - **Owner-Attention Check:** `!isUnresolvedOwnerAttention(events[0])`.
3. **Empty Entitled Consumer Set:** When zero entitled consumers exist, resolved events (`COMPLETED`, `CANCELLED`, or Owner-resolved `FAILED`) become eligible for normal prefix-only retention pruning (`age > 7 days` or `events.length > 500` or quota pressure). Unresolved Owner-attention events (`AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, unresolved `FAILED`) **remain pinned** and cannot be pruned even when the entitled consumer set is empty. Newly registered consumers receive an authoritative **snapshot baseline** (`snapshotSeq === lastCommittedSeq`) rather than unlimited historical replay.
4. **Fail-Closed on Quota Exhaustion:** If `events[0]` is blocked by either an unacked entitled consumer or `isUnresolvedOwnerAttention(events[0])`, prefix-only pruning **stops** (never skipping `events[0]` and never silently discarding unresolved events). On quota exhaustion (`> 512 KB` event sub-cap or `> 1 MB` peak), Broker **fails closed with HTTP `429`** and cleans up `.tmp`.

---

## 4. Subscription Lifecycle & HTTP `410 Gone` Policy (Decision C)

`MAX_OFFLINE_DURATION = 72 hours` (`259,200,000 ms`).

| State / Transition | Trigger / Condition | Cursor Pins Events? | Replay Possible? | Snapshot Resync Required? | Owner Approval Required? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ACTIVE`** | Registered & operating normally | **Yes** | **Yes** (`sinceSeq`) | No | On initial ChatGPT `events/subscribe` |
| **`ACTIVE -> OFFLINE`** | Transient network failure, `MAX_RETRY_EXHAUSTION` (`8` retries), or liveness timeout | **Yes** (pins up to 72h) | **Yes** (on reconnect) | No | No |
| **`OFFLINE -> ACTIVE`** | Consumer reconnects / recovers within `72 hours` | **Yes** | **Yes** | No | No |
| **`OFFLINE -> EXPIRATION_PENDING`** | Offline duration reaches **`72 hours`** | **Yes** (preserves all data; no auto-unpin) | **Yes** (until Owner unpins) | No (until unpinned) | Notifies Owner (`requiresOwnerAction: true`) |
| **`ACTIVE / OFFLINE -> EXPIRATION_PENDING` (HTTP `410 Gone`)** | Remote callback returns **HTTP `410 Gone`** | **Yes** (immediately suspends delivery; continues pinning; never auto-unpins even after 72h) | **Yes** (until Owner unpins) | No (until unpinned) | Notifies Owner (`requiresOwnerAction: true`) |
| **`EXPIRATION_PENDING -> INACTIVE/EXPIRED`** | **Explicit Owner authorization** to unpin the specific subscription | **No** (releases pin for this sub only; writes tombstone) | **No** for pruned events | **Yes** on future re-registration | **YES (Mandatory)** |
| **`EXPIRED -> RE_REGISTERED`** | New subscription registration (`events/subscribe` / Pet re-register) | **Yes** (`lastAckedSeq = snapshotSeq`) | **Yes** for `> snapshotSeq` | **Yes** (mandatory snapshot baseline) | Yes for ChatGPT `events/subscribe`; No for Pet |

- **Owner Authorization Semantics:** Authorizing unpinning grants permission to stop preserving events **solely for that specific subscription**. It does **not** authorize deleting all events or task records. Other consumers (including Governance Pet) remain unaffected.

---

## 5. Authoritative Tombstone Storage & Recovery (Decision B)

- **Single Source of Truth:** **`subscriptions.json`** is the **sole authoritative storage location** for subscription audit tombstones (`tombstones` array). `consumers.json` stores independent consumer cursors and may hold at most a non-authoritative `subscriptionId` reference.
- **Tombstone Fields:** `subscriptionId`, `consumerId`, `previousState`, `lastAckedSeq`, `expirationPendingAt`, `ownerAuthorizedAt`, `authorizationReason`, `unpinnedAt` (~`250–350` bytes each).
- **Write Ordering & Failure Behavior:**
  1. Validate Owner authorization and shared quota (`eventFoundationBytes <= 512 KB`, peak `<= 1 MB`).
  2. Atomically persist `subscriptions.json` (updated subscription `INACTIVE/EXPIRED` + compact tombstone) via `.subscriptions.<pid>.<rand>.tmp` + `fs.renameSync`.
  3. Only after `subscriptions.json` commits, update `consumers.json` if needed. If `consumers.json` write fails, `subscriptions.json` remains authoritative.
- **Startup Recovery:**
  - Never silently recreate or discard a valid tombstone in `subscriptions.json`.
  - If `subscriptions.json` holds a valid tombstone for `consumerId` while `consumers.json` is stale (e.g., still marks `consumerId` active), `subscriptions.json` is authoritative for unpinning if unambiguous; if `subscriptions.json` is missing on non-empty state, corrupted, has invalid tombstone fields, or conflicts with an active subscription sharing the same `subscriptionId`, Broker **fails closed** until explicit Owner recovery.

---

## 6. Shared Quota Accounting, Snapshot Resync & Preserved Invariants

- **Quota (`1,048,576 B` Total / `524,288 B` Event Sub-Cap):** `eventFoundationBytes = eventArrayBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (including tombstones), within `currentStateDirBytes + incomingTmpBytes <= 1,048,576 B` at persistence peak, and `logs <= 2 x 64 KB`.
- **Snapshot Resync & Webhook Semantics:** `CURSOR_EXPIRED` returns synchronous `{ snapshotSeq: lastCommittedSeq, paused, tasks }` (current state only). HTTP `2xx` updates `lastDeliveredSeq` only (no app-level `events/ack`). ChatGPT Work-chat MCP Events eligibility remains **UNVERIFIED**.
- **Preserved Invariants:** `tasks.json` authoritative envelope, monotonic `lastCommittedSeq`, prefix-only pruning, independent Pet/ChatGPT cursors, Pet strictly read-only (except own ACK/resync), Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, Phase 1 8-state machine, and existing 6 stdio MCP tools.

---

## 7. Consistency Cross-Check & Remaining Owner Decisions

- **Cross-Check (`v1.6`):** Empty consumer set + unresolved Owner-attention event -> pinned by `isUnresolvedOwnerAttention`, `429` on quota exhaustion; HTTP `410 Gone` -> immediately `EXPIRATION_PENDING` (pins until explicit Owner authorization, even past 72h); `subscriptions.json` is sole tombstone source of truth; zero contradictions.
- **Remaining Unresolved Owner Decisions:**
  1. **ChatGPT Plan / Workspace Eligibility:** Owner confirmation of Work-chat MCP Events and write-tool eligibility (**UNVERIFIED**).
