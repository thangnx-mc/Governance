# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-04
- **Version:** `2.0` (Revised per `TASK-08.22j`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `069eaedef5ab31191be4e472806b2ab3fb8c4db4` (`TASK-08.22i` v1.9), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1`–`1.9` | `TASK-08.22a`–`i` | Shared `1 MB` / `512 KB` quota, read-only Pet, independent cursors, contiguous ACK, prefix-only pruning, single-envelope `tasks.json`, `72h` + `410` -> `EXPIRATION_PENDING` + Owner-authorized unpinning, `subscriptions.json` tombstones, `(taskId, executionGen)` + `eventId` `ownerAttention`, Owner-only `ack-failure`, conditional `task`/`non_task` schema, `attentionRel`, `transactionId` (`utx-<16hex>`), idempotent Commit 2, 11-case crash-recovery matrix, `.tmp` rules. |
| `2.0` | `TASK-08.22j` | Enforced **immutable unique `subscriptionId` per registration incarnation** (`sub-<seq>-<16hex>`, never reused); scoped all 6 record types to exact `subscriptionId`; isolated historical tombstones from new registrations; blocked concurrent registration during active `unpinTransactions`; added explicit **`transactionId` collision check** before Commit 1. |

---

## Executive Summary

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events**. `tasks.json` (`schemaVersion: 2`) is the authoritative envelope for `tasks`, contiguous `events`, `ownerAttention`, and `lastCommittedSeq`; `subscriptions.json` is the sole authoritative store for subscription incarnations, permanent audit tombstones, and unpin transaction journals; `consumers.json` stores independent consumer cursors. All files share the **`1,048,576`-byte (`1 MB`) `state/` peak quota** (`<= 524,288` bytes / `512 KB` Event Foundation allocation).

---

## 1. Subscription Re-Registration Identity & Tombstone Isolation (`v2.0`)

### Identity Strategy: Immutable Unique `subscriptionId` Per Incarnation
- **No Reuse:** A `subscriptionId` **must never be reused** after expiration, unpinning, or re-registration.
- **Format & Uniqueness:** `sub-<regSeq>-<16hex>` (combining a monotonic `lastSubscriptionSeq` in `subscriptions.json` with 64 bits of CSPRNG entropy), verified unique against active `subscriptions`, `unpinTransactions`, and historical `tombstones` before persisting.
- **Exact Incarnation Scoping Across All 6 Record Types:**
  1. `subscriptions`: keyed by exact `subscriptionId`.
  2. `tombstones`: keyed by exact `tombstone.subscriptionId` (permanent historical record; never blocks future registrations for the same `consumerId` because each new incarnation gets a fresh `subscriptionId`).
  3. `unpinTransactions`: keyed by exact `tx.subscriptionId` + `tx.transactionId`.
  4. `consumers`: binds `consumerId` to its current `subscriptionId` (`lastUnpinTxId` tracks the unpinned incarnation).
  5. `ownerAttention`: non-task attention stores `objectId: subscriptionId`.
  6. `subscription.*` events (`subscription.expiration_pending`, `subscription.unpinned`): `objectId: subscriptionId`.

### Required Edge-Case & Lifecycle Behavior
- **Re-registration after successful unpin:** Creates a brand-new `subscriptionId`, sets mandatory **snapshot baseline** (`lastAckedSeq = snapshotSeq === lastCommittedSeq`), and leaves the prior incarnation's permanent tombstone untouched in `subscriptions.json`.
- **Duplicate Owner request from an earlier incarnation:** Matched by **exact `subscriptionId`** (never by `consumerId` alone). If `tombstones` contains a tombstone for that exact `subscriptionId`, Broker returns idempotent `200 { ok: true, duplicate: true, transactionId, tombstone }` without affecting any newer incarnation.
- **Stale webhook deliveries / callbacks:** Any callback, `events/unsubscribe`, or retry referencing a tombstoned/inactive `subscriptionId` is rejected (`410`/`404`) and cannot affect a newer incarnation.
- **Unfinished `unpinTransactions` during new registration:** Broker **rejects** new registration for the same `consumerId` with `409 UNPIN_RECOVERY_IN_PROGRESS` while any `unpinTransactions` entry for that `consumerId` is active (and startup recovery completes `unpinTransactions` before accepting registrations).
- **Existing tombstones during migration/recovery:** Historical tombstones remain permanently in `subscriptions.json.tombstones` keyed by their original `subscriptionId` and never block new registrations with fresh `subscriptionId`s.

---

## 2. Conditional Canonical Event Schema & `attentionRel`

- **Required Common Fields:** `schemaVersion` (`1`), `seq` (`>= 1` monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventKind` (`"task" | "non_task"`), `eventType`, `timestamp`, `attentionRel` (`{ role: "opening" | "related" | "resolution" | "none", attentionId: string | null }`), `payload` (`<= 512` B; never secrets/prompts/raw logs). Optional: `correlationId`, `causationId`, `severity`, `requiresOwnerAction`.
- **Task-Associated (`eventKind: "task"`):** `taskId` required non-empty string, `executionGen` required integer `>= 0`.
- **Non-Task (`eventKind: "non_task"`):** `taskId: null`, `executionGen: null`, `objectId` required non-empty string (`subscriptionId` or `"broker"`). Mixed variants rejected.
- **Pruning Rule:** Prefix-only (`events[0]`). `isOpeningEventPinnedByAttention(e)` is `true` **iff** `e.attentionRel.role === "opening"` AND `ownerAttention` has `a.attentionId === e.attentionRel.attentionId` with `a.resolvedAt === null`. Resolved `ownerAttention` entries prune atomically with their `openingSeq` event. Quota exhaustion while `events[0]` is blocked fails closed (`429`).

---

## 3. Stable `transactionId`, Collision Check & Idempotent Commit 2

- **`transactionId` Generation & Explicit Collision Check:** `utx-<16hex>` (`crypto.randomBytes(8).toString('hex')`), generated at Commit 1. Before Commit 1, Broker **explicitly verifies** `transactionId` does not already exist in `subscriptions.json` (`unpinTransactions`, `tombstones`) or `tasks.json` (`events.correlationId`, `ownerAttention.resolutionTxId`), regenerating on collision.
- **Duplicate Matching & Cross-File Correlation:** Matched by exact `subscriptionId` against `unpinTransactions` and `tombstones`. Stored in `unpinTransactions[].transactionId`, `tombstones[].transactionId`, `ownerAttention[].resolutionTxId`, `subscription.unpinned` `correlationId`, and `consumers[consumerId].lastUnpinTxId`.
- **Persisted Journal States (No `PREPARED`):** `TOMBSTONE_COMMITTED` (Commit 1) -> `ATTENTION_RESOLVED` (Commit 2) -> `CONSUMERS_COMMITTED` (Commit 3) -> *removed after 4-point consistency check* (permanent tombstone retained).
- **Idempotent Commit 2 (`tasks.json`):** Before mutating `tasks.json`, inspect `events` for `eventType === "subscription.unpinned" && correlationId === tx.transactionId` and `ownerAttention` for `tx.attentionId`: if already committed, skip `lastCommittedSeq` increment and event emission and advance journal; if contradictory/missing, **fail closed**; if fresh, atomically resolve `tx.attentionId`, increment `lastCommittedSeq` by `1`, and append one `subscription.unpinned` event.

---

## 4. Temporary File Recovery & 11-Case Crash-Recovery Matrix

- **`.tmp` Naming & Rules:** `.tasks.<pid>.<8hex>.tmp`, `.subscriptions.<pid>.<8hex>.tmp`, `.consumers.<pid>.<8hex>.tmp`. `fs.renameSync(tmp, targetPath)` is the sole commit boundary; orphan `.tmp` files are unlinked on startup (never promoted); missing/corrupt authoritative `.json` with `.tmp` **fails closed**. Process-crash recoverable only (`fsync` not implemented).
- **11-Case Crash-Recovery Matrix:**
  1. *Before Commit 1:* `EXPIRATION_PENDING` intact, no tombstone/tx -> safe retry.
  2. *During Commit 1 `.tmp`:* Unlink `.subscriptions.*.tmp`, pin intact -> safe retry.
  3. *After Commit 1 (`TOMBSTONE_COMMITTED`):* Halt pruning -> run idempotent Commit 2, Commit 3, finalize.
  4. *During Commit 2 `.tmp`:* Unlink `.tasks.*.tmp` -> run idempotent Commit 2, Commit 3, finalize.
  5. *After Commit 2, before journal advance:* Idempotency check detects `subscription.unpinned` (`correlationId === tx.transactionId`) -> skip seq/event, advance to `ATTENTION_RESOLVED`, run Commit 3, finalize.
  6. *After `ATTENTION_RESOLVED`:* Run idempotent Commit 3 (`consumers.json`), finalize.
  7. *During Commit 3 `.tmp`:* Unlink `.consumers.*.tmp` -> run idempotent Commit 3, finalize.
  8. *After Commit 3, before finalization:* Verify 4 pre-removal checks -> clear `tx`.
  9. *During finalization `.tmp`:* Unlink `.subscriptions.*.tmp` -> re-verify & clear `tx`.
  10. *Duplicate Owner request during recovery:* Match exact `subscriptionId` -> drive active `tx` forward or return `200 duplicate: true` if finalized.
  11. *Corrupt / contradictory state:* **Fail closed** (halt pruning, dispatch, and mutations) until explicit Owner recovery.

---

## 5. Quota Impact & Preserved Invariants

- **Quota (`1,048,576 B` Total / `524,288 B` Event Sub-Cap):** `eventFoundationBytes = eventAndAttentionBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (including `unpinTransactions` `~300 B`, permanent tombstones `~250–350 B`, `ownerAttention` `~200 B`), within `currentStateDirBytes + incomingTmpBytes <= 1,048,576 B` peak and `logs <= 2 x 64 KB`.
- **Preserved Invariants:** All `v1.9` invariants (`tasks.json` envelope, `subscriptions.json` sole tombstone store, `consumers.json` independent cursors, prefix-only pruning, Owner-only `ack-failure`, `72h` + `410` -> `EXPIRATION_PENDING`, read-only Pet, Phase 1 8-state machine + 6 stdio MCP tools, and **UNVERIFIED** ChatGPT Work-chat MCP Events eligibility) remain unchanged.
