# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-04
- **Version:** `1.7` (Revised per `TASK-08.22g`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `d351fc790032125dcc80ee0cb1ef1710e223ff30` (`TASK-08.22f` v1.6), Phase 1 Broker in `C:\PROJECT\broker-test`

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
| `1.6` | `TASK-08.22f` | Protected unresolved Owner-attention events even when entitled consumer set is empty; designated `subscriptions.json` as sole authoritative tombstone store; clarified HTTP `410 Gone` -> `EXPIRATION_PENDING`. |
| `1.7` | `TASK-08.22g` | Hardened Owner-attention identity to **`(taskId, executionGen)`** via bounded `ownerAttention` records in `tasks.json` v2; extended `ownerAttention` to **non-task events** (`subscription.expiration_pending`, `requiresOwnerAction: true`) keyed by `eventId`; specified **Owner-authenticated, generation-fenced `POST /tasks/:id/ack-failure`** with atomic audit record. |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Settled Architecture:** Persist `tasks`, contiguous `events`, and bounded `ownerAttention` records together in `tasks.json` (`schemaVersion: 2`) with **prefix-only pruning**, a durable `lastCommittedSeq` watermark, **generation-scoped `(taskId, executionGen)` and `eventId`-keyed Owner-attention protection**, **terminal-event retention safety**, and **Owner-authorized subscription expiration** (`72h` offline or HTTP `410 Gone` -> `EXPIRATION_PENDING` -> Owner-authorized `INACTIVE/EXPIRED` + authoritative audit tombstone in `subscriptions.json`), all within the **shared `1,048,576`-byte (`1 MB`) `state/` quota** (`<= 524,288` bytes / `512 KB` Event Foundation allocation).

---

## 1. Revised Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (v2 envelope: tasks + events + ownerAttention + lastCommittedSeq)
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
    |-- FORBIDDEN: approve/cancel/pause/ack-failure                                         |
                                                                                            v
                                                                                   ChatGPT Work Chat [UNVERIFIED]
                                                                                     |-- Receives webhook wake-up
                                                                                     |-- Calls broker_task_state
```

---

## 2. Canonical Event Contract & Consumer ACK Trust Model

- **Required Event Fields:** `schemaVersion` (`1`), `seq` (`>= 1`, monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventType` (`task.created`, `task.approved`, `task.aborted`, `task.started`, `task.completed`, `task.failed`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `task.failure_acknowledged`, `broker.paused`, `broker.resumed`, `subscription.expiration_pending`), `taskId`, `executionGen`, `timestamp`, `payload` (`<= 512` bytes minimal safe metadata; never tokens, secrets, full prompts, or raw logs).
- **Optional Fields:** `correlationId`, `causationId`, `severity`, `requiresOwnerAction` (`true` for `AWAITING_APPROVAL`, `INTERRUPTED`, `FAILED`, `subscription.expiration_pending`).
- **ACK Trust Model:** `POST /consumers/:id/ack` is a **consumer assertion**, not proof of execution. Consumer ACK, Pet ACK, and webhook HTTP `2xx` **never** resolve Owner attention or substitute for Owner authorization.

---

## 3. Generation-Scoped & Non-Task Owner Attention (Decisions A & B)

### Bounded `ownerAttention` Record (Inside `tasks.json` v2)
To prevent newer generations or missing task associations from masking unresolved Owner attention, `tasks.json` v2 stores a bounded `ownerAttention` array committed atomically alongside `tasks` and `events`:
```json
{
  "attentionId": "att-42-abcd1234",
  "kind": "task",
  "eventId": "evt-42-1234abcd",
  "seq": 42,
  "taskId": "tsk-001",
  "executionGen": 1,
  "stateAtEmit": "INTERRUPTED",
  "resolvedAt": null,
  "resolvedBy": null,
  "resolutionReason": null
}
```
*(For non-task events such as `subscription.expiration_pending`, `kind: "event"`, `taskId: null`, `executionGen: null`, keyed by `eventId` and referencing `subscriptionId`.)*

### Resolution Semantics (Preserving Phase 1 8-State Machine)
- **Exact `(taskId, executionGen)` Binding:** An event from `(taskId, gen=1)` is **never** resolved merely because `(taskId, gen=2)` completed. If a task is retried or recreated, prior unresolved `(taskId, oldGen)` entries remain pinned until explicitly resolved for that exact generation.
- **Task-Associated States:**
  - `AWAITING_APPROVAL` (`gen=0`): Opened on `task.created`; resolved for `(taskId, 0)` when Owner calls `approveTask` or `abortTask`.
  - `RUNNING` (`gen=N`): Opened on `task.started`; resolved for `(taskId, N)` when `(taskId, N)` completes (`COMPLETED`) or cancels (`CANCELLED`), or superseded into `INTERRUPTED` attention for `(taskId, N)`.
  - `CANCELLING` (`gen=N`): Opened on `task.cancel_requested`; resolved for `(taskId, N)` on `confirmCancel` (`CANCELLED`).
  - `INTERRUPTED` (`gen=N`): Opened on `task.interrupted` (`gen=N`); resolved for `(taskId, N)` only when Owner acts on that generation (`approveTask` or `abortTask`).
  - `FAILED` (`gen=N`): Opened on `task.failed` / `abortTask -> FAILED`; resolved for `(taskId, N)` **only** via Owner-authenticated `POST /tasks/:id/ack-failure` with exact `executionGen: N`.
- **Non-Task Events (`kind: "event"`, e.g. `subscription.expiration_pending`, `requiresOwnerAction: true`):** Keyed by `eventId`, survives restart, and is resolved **only** by an authorized Owner action (e.g., Owner-authorized subscription unpinning or explicit Owner dismissal). Consumer ACK never resolves it.

### Prefix-Only Pruning & Cleanup
- `isUnresolvedOwnerAttention(e)` returns `true` if any `ownerAttention` entry matching `e.eventId` (or `(e.taskId, e.executionGen)` when `e.taskId !== null`) has `resolvedAt === null`.
- `pruneEvents()` pops `events[0]` **only** when `events[0].seq <= minEntitledAckedSeq` (or empty entitled set) **AND** `!isUnresolvedOwnerAttention(events[0])`.
- Resolved `ownerAttention` entries whose corresponding `events[0]` has been prefix-pruned are cleaned up together with `events[0]` (audit tombstones for subscriptions remain in `subscriptions.json`), preserving prefix-only pruning and replay invariants. On quota exhaustion while `events[0]` is blocked, Broker **fails closed with HTTP `429`**.

---

## 4. Secure `POST /tasks/:id/ack-failure` Endpoint (Decision C)

- **Owner-Only Authentication & Authorization:** Derived server-side from an Owner-privileged credential (e.g., `BROKER_OWNER_TOKEN` -> `ownerActorId`), **never** from a caller-supplied `owner=true` flag or request body principal. Worker/Agent (`broker-mcp.js`) and read-only Pet tokens must **not** be authorized for `ack-failure`.
- **Exact `(taskId, executionGen)` Fencing:** Requires `{ executionGen: <integer>, reason?: <string> }`. Rejects stale or mismatched generations (`N` never acknowledges `N+1`). Consumer ACK, Pet ACK, and webhook HTTP `2xx` never substitute.
- **Atomic Persistence & Audit Record (Inside `tasks.json` v2):** Atomically updates the `(taskId, executionGen)` `ownerAttention` record (`resolvedAt`, `resolvedBy: ownerActorId`, `resolutionReason`), records the non-secret audit fields (`{ taskId, executionGen, ownerActorId, acknowledgedAt, reason }`), and emits `task.failure_acknowledged` in a single `.tmp` + `fs.renameSync` commit.
- **Idempotency & Error Matrix:**
  - Duplicate call for already-acknowledged `(taskId, executionGen)` -> idempotent `200 { ok: true, duplicate: true, task, audit }`.
  - `401 Unauthorized` (missing/invalid token); `403 Forbidden` (non-Owner token or bad Host/Origin); `404 Not Found` (unknown `taskId`); `409 Conflict` (`task.state !== 'FAILED'` or stale/mismatched `executionGen`); `429 Too Many Requests` (`512 KB` Event Foundation sub-cap or `1 MB` `state/` peak quota exceeded).

---

## 5. Subscription Lifecycle, Tombstones & Quota Accounting

- **Subscription Lifecycle (`MAX_OFFLINE_DURATION = 72h`):** `ACTIVE -> OFFLINE` (transient failure / `MAX_RETRY_EXHAUSTION = 8`), `OFFLINE -> ACTIVE` (`< 72h`), `OFFLINE -> EXPIRATION_PENDING` (`72h`), `ACTIVE/OFFLINE -> EXPIRATION_PENDING` immediately on HTTP `410 Gone` (pins events, never auto-unpins even past `72h`), `EXPIRATION_PENDING -> INACTIVE/EXPIRED` (Owner authorization only), `EXPIRED -> RE_REGISTERED` (mandatory snapshot baseline).
- **Authoritative Tombstones:** Stored solely in `subscriptions.json` (`subscriptionId`, `consumerId`, `previousState`, `lastAckedSeq`, `expirationPendingAt`, `ownerAuthorizedAt`, `authorizationReason`, `unpinnedAt`); fail closed on missing/corrupt/ambiguous state.
- **Quota Accounting (`1,048,576 B` Total / `524,288 B` Event Sub-Cap):**
  `eventFoundationBytes = eventAndAttentionArrayBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (each `ownerAttention` entry is ~`200` bytes; each tombstone ~`250–350` bytes), within `currentStateDirBytes + incomingTmpBytes <= 1,048,576 B` at persistence peak and `logs <= 2 x 64 KB`.

---

## 6. Preserved Invariants, Consistency Cross-Check & Unresolved Decisions

- **Preserved Invariants:** `tasks.json` authoritative envelope, monotonic `lastCommittedSeq`, prefix-only pruning, independent Pet/ChatGPT cursors, Pet strictly read-only (except own ACK/resync), Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, Phase 1 8-state machine, and existing 6 stdio MCP tools.
- **Cross-Check (`v1.7`):** `(taskId, gen=1)` `INTERRUPTED` stays pinned even if `gen=2` completes; `subscription.expiration_pending` stays pinned by `eventId` until Owner unpins; `POST /tasks/:id/ack-failure` requires server-verified Owner auth + exact `(taskId, executionGen)` and commits atomically inside `tasks.json`; zero contradictions.
- **Remaining Unresolved Owner Decisions:**
  1. **ChatGPT Plan / Workspace Eligibility:** Owner confirmation of Work-chat MCP Events and write-tool eligibility (**UNVERIFIED**).
