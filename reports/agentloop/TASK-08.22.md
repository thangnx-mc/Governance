# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-03
- **Version:** `1.4` (Revised per `TASK-08.22d`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `b3afac4190f3465258815f878b7404423393a2f2` (`TASK-08.22c` v1.3), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1` | `TASK-08.22a` | Incorporated binding Owner decisions (shared `1 MB` quota with `512 KB` event allocation, strictly read-only Pet, independent ChatGPT/Pet consumers) and technical corrections (contiguous ACK, `CURSOR_EXPIRED` + snapshot resync, single-envelope `tasks.json` persistence, webhook delivery vs processing ACK, durable `lastCommittedSeq`, `FAILED` preservation). |
| `1.2` | `TASK-08.22b` | Adopted prefix-only pruning; clarified consumer ACK trust model; added consumer/subscription recovery matrix; corrected shared quota accounting (no double-counting); tightened snapshot resync validation. |
| `1.3` | `TASK-08.22c` | Enforced terminal-event retention safety (requires cumulative ACK by all `ACTIVE` entitled consumers); added explicit subscription lifecycle & transition table; settled `tasks.json` filename; separated unresolved Owner decisions. |
| `1.4` | `TASK-08.22d` | Added **empty `ACTIVE` consumer set policy** (normal prefix pruning + snapshot baseline for new consumers); added complete **`subscriptions.json` fail-closed recovery matrix**; tightened **`EXPIRED` transition safety** (`MAX_RETRY_EXHAUSTION` moves to `OFFLINE` pinning, never silently unpins on transient network failure). |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Settled Architecture:** Persist `tasks` and contiguous `events` together in the existing authoritative `tasks.json` envelope (`schemaVersion: 2`) with **prefix-only pruning**, a durable `lastCommittedSeq` watermark, and **terminal-event retention safety** (no event is pruned while any `ACTIVE` or bounded-`OFFLINE` entitled consumer has not cumulatively ACKed it), while keeping independent consumer cursors (`consumers.json`) and webhook subscriptions (`subscriptions.json`) in separate files within the **shared `1,048,576`-byte (`1 MB`) `state/` quota** (`<= 524,288` bytes / `512 KB` allocated to Event Foundation).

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

## 2. Canonical Event Contract & Consumer ACK Trust Model

- **Required Event Fields:** `schemaVersion` (`1`), `seq` (`>= 1`, monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventType` (`task.created`, `task.approved`, `task.aborted`, `task.started`, `task.completed`, `task.failed`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `broker.paused`, `broker.resumed`), `taskId`, `executionGen`, `timestamp`, `payload` (`<= 512` bytes minimal safe metadata; never tokens, secrets, full prompts, or raw logs).
- **Optional Fields:** `correlationId` (`requestId`), `causationId`, `severity`, `requiresOwnerAction` (`true` for `AWAITING_APPROVAL`, `INTERRUPTED`, `FAILED`).
- **ACK Trust Model:** `POST /consumers/:id/ack` (`{ ackSeq, expectedPrevSeq? }`) is a **consumer assertion**, not proof of execution. Consumers must persist local side effects before ACKing, buffer out-of-order events until contiguous, and deduplicate replays by `eventId` / `seq <= localProcessedSeq`. `ackSeq <= lastAckedSeq` -> idempotent `200`; `ackSeq > lastCommittedSeq` -> `409 INVALID_ACK_SEQ`; `expectedPrevSeq !== lastAckedSeq` -> `409 ACK_SEQUENCE_GAP`; `lastAckedSeq < oldestAvailableSeq - 1` -> `410 CURSOR_EXPIRED`.

---

## 3. Terminal-Event Retention, Prefix Pruning & Empty Consumer Policy

### Core Retention Invariant
> **An event may be pruned ONLY when every `ACTIVE` (and bounded-`OFFLINE`) entitled consumer subscription has cumulatively ACKed it (`e.seq <= consumer.lastAckedSeq`).**

- **Terminal Task State ≠ Event ACK:** `COMPLETED`, `CANCELLED`, or `FAILED` tasks do not make their events prunable while any `ACTIVE`/pinning consumer has `lastAckedSeq < e.seq`.
- **Prefix-Only Pruning (`events[0]`):** `events` always holds a contiguous range `[oldestAvailableSeq, lastCommittedSeq]` (or `[]` when `oldestAvailableSeq === lastCommittedSeq + 1`). When `events[0].seq <= minActiveAckedSeq` and retention/quota triggers pruning, pop `events[0]` and set `oldestAvailableSeq = popped.seq + 1`.
- **Fail-Closed on Quota Exhaustion:** If `events[0].seq > minActiveAckedSeq` and the `512 KB` event sub-cap or `1 MB` peak quota is reached, Broker **preserves** unacknowledged events and **fails closed with HTTP `429`**.

### Empty `ACTIVE` Consumer Set Policy
When **zero** `ACTIVE` (and zero `OFFLINE`-pinning) entitled consumers exist:
1. **Normal Prefix-Only Retention Pruning:** `minActiveAckedSeq` is vacuous (no consumer pins events). Events become eligible for normal prefix-only retention pruning (`age > 7 days` or `events.length > 500`, preserving unresolved-task events ahead of terminal-task events while headroom allows).
2. **Quota Pressure:** If `512 KB` event sub-cap or `1 MB` peak quota pressure occurs with zero pinning consumers, prefix-only pruning pops `events[0]` (`oldestAvailableSeq = popped.seq + 1`) to preserve the contiguous sequence invariant without requiring unlimited historical retention.
3. **New Consumer Registration:** A newly registered consumer **does not** receive historical replay from `seq = 1`. It receives an **authoritative snapshot baseline** (`snapshotSeq === lastCommittedSeq`, `snapshot.tasks`), sets its initial cursor `lastAckedSeq = snapshotSeq`, and consumes only events `seq > snapshotSeq`.

---

## 4. Subscription Lifecycle & `EXPIRED` Transition Safety

| State | Trigger / Condition | Cursor Pins Events? | Replay Possible? | Snapshot Resync Required? | Owner Approval Required? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ACTIVE`** | Registered & operating normally | **Yes** | **Yes** (`sinceSeq`) | No | On initial ChatGPT `events/subscribe` |
| **`OFFLINE`** | Transient network error, `MAX_RETRY_EXHAUSTION` (`8` retries), or liveness miss within `MAX_OFFLINE_DURATION` | **Yes** (still pins retained events) | **Yes** (on reconnect) | No (unless later expired) | No |
| **`INACTIVE`** | Explicit `events/unsubscribe` / Pet disabled, OR `OFFLINE > MAX_OFFLINE_DURATION` *(Owner Decision 1–2)* | **No** (excluded from `minActiveAckedSeq`) | Only if `>= oldestAvailableSeq - 1` | **Yes** on reactivation if `CURSOR_EXPIRED` | *Owner Decision 2* if timeout-driven |
| **`EXPIRED`** | Explicit contract `expiresAt` elapsed, `410 Gone` *(see below)*, or Owner-authorized expiry | **No** (releases pinned events) | **No** for pruned events | **Yes** (upon re-registration) | Yes for ChatGPT re-subscription |
| **`RE_REGISTERED`** | Explicit re-registration after `EXPIRED` | **Yes** (`lastAckedSeq = snapshotSeq`) | **Yes** for `> snapshotSeq` | **Yes** (mandatory before `ACTIVE`) | Yes for ChatGPT `events/subscribe`; No for Pet |

### `EXPIRED` Transition Safety Rules
- **`expiresAt`:** Explicit contract TTL timestamp established at subscription creation; reaching `expiresAt` is a deterministic contract expiration, not a transient failure.
- **HTTP `410 Gone`:** Signals permanent remote endpoint removal; **immediately halts webhook retries** (`DELIVERY_GONE`). Whether `410` automatically unpins events or awaits Owner confirmation follows the Owner's expiration-authority policy (Owner Decision 2).
- **`MAX_RETRY_EXHAUSTION` & Network Failures:** Transient `5xx`, timeouts, or reaching `MAX_RETRY_EXHAUSTION` (`8` retries) **never** automatically mark a subscription `EXPIRED`, **never** unpin retained events, and **never** imply ChatGPT processed the event. Instead, the subscription transitions to **`OFFLINE` (Delivery Paused)** while continuing to pin events within `MAX_OFFLINE_DURATION`.

---

## 5. `subscriptions.json` & `consumers.json` Recovery Matrix

| Artifact / Condition | Required Behavior |
| :--- | :--- |
| Leftover `.subscriptions.*.tmp` / `.consumers.*.tmp` | Unlink/ignore on startup; committed `.json` remains authoritative. |
| Crash during `subscriptions.json` / `consumers.json` `persist()` | Atomic `.tmp` + `renameSync` leaves prior `.json` intact; `.tmp` cleaned on restart. |
| Missing `subscriptions.json` on clean start (`lastCommittedSeq === 0`, `events.length === 0`, no ChatGPT consumer in `consumers.json`) | Safe reinitialization to `{}`. |
| Missing `subscriptions.json` when `lastCommittedSeq > 0`, `events.length > 0`, or ChatGPT cursor exists in `consumers.json` | **Fail closed** on startup (halt event pruning & webhook dispatch) until explicit Owner recovery; **never** silently recreate `{}` and release pinned events. |
| Corrupted `subscriptions.json` or `consumers.json` (invalid JSON / schema) | **Fail closed** on startup (`500` / halt pruning & dispatch) until explicit Owner recovery. |
| Inconsistency between `subscriptions.json` and `consumers.json` (e.g., orphaned cursor or missing cursor for active subscription) | **Fail closed** on startup (halt pruning & dispatch) until explicit Owner reconciliation. |
| **Owner Recovery Requirements** | Owner must either (a) restore valid `subscriptions.json`/`consumers.json` from backup, (b) re-register the subscription, or (c) issue an explicit Owner-authorized reset acknowledging unpinned event pruning. |

---

## 6. Snapshot Resync, Webhook Lifecycle, Shared Quota & Invariants

- **Snapshot Resync:** `CURSOR_EXPIRED` returns synchronous `{ snapshotSeq: lastCommittedSeq, paused, tasks }`. Restores current task state only (never pruned historical notifications). Consumer applies locally before `POST /consumers/:id/resync` (`409` on forward jump, stale snapshot, or rewind).
- **Webhook Delivery vs Processing:** HTTP `2xx` updates `lastDeliveredSeq` only; OpenAI MCP Events has no app-level `events/ack` proving ChatGPT read the report. ChatGPT Work-chat MCP Events eligibility remains **UNVERIFIED**.
- **Shared Quota (`1,048,576 B`):** `eventFoundationBytes = eventArrayBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (`512 KB`) within `currentStateDirBytes + incomingTmpBytes <= 1,048,576 B` (`1 MB`) peak, with `logs <= 2 x 64 KB`.
- **Preserved Invariants:** `tasks.json` authoritative envelope, Phase 1 8-state machine, Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, Pet strictly read-only (except its own ACK/resync), and existing 6 stdio MCP tools. No implementation, tests, or configs were modified.

---

## 7. Unresolved Owner Decisions

1. **Maximum Offline Duration (`MAX_OFFLINE_DURATION`):** Exact bounded duration before an `OFFLINE` consumer transitions to `INACTIVE`/`EXPIRED` so an abandoned consumer cannot pin `512 KB` indefinitely.
2. **Expiration Authority:** Whether unpinning on `OFFLINE > MAX_OFFLINE_DURATION` (or `410 Gone`) is automatic or requires explicit Owner authorization.
3. **ChatGPT Plan / Workspace Eligibility:** Owner confirmation of Work-chat MCP Events and write-tool eligibility (**UNVERIFIED**).
