# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-03
- **Version:** `1.2` (Revised per `TASK-08.22b`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). No Broker source code, tests, or configurations were modified.
- **Baseline:** `62ab3a1b1bb39433f1d44e86ca5bfb9b96d81c5d` (`TASK-08.22a` v1.1), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1` | `TASK-08.22a` | Incorporated binding Owner decisions (shared `1 MB` quota with `512 KB` event allocation, strictly read-only Pet, independent ChatGPT/Pet consumers) and technical corrections (contiguous cumulative ACK, `CURSOR_EXPIRED` + snapshot resync, single-envelope atomic Task+Event persistence, webhook delivery vs processing ACK distinction, durable `lastCommittedSeq`, and `FAILED` event preservation). |
| `1.2` | `TASK-08.22b` | Resolved selective pruning vs internal gap conflict by adopting **prefix-only pruning**; clarified **consumer ACK trust model** (assertion vs proof); added **consumer/subscription recovery matrix**; corrected **shared quota accounting** with numerical example (no double-counting); tightened **snapshot resync validation**. |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Recommendation:** Persist `tasks` and `events` together in a **single authoritative state envelope** (`tasks.json` v2) with **prefix-only pruning** and a durable `lastCommittedSeq` watermark, while keeping independent consumer cursors (`consumers.json`) and webhook subscriptions (`subscriptions.json`) in separate files within the **existing shared `1 MB` `state/` quota** (`<= 512 KB` allocated to Event Foundation).

---

## 1. Revised Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (v2 single envelope: tasks + contiguous events + lastCommittedSeq)
                                                    |-- consumers.json (independent contiguous cursors/acks)
                                                    |-- subscriptions.json (ChatGPT MCP Events webhooks)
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

### Required Fields
| Field | Type | Description |
| :--- | :--- | :--- |
| `schemaVersion` | `integer` (`1`) | Event schema version. |
| `seq` | `integer` (`>= 1`) | Strictly monotonic, contiguous sequence number from durable `lastCommittedSeq`. |
| `eventId` | `string` | Globally unique stable ID (`evt-<seq>-<8hex>`), preserved across retries/replays. |
| `eventType` | `string` | `task.created`, `task.approved`, `task.aborted`, `task.started`, `task.completed`, `task.failed`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `broker.paused`, `broker.resumed`. |
| `taskId` | `string \| null` | Authoritative task ID (`null` for broker-level events). |
| `executionGen` | `integer \| null` | Task `executionGen` at commit (`null` for broker-level events). |
| `timestamp` | `string` (ISO-8601) | UTC timestamp of atomic commit. |
| `payload` | `object` | Minimal safe metadata (`{ state, previousState, interruptedReason, safeSummary }`, capped `<= 512` bytes). |

### Optional Fields
| Field | Type | Description |
| :--- | :--- | :--- |
| `correlationId` | `string \| null` | Originating `task.requestId`. |
| `causationId` | `string \| null` | Prior event/action identifier. |
| `severity` | `string` | `info \| success \| warning \| action_required \| error` (UI hint only). |
| `requiresOwnerAction` | `boolean` | `true` for `AWAITING_APPROVAL`, `INTERRUPTED`, `FAILED` intervention cues. |

**Minimization Rule:** Events must **never** contain Bearer tokens, `whsec_` secrets, full prompts, full result reports, or raw logs.

---

## 3. Consumer ACK Trust Model & Contiguous Cursor Contract

### ACK Trust Model
- **Consumer Assertion, Not Proof:** Broker validates ACK sequence progression (`ackSeq`, `expectedPrevSeq`), **not** whether the consumer actually processed the event. `expectedPrevSeq` prevents concurrent/stale cursor races, not unverified local processing.
- **Durable Local Processing Before ACK:** Consumers must durably persist their own local side effect (e.g., Pet Activity Tray state) **before** calling `POST /consumers/:id/ack`.
- **Consumer-Side Idempotency:** Consumers must deduplicate by `eventId` / `seq <= localProcessedSeq`.
- **Crash Between Local Processing and ACK:** On restart, `lastAckedSeq` on Broker reflects the prior ACK; Broker replays `[lastAckedSeq + 1 .. highWatermarkSeq]` at-least-once, and the consumer safely ignores already-applied events without duplicate notifications or side effects.
- **Independence:** Pet (`consumers.json["pet"]`) and ChatGPT (`subscriptions.json`) maintain completely separate progress; neither advances the other.

### Contiguous Cumulative ACK Rules (`POST /consumers/:id/ack`)
- **Request:** `{ ackSeq: <integer>, expectedPrevSeq?: <integer> }`
- **Cumulative Guarantee:** `ackSeq` asserts all events in `(lastAckedSeq, ackSeq]` were contiguously processed. Out-of-order events (e.g., `10` before `9`) are buffered locally and `ackSeq: 10` is sent only after `9` is processed.
- **Validation:**
  1. `ackSeq <= lastAckedSeq` -> idempotent `200 { ok: true, duplicate: true, lastAckedSeq }`.
  2. `ackSeq > lastCommittedSeq` -> `409 { error: 'INVALID_ACK_SEQ' }`.
  3. `expectedPrevSeq !== undefined && expectedPrevSeq !== lastAckedSeq` -> `409 { error: 'ACK_SEQUENCE_GAP' }`.
  4. `lastAckedSeq < oldestAvailableSeq - 1` -> `410 { error: 'CURSOR_EXPIRED', resyncRequired: true }`.

---

## 4. Prefix-Only Pruning, Sequence Durability & Replay Algorithm

### Design Selection: Option A — Prefix-Only Pruning (Contiguous Range)
- **Why Option A:** Selective middle-pruning creates internal sequence gaps that conflict with corruption detection, while tombstones consume scarce `512 KB` budget. Prefix-only pruning guarantees `events` is **always contiguous**: `[oldestAvailableSeq, lastCommittedSeq]` (or `[]` when `oldestAvailableSeq === lastCommittedSeq + 1`).
- **Durable Watermarks:** `lastCommittedSeq` and `oldestAvailableSeq` are persisted in `tasks.json` v2 and survive pruning, empty logs, restarts, and resyncs. `nextSeq = lastCommittedSeq + 1` is **never** reused.
- **Internal Gap Validation (Startup & Pre-Commit):** Broker verifies `events[i].seq === oldestAvailableSeq + i` and `events[events.length - 1].seq === lastCommittedSeq` (or empty with `oldestAvailableSeq === lastCommittedSeq + 1`). Any internal gap or `lastCommittedSeq < max(events.seq)` is **fatal corruption** -> fail closed on startup.

### Prefix-Only Pruning Algorithm
1. Under **normal retention** (`age > 7 days` or `events.length > 500`): pop `events[0]` **only** while `events[0]` belongs to a terminal `COMPLETED`/`CANCELLED` task (or an `ACKed` `FAILED` task), advancing `oldestAvailableSeq = popped.seq + 1`. Stop at the first unresolved-task event (`AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, or unacknowledged `FAILED`).
2. Under **hard quota pressure** (`eventFoundationBytes > 512 KB` or peak `> 1 MB`):
   - Pop `events[0]` if terminal (`COMPLETED`/`CANCELLED`), advancing `oldestAvailableSeq`.
   - If `events[0]` is unresolved (`AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, `FAILED`), **do not skip over it** to prune `events[1]`. Pop `events[0]` only if acknowledged by all active consumers; otherwise **fail closed with HTTP `429`** (never silently dropping unacknowledged unresolved events and never deleting non-terminal tasks).
3. **Replay:** `GET /events?sinceSeq=<C>` checks `C < oldestAvailableSeq - 1` -> returns `CURSOR_EXPIRED` (never silently skipping pruned events); otherwise returns contiguous slice `seq > C`.

---

## 5. Snapshot Resynchronization Protocol & Validation

1. **Atomic Snapshot Generation:** `GET /events?sinceSeq=<C>` (when `C < oldestAvailableSeq - 1`) reads `{ paused, tasks, lastCommittedSeq, oldestAvailableSeq }` synchronously in a single JS event-loop turn from committed state, returning:
   ```json
   {
     "resyncRequired": true,
     "reason": "CURSOR_EXPIRED",
     "oldestAvailableSeq": 45,
     "highWatermarkSeq": 60,
     "snapshot": { "snapshotSeq": 60, "paused": false, "tasks": [ ... ] }
   }
   ```
   `snapshotSeq` equals `lastCommittedSeq` at that exact instant and is guaranteed atomic with `snapshot.tasks`.
2. **Apply Before Resync:** Consumer replaces its local task/notification view from `snapshot.tasks` **before** calling `POST /consumers/:id/resync` with `{ snapshotSeq }`.
3. **Server Validation (`POST /consumers/:id/resync`):**
   - Reject `409` if `!Number.isInteger(snapshotSeq)` or `snapshotSeq > lastCommittedSeq` (prevents arbitrary forward jump).
   - Reject `409` if `snapshotSeq < oldestAvailableSeq - 1` (stale snapshot).
   - Reject `409` if `snapshotSeq < consumer.lastAckedSeq` (prevents cursor rewind; `snapshotSeq === consumer.lastAckedSeq` is idempotent `200`).
4. **Crash Recovery:** If the consumer crashes after applying the snapshot locally but before `POST /consumers/:id/resync` completes, its Broker `lastAckedSeq` remains `< oldestAvailableSeq - 1`; on restart, `GET /events` returns `CURSOR_EXPIRED` + fresh `snapshot`, and the consumer idempotently re-applies and sends `resync`.

---

## 6. Atomic Task + Event Persistence & Consumer/Subscription Recovery Matrix

### Single Authoritative Envelope (`tasks.json` v2)
- `tasks.json` v2 stores `{ schemaVersion: 2, paused, lastCommittedSeq, oldestAvailableSeq, tasks, events }`, committed by one candidate-state `persist()` (`writeFileSync(tmp)` + `renameSync(tmp, tasksPath)`).
- **Commit Point:** `fs.renameSync(tmp, tasksPath)`. Task transition, event append, and `lastCommittedSeq` increment succeed or fail together.
- **Durability Clarification:** Temp-file + `renameSync` provides **process-crash consistency** (atomic path replacement), **not** OS crash or hardware power-loss durability because `fsync` is not implemented.

### Consumer & Subscription Persistence Recovery Matrix

| File / Artifact | Condition on Load / Runtime | Required Behavior |
| :--- | :--- | :--- |
| `.tasks.*.tmp`, `.consumers.*.tmp`, `.subscriptions.*.tmp` | Leftover after crash | Unlink/ignore on startup; prior committed `.json` file remains authoritative. |
| `consumers.json` | Missing on clean start (`lastCommittedSeq === 0`) | Safe reinitialization to `{}`. |
| `consumers.json` | Missing when `lastCommittedSeq > 0` | Reinitialize `{}` with **no** pre-advanced cursors; reconnecting consumer starts at `0` -> `CURSOR_EXPIRED` -> explicit snapshot resync. Never silently advance cursors. |
| `consumers.json` | Corrupted JSON / invalid schema | **Fail closed** on startup (and reject consumer ACK writes with `500`) until explicit Owner recovery. |
| `subscriptions.json` | Missing on clean start (no active subs) | Safe reinitialization to `{}`. |
| `subscriptions.json` | Corrupted JSON / invalid schema | **Fail closed** on startup / halt webhook dispatcher (`500`) until explicit Owner recovery; never silently discard valid subscriptions. |
| `consumers.json` / `subscriptions.json` | Crash during `persist()` | Prior file intact; `.tmp` cleaned; consumer replays idempotently from prior `lastAckedSeq`. |

---

## 7. Webhook Delivery vs Processing Lifecycle (ChatGPT MCP Events)

1. `Committed` (`tasks.json` v2) -> 2. `Queued` -> 3. `Attempted` (Standard Webhooks HMAC-SHA256) -> 4. `HTTP 2xx Accepted` (`lastDeliveredSeq` updated) -> 5. `Validated` (OpenAI) -> 6. `Processed` (ChatGPT Work chat calls `broker_task_state`) -> 7. `App ACK` (**NOT SUPPORTED** by current OpenAI MCP Events).
- HTTP `2xx` confirms transport acceptance only, **not** that ChatGPT read the report or decided the next action. Exhausted retries (`MAX_RETRIES = 8`, or `410`/`413`) expire the subscription without affecting Broker tasks or Pet.

---

## 8. Shared Quota Accounting (No Double-Counting)

- **Total `state/` Hard Cap:** `currentStateDirBytes + incomingTmpBytes <= 1,048,576` bytes (`1 MB`) at persistence peak.
- **Event Foundation `512 KB` (`524,288 B`) Sub-Cap:**
  - `tasksEnvelopeOverheadBytes = byteLength(JSON.stringify({ ...envelope, events: [] }))`
  - `eventArrayBytes = byteLength(JSON.stringify(envelope)) - tasksEnvelopeOverheadBytes`
  - `eventFoundationBytes = eventArrayBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B`
  - `tasks.json` is counted **once** in `currentStateDirBytes`; `eventArrayBytes` is only the incremental event slice inside `tasks.json` for checking the `512 KB` sub-cap.
- **Logs:** `logs/broker.log` + `logs/broker.log.1` remain `<= 2 x 64 KB` (`131,072 B`) and drop over-quota entries (`droppedLogCount`).
- **Numerical Example:**
  - Suppose `tasks.json` v2 = `180,000 B` (`tasks` overhead `100,000 B` + incremental `events` `80,000 B`), `consumers.json` = `500 B`, `subscriptions.json` = `1,500 B`, `logs/` = `120,000 B`.
  - `eventFoundationBytes = 80,000 + 500 + 1,500 = 82,000 B <= 524,288 B`.
  - `currentStateDirBytes = 180,000 + 500 + 1,500 + 120,000 = 302,000 B`.
  - Next commit `.tmp` = `181,000 B` -> Peak = `302,000 + 181,000 = 483,000 B <= 1,048,576 B` (**ACCEPTED**).
  - If `currentStateDirBytes = 900,000 B` and `.tmp = 181,000 B` -> Peak = `1,081,000 B > 1,048,576 B` (**REJECTED `429`** before `.tmp` creation; memory/disk unchanged).

---

## 9. Governance Pet Read-Only Permission Matrix & Phase 1 Invariants

- **Pet Permitted:** `GET /events`, `GET /tasks`, `GET /tasks/:id`, `GET /health`, local tray/sprite state, `POST /consumers/pet/ack`, `POST /consumers/pet/resync`.
- **Pet Forbidden:** `approve`, `cancel`, `abort`, `pause`, `resume`, modifying task state, modifying Owner Approval, bypassing auth. Pet ACK never implies task approval.
- **Preserved Phase 1 Invariants:** 8-state machine, Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, `127.0.0.1:5761` loopback + Bearer auth + Host/Origin checks, and existing 6 `broker-mcp.js` tools.

---

## 10. Failure Scenarios & Acceptance Criteria Verification

- **Failure Scenarios Covered:** (1) Crash mid-`persist()` -> `.tmp` cleaned, task+event unchanged; (2) Out-of-order `10` before `9` -> buffered locally until `9` processed; (3) Lagging cursor after prefix prune -> `CURSOR_EXPIRED` + atomic `snapshot` + validated `resync`; (4) Crash between snapshot apply and `resync` -> idempotent re-resync; (5) Corrupted `consumers.json`/`subscriptions.json` -> fail closed; (6) Quota exhaustion -> deterministic `429`, `.tmp` not created, non-terminal tasks preserved.
- **Remaining Owner Decisions:** (1) Confirm Owner's ChatGPT plan/workspace eligibility (**UNVERIFIED**); (2) Confirm retaining `tasks.json` filename for v2 envelope vs `state.json`.
