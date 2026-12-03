# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-03
- **Version:** `1.1` (Revised per `TASK-08.22a`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). No Broker source code, tests, or configurations were modified.
- **Baseline:** `c360355f008e4d42b470a67a63a4b800778b3e21` (`TASK-08.22` v1.0), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1` | `TASK-08.22a` | Incorporated binding Owner decisions (shared `1 MB` quota with `512 KB` event allocation, strictly read-only Pet, independent ChatGPT/Pet consumers) and technical corrections (contiguous cumulative ACK, `CURSOR_EXPIRED` + snapshot resync, single-envelope atomic Task+Event persistence, webhook delivery vs processing ACK distinction, durable `lastCommittedSeq`, and `FAILED` event preservation). |

---

## Executive Summary & Recommendation

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events** from one authoritative, bounded, monotonically sequenced event log.

**Recommendation:** Persist `tasks` and `events` together in a **single authoritative state envelope** (`tasks.json` v2) alongside a durable `lastCommittedSeq` watermark, while keeping independent consumer cursors (`consumers.json`) and webhook subscriptions (`subscriptions.json`) in separate files within the **existing shared `1 MB` `state/` quota** (`<= 512 KB` allocated to Event Foundation). Implement the Event Foundation + contiguous-ACK `GET /events` & Pet read-only integration first, and add MCP Events webhook delivery once Owner ChatGPT plan/workspace eligibility (**UNVERIFIED**) is confirmed.

---

## 1. Revised Architecture Diagram

```text
                       [Verified Phase 1]                  [Proposed Event Foundation]
Antigravity Agent ---> broker-mcp.js (stdio) ---> Broker Core (127.0.0.1:5761)
                                                    |-- tasks.json (v2 single envelope: tasks + events + lastCommittedSeq)
                                                    |-- consumers.json (independent contiguous cursors/acks)
                                                    |-- subscriptions.json (ChatGPT MCP Events webhooks)
                                                    |-- logs/broker.log(.1) (<= 2 x 64 KB)
                                                    |   [All within shared 1,048,576 B state/ quota]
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
| `seq` | `integer` (`>= 1`) | Strictly monotonic, gap-free-at-commit sequence number from durable `lastCommittedSeq`. |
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

## 3. Consumer-Specific Cursor and ACK Contract (Contiguous Cumulative ACK)

Consumers **must not** advance their durable cursor past an unprocessed sequence gap.

### Consumer Record (`consumers.json`)
```json
{
  "pet": {
    "consumerId": "pet",
    "lastAckedSeq": 12,
    "updatedAt": "2026-12-03T12:00:00.000Z"
  }
}
```

### Contiguous ACK Rules (`POST /consumers/:id/ack`)
- **Request:** `{ ackSeq: <integer>, expectedPrevSeq?: <integer> }`
- **Cumulative Guarantee:** `ackSeq` asserts that the consumer has processed **every** retained event in `(lastAckedSeq, ackSeq]` without gaps.
- **Out-of-Order Handling:** If a consumer receives events `9` and `10` and processes `10` first, it buffers `10` locally (deduplicating by `eventId`/`seq`) and **does not** send `ackSeq: 10`. Once `9` is also processed, it sends `ackSeq: 10`.
- **Server Validation:**
  1. `ackSeq <= lastAckedSeq`: **Duplicate ACK** -> idempotent `200 { ok: true, duplicate: true, lastAckedSeq }`.
  2. `ackSeq > highWatermarkSeq`: **Invalid** -> `409 { error: 'INVALID_ACK_SEQ' }`.
  3. `expectedPrevSeq !== undefined && expectedPrevSeq !== lastAckedSeq`: **Sequence gap / stale writer** -> `409 { error: 'ACK_SEQUENCE_GAP' }`.
  4. `lastAckedSeq < oldestAvailableSeq - 1`: **Expired cursor** -> `410 { error: 'CURSOR_EXPIRED', resyncRequired: true }`.
- **Partial Processing Failure:** Consumer leaves `lastAckedSeq` at the last contiguously processed `seq` and replays from `lastAckedSeq` on reconnect.

---

## 4. Sequence Durability & Replay Semantics

- **Durable Watermark:** `lastCommittedSeq` is persisted inside the authoritative state envelope (`tasks.json` v2) and survives event pruning, empty event logs, Broker restart, snapshot compaction, and consumer expiration.
- **Never Reused:** `nextSeq = lastCommittedSeq + 1` monotonically; sequence numbers are **never** derived from `events[events.length - 1].seq`.
- **Corruption Fail-Safe:** On startup, if `lastCommittedSeq` is missing, non-integer, `< 0`, or `< max(events.seq)` (or if retained `events` have an internal non-pruning gap `e[i].seq + 1 !== e[i+1].seq`), Broker **fails closed** on startup rather than silently resetting `lastCommittedSeq` to `0`.
- **No Uncommitted Events:** No event is emitted or assigned a `seq` if `persist()` fails.

---

## 5. Pruning and Resynchronization Protocol

