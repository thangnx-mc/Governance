# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-04
- **Version:** `1.8` (Revised per `TASK-08.22h`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `9d14e870462d56f4c861df3fca550d72409168db` (`TASK-08.22g` v1.7), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1`–`1.7` | `TASK-08.22a`–`g` | Shared `1 MB` / `512 KB` quota, read-only Pet, independent cursors, contiguous ACK, prefix-only pruning, single-envelope `tasks.json`, `72h` + `410` -> `EXPIRATION_PENDING` + Owner-authorized unpinning, `subscriptions.json` tombstones, `(taskId, executionGen)` + `eventId` `ownerAttention`, Owner-only `POST /tasks/:id/ack-failure`. |
| `1.8` | `TASK-08.22h` | Added **cross-file Owner-unpin transaction & crash-recovery protocol** (`unpinTransactions` in `subscriptions.json`); split event schema into **conditional Task-Associated vs Non-Task variants** (`taskId: null, executionGen: null`); replaced broad OR-matching with **exact `attentionRel` (`opening | related | resolution | none`)** pinning only the designated `opening` event. |

---

## Executive Summary

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events**. `tasks.json` (`schemaVersion: 2`) remains the authoritative envelope for `tasks`, contiguous `events`, `ownerAttention`, and `lastCommittedSeq`; `subscriptions.json` is the sole authoritative store for subscription state, audit tombstones, and Owner-unpin transaction intent; `consumers.json` stores independent consumer cursors. All files share the **`1,048,576`-byte (`1 MB`) `state/` peak quota** (`<= 524,288` bytes / `512 KB` Event Foundation allocation).

---

## 1. Conditional Canonical Event Schema (Decision B)

Every event requires `schemaVersion` (`1`), `seq` (`>= 1` monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventKind` (`"task" | "non_task"`), `eventType`, `timestamp` (ISO-8601 UTC), `attentionRel`, and `payload` (`<= 512` bytes minimal safe metadata; never secrets, tokens, full prompts, or raw logs).

| Variant | `eventKind` | `taskId` | `executionGen` | `objectId` | Examples |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Task-Associated** | `"task"` | **Required** non-empty string | **Required** integer (`>= 0`) | Optional (`null`) | `task.created`, `task.started`, `task.interrupted`, `task.completed`, `task.failed`, `task.failure_acknowledged`, `task.cancelled` |
| **Non-Task** | `"non_task"` | **Must be `null`** | **Must be `null`** | **Required** non-empty string (e.g. `subscriptionId` or `"broker"`) | `broker.paused`, `broker.resumed`, `subscription.expiration_pending`, `subscription.unpinned` |

- **Mixed-Variant Rejection:** Validation rejects `"task"` events with `null` `taskId`/`executionGen`, rejects `"non_task"` events with non-null `taskId`/`executionGen`, and rejects `requiresOwnerAction: true` events lacking a valid `attentionRel.attentionId`.

---

## 2. Precise Event-to-Attention Mapping & Pruning (Decision C)

Each event declares `attentionRel: { role: "opening" | "related" | "resolution" | "none", attentionId: string | null }` (eliminating ambiguous `eventId OR (taskId, executionGen)` matching):

1. **`opening`:** Creates **one** bounded `ownerAttention` entry in `tasks.json` (`attentionId`, `kind: "task" | "event"`, `openingEventId: e.eventId`, `openingSeq: e.seq`, `latestRelatedSeq: e.seq`, `taskId`, `executionGen`, `objectId`, `resolvedAt: null`).
2. **`related`:** References an existing `attentionId` (updating `latestRelatedSeq` in O(1) space without creating duplicates or unbounded arrays).
3. **`resolution`:** Resolves **only** the exact `attentionId` authorized by the transition (`approveTask`, `abortTask`, `reportResult -> COMPLETED`, `confirmCancel -> CANCELLED`, Owner `POST /tasks/:id/ack-failure` for `(taskId, executionGen)`, or Owner subscription unpinning).
4. **`none`:** Ordinary event (`broker.paused`, `broker.resumed`, `subscription.unpinned`); neither creates nor references `ownerAttention`.

### Exact Prefix-Only Pruning Rule
- `isOpeningEventPinnedByAttention(e)` is `true` **iff** `e.attentionRel.role === "opening"` AND `ownerAttention` contains `a.attentionId === e.attentionRel.attentionId` with `a.resolvedAt === null`.
- **No Blanket Pinning:** Only the designated `opening` event is pinned by an unresolved `ownerAttention` record; `related` and `none` events for the same `taskId`/`executionGen` are prunable once consumer-pin conditions pass.
- **Cleanup & Fail-Closed:** When `events[0]` is popped (`events[0].seq <= minEntitledAckedSeq` AND `!isOpeningEventPinnedByAttention(events[0])`), any resolved `ownerAttention` entry with `openingSeq === events[0].seq` is pruned in the same `tasks.json` commit (audit tombstones remain in `subscriptions.json`). If `events[0]` is blocked and quota is full, Broker **fails closed with HTTP `429`**.

---

## 3. Cross-File Owner-Unpin Transaction & Recovery Protocol (Decision A)

Because Owner-authorized unpinning spans `subscriptions.json` (sole authoritative tombstone store), `tasks.json` (`ownerAttention` resolution + `subscription.unpinned`), and `consumers.json` (cursor/pin state), `subscriptions.json` stores a bounded `unpinTransactions` intent record (`~300` bytes per active unpin, cleaned once `COMMITTED`):

`txState`: `PREPARED` -> `TOMBSTONE_COMMITTED` -> `ATTENTION_RESOLVED` -> `COMMITTED` (removed on completion; permanent `tombstone` retained).

### Exact Write Ordering
1. **Commit 1 (`subscriptions.json` atomic `.tmp` + `renameSync`):** Validate Owner auth, `EXPIRATION_PENDING` state, and shared quota. Persist subscription `INACTIVE/EXPIRED` (`entitled: false`), permanent `tombstone`, and `unpinTransactions` entry at `txState: "TOMBSTONE_COMMITTED"`.
2. **Commit 2 (`tasks.json` atomic `.tmp` + `renameSync`):** Resolve `attentionId` in `ownerAttention`, emit `subscription.unpinned` (`non_task`, `role: "none"`).
3. **Commit 3 (`consumers.json` atomic `.tmp` + `renameSync`):** Set `consumers[consumerId].entitled = false`, `state = targetState`.
4. **Finalize (`subscriptions.json`):** Clear completed `unpinTransactions` entry (tombstone stays).

### Crash-Recovery Matrix

| Crash Point / Condition | Persistent State on Restart | Recovery Action |
| :--- | :--- | :--- |
| Crash **before** Commit 1 | `EXPIRATION_PENDING` intact; no tombstone; `.subscriptions.*.tmp` on disk | Unlink `.tmp`; pin remains active; Owner may retry safely. |
| Crash **after** Commit 1, **before** Commit 2 (`txState === "TOMBSTONE_COMMITTED"`) | Tombstone & Owner auth durably in `subscriptions.json`; `ownerAttention` still unresolved | Startup recovery **halts pruning**, idempotently executes Commit 2 (`tasks.json`) and Commit 3 (`consumers.json`), then clears tx. |
| Crash **after** Commit 2, **before** Commit 3 (`txState === "ATTENTION_RESOLVED"`) | Tombstone & attention resolution committed; `consumers.json` stale | Startup recovery idempotently executes Commit 3 (`consumers.json`), then clears tx. |
| Duplicate Owner unpin request | Matching `tombstone` or active `unpinTransactions` exists | Return idempotent `200 { ok: true, duplicate: true, tombstone }`. |
| Corrupted `subscriptions.json` or unmatched state without `unpinTransactions` | Ambiguous cross-file state | **Fail closed** on startup (halt pruning & dispatch) until explicit Owner recovery. |

*Durability Note:* Single-file `.tmp` + `renameSync` + forward-recovery journal provides **process-crash recovery**, not OS-crash or hardware power-loss durability (`fsync` is not implemented).

---

## 4. Secure `ack-failure`, Lifecycle, Quota & Preserved Invariants

- **`POST /tasks/:id/ack-failure`:** Owner-only (server-verified `BROKER_OWNER_TOKEN` -> `ownerActorId`, never `owner=true`), exact `(taskId, executionGen)` on `FAILED` only, idempotent `200` on duplicate, `401`/`403`/`404`/`409`/`429`, atomic update in `tasks.json`.
- **Subscription Lifecycle (`72h` offline & `410 Gone`):** `410 Gone` -> immediately `EXPIRATION_PENDING` (pins until Owner authorization, even past `72h`); transient failures/`MAX_RETRY_EXHAUSTION` -> `OFFLINE` (`72h` -> `EXPIRATION_PENDING`).
- **Quota Impact (`1,048,576 B` Total / `524,288 B` Event Sub-Cap):** `eventFoundationBytes = eventAndAttentionBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (including `unpinTransactions` `~300 B`, tombstones `~250–350 B`, `ownerAttention` `~200 B`), within `currentStateDirBytes + incomingTmpBytes <= 1,048,576 B` peak and `logs <= 2 x 64 KB`.
- **Preserved Invariants:** All `v1.7` Phase 1 invariants, 8-state machine, 6 stdio MCP tools, read-only Pet, and **UNVERIFIED** ChatGPT Work-chat MCP Events eligibility remain intact.