- **Authoritative Watermarks:**
  - `lastCommittedSeq` (`highWatermarkSeq`): highest `seq` durably committed.
  - `oldestAvailableSeq`: lowest `seq` currently retained in `events` (or `lastCommittedSeq + 1` when `events` is empty after pruning).
- **Pruning vs Corruption:**
  - **Pruning gap:** `consumer.lastAckedSeq < oldestAvailableSeq - 1` (events at the head were pruned under retention/quota policy).
  - **Corruption gap:** Missing `seq` *between* `oldestAvailableSeq` and `lastCommittedSeq` (treated as fatal integrity error).
- **Cursor Expiration & Snapshot Resync (`GET /events?sinceSeq=<C>`):**
  - If `C < oldestAvailableSeq - 1`, Broker **never silently skips** missing events. It returns:
    ```json
    {
      "resyncRequired": true,
      "reason": "CURSOR_EXPIRED",
      "oldestAvailableSeq": 45,
      "highWatermarkSeq": 60,
      "snapshot": { "snapshotSeq": 60, "paused": false, "tasks": [ ... ] }
    }
    ```
  - **Resync Procedure:**
    1. Consumer replaces its local task/notification view from `snapshot.tasks`.
    2. Consumer calls `POST /consumers/:id/resync` with `{ snapshotSeq: 60 }`.
    3. Broker advances **only** that consumer's `lastAckedSeq = 60` (`consumers.json`). Other consumers are completely unaffected.
    4. Consumer resumes `GET /events?sinceSeq=60`.

---

## 6. Task / Event Transaction and Recovery Design

### Single Authoritative Envelope (Selected Design)
- **Why Separate Files Fail:** Writing `tasks.json` and `events.json` via separate `fs.renameSync` calls cannot guarantee atomic multi-file commit (a crash between renames leaves a `COMPLETED` task without its `task.completed` event).
- **Selected Design:** Store `{ schemaVersion: 2, paused, lastCommittedSeq, oldestAvailableSeq, tasks, events }` in a **single** `tasks.json` file, committed by one candidate-state `persist()` (`writeFileSync(tmp)` + `renameSync(tmp, tasksPath)`).
- **Transaction Commit Point:** The `fs.renameSync(tmp, tasksPath)` call. Before `renameSync` succeeds, neither `tasks`, `events`, nor `lastCommittedSeq` is updated in memory.
- **Independent Consumer ACKs:** `consumers.json` and `subscriptions.json` are persisted independently so consumer ACKs never mutate or block task-state transitions.
- **Startup Recovery & Migration:**
  - If legacy Phase 1 `{ paused, tasks }` (`schemaVersion` absent) is loaded, upgrade in-memory to `schemaVersion: 2` (`lastCommittedSeq: 0, oldestAvailableSeq: 1, events: []`) and atomically persist.
  - `loadAndRecover()` reconciles `RUNNING` and `CANCELLING` tasks to `INTERRUPTED` (`broker_restart`) and appends their `task.interrupted` events in the **same** atomic startup `persist()` call.
- **Failure Injection Points:** `persistHook` runs after `writeFileSync(tmp)` and before `renameSync(tmp, tasksPath)`; injected failure leaves memory and disk identical and removes `.tmp` in `finally`.
- **Durability Clarification:** Temp-file + `renameSync` provides **process-crash consistency** (atomic path replacement, no partial JSON), **not** OS crash or hardware power-loss durability because `fsync` is not implemented.

---

## 7. Webhook Delivery vs Processing Lifecycle (ChatGPT MCP Events)

| Stage | Meaning | Broker State |
| :--- | :--- | :--- |
| `1. Committed` | Task + event persisted atomically | `seq` assigned in `tasks.json` |
| `2. Queued` | Dispatcher schedules delivery for active subscriptions | `deliveryState: "QUEUED"` |
| `3. Attempted` | HTTPS POST signed with Standard Webhooks (`whsec_...`) | Fresh `webhook-timestamp`, same `webhook-id` |
| `4. HTTP Accepted` | Subscriber returns HTTP `2xx` | Updates `lastDeliveredSeq` only |
| `5. Validated` | ChatGPT verifies signature & timestamp | External (OpenAI) |
| `6. Processed` | ChatGPT wakes Work chat & calls `broker_task_state` | Observed only if tool is called |
| `7. App ACK` | Explicit application-level processing ACK | **NOT SUPPORTED** by current OpenAI MCP Events |

**Documented Limitation:** An HTTP `2xx` from ChatGPT's webhook callback confirms **transport delivery acceptance only** — it does **not** prove ChatGPT read the task report, decided the next action, or that the event can be deleted. Retry exhaustion (`MAX_RETRIES = 8`, or `410`/`413`) marks the subscription `FAILED`/`EXPIRED` without deleting Broker tasks or affecting Pet.

---

## 8. Shared Storage Quota Accounting (`1,048,576` Bytes Total)

- **Hard Cap:** Total `state/` directory usage **must never exceed `1,048,576` bytes (`1 MB`)**, including during the `.tmp` atomic-write peak (`currentStateDirBytes + temporaryFileBytes <= 1,048,576`).
- **Budget Allocation inside Shared `1 MB`:**
  - `tasks` + `logs` (`<= 2 x 64 KB = 128 KB`): existing Phase 1 state.
  - **Event Foundation Sub-Cap (`<= 524,288` bytes / `512 KB`):** serialized `events` array + `consumers.json` + `subscriptions.json`. No second `1 MB` budget is added.
- **Preservation & Exhaustion Rules (Distinguishing Task vs Event Preservation):**
  - **Task Preservation (Invariant):** Non-terminal tasks (`AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`) are **never** deleted to make room.
  - **Event Preservation:** Events for `AWAITING_APPROVAL`, `RUNNING`, `CANCELLING`, `INTERRUPTED`, and unacknowledged `FAILED` tasks are preserved ahead of `COMPLETED`/`CANCELLED` events.
  - **Pruning Order under Pressure:** (1) Expired events `> 7 days`; (2) Oldest events for `COMPLETED`/`CANCELLED` tasks already ACKed by active consumers; (3) Oldest events for `COMPLETED`/`CANCELLED` tasks (triggering `CURSOR_EXPIRED` for lagging consumers); (4) Oldest ACKed unresolved-task events.
  - **Hard Exhaustion:** If unacknowledged unresolved events + `tasks` + `.tmp` would exceed `512 KB` event sub-cap or `1 MB` total peak, Broker rejects new non-essential requests with `429`, cleans up `.tmp`, and leaves memory/disk untouched.

---

## 9. Governance Pet Read-Only Permission Matrix

| Capability | Permitted for Pet? | Notes |
| :--- | :--- | :--- |
| Read `GET /events`, `GET /tasks`, `GET /tasks/:id`, `GET /health` | **YES** | Authenticated loopback HTTP only |
| Display Activity Tray, unread indicators, grouped notifications, custom sprites | **YES** | Local presentation state only |
| `POST /consumers/pet/ack` & `POST /consumers/pet/resync` | **YES** | Advances **only** Pet's independent cursor |
| Approve, cancel, abort, pause, resume, or modify task state / Owner Approval | **NO (FORBIDDEN)** | Pet ACK never implies task approval or execution |

---

## 10. ChatGPT Events Independent Subscription & Failure Scenarios

- **Independence:** `subscriptions.json` stores per-subscription `subscriptionId`, `callbackUrl`, `secretRef`, `lastDeliveredSeq`, `status`, `expiresAt`. Pet ACKs never modify `subscriptions.json`, and ChatGPT webhook delivery/expiration never modifies `consumers.json["pet"]`.
- **Eligibility Caveat:** Do **not** assume ChatGPT Free or Pro supports MCP Events or write tools; account-specific MCP Events eligibility remains **UNVERIFIED** (`TASK-08.21`).
- **Key Failure Scenarios:**
  1. *Crash during task+event write:* `renameSync` not reached -> `.tmp` cleaned on restart, `tasks` and `events` both remain at prior state.
  2. *Out-of-order delivery (`10` before `9`):* Consumer buffers `10`, processes `9`, then ACKs `10`.
  3. *Lagging consumer after prune:* `GET /events?sinceSeq=5` when `oldestAvailableSeq=20` returns `CURSOR_EXPIRED` + authoritative `snapshot` -> consumer resyncs cleanly.
  4. *Webhook `410 Gone` / `5xx` storm:* `410` expires subscription immediately; `5xx` caps at 8 retries; Pet continues unaffected.

---

## 11. Security Boundaries & Phase 1 Compatibility

- **Security:** Loopback `127.0.0.1:5761`, Bearer auth, Host/Origin checks, payload minimization (no secrets/prompts/logs), Standard Webhooks HMAC-SHA256, SSRF blocking (HTTPS-only, block RFC1918/loopback/metadata IPs, DNS-rebinding pinning, no redirects).
- **Phase 1 Compatibility:** Preserves 8-state machine, Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, `1 MB` peak quota, and existing 6 `broker-mcp.js` tools unchanged.

---

## 12. Migration Stages & Remaining Owner Decisions

- **Stages:** (1) Owner decisions below + `TASK-08.21` UI checklist -> (2) Single-envelope `tasks.json` v2 + `consumers.json` + contiguous ACK + `CURSOR_EXPIRED` resync in `C:\PROJECT\broker-test` -> (3) Read-only Governance Pet prototype -> (4) MCP Events + Secure MCP Tunnel (if eligible).
- **Remaining Owner Decisions:**
  1. Confirm Owner's ChatGPT plan/workspace eligibility for Work-chat MCP Events (**UNVERIFIED**).
  2. Confirm whether `512 KB` Event Foundation sub-cap includes `subscriptions.json` + `consumers.json` alongside `events` (recommended: **yes**, all Event Foundation files share the `512 KB` sub-cap inside the `1 MB` `state/` limit).
  3. Confirm whether `tasks.json` keeps its filename for v2 envelope compatibility or migrates to `state.json`.
