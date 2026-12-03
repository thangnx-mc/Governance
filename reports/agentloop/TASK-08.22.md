# TASK-08.22 — Shared Event Foundation Specification

- **Date:** 2026-12-04
- **Version:** `1.9` (Revised per `TASK-08.22i`)
- **Scope:** Specification and documentation only (`C:\PROJECT\Governance`). **No implementation, Broker source code, tests, runtime state, or configuration was changed.**
- **Baseline:** `1bf397c4970428882129a53aa21fedc8e0e832a9` (`TASK-08.22h` v1.8), Phase 1 Broker in `C:\PROJECT\broker-test`

---

## Revision History

| Version | Task | Changes |
| :--- | :--- | :--- |
| `1.0` | `TASK-08.22` | Initial Shared Event Foundation specification. |
| `1.1`–`1.8` | `TASK-08.22a`–`h` | Shared `1 MB` / `512 KB` quota, read-only Pet, independent cursors, contiguous ACK, prefix-only pruning, single-envelope `tasks.json`, `72h` + `410` -> `EXPIRATION_PENDING` + Owner-authorized unpinning, `subscriptions.json` tombstones, `(taskId, executionGen)` + `eventId` `ownerAttention`, Owner-only `ack-failure`, conditional `task`/`non_task` schema, `attentionRel`, cross-file unpin protocol. |
| `1.9` | `TASK-08.22i` | Added globally unique **`transactionId` (`utx-<16hex>`)** and cross-file correlation; specified **idempotent Commit 2** (at most one `subscription.unpinned` event via `correlationId === transactionId`, zero duplicate `lastCommittedSeq` increments); **removed unpersisted `PREPARED` state** (`TOMBSTONE_COMMITTED -> ATTENTION_RESOLVED -> CONSUMERS_COMMITTED`); added **11-case crash-recovery matrix** and **`.tmp` recovery rules**. |

---

## Executive Summary

This specification defines a single **Shared Event Foundation** inside Broker serving **Broker / orchestration**, **Governance Pet / Activity Tray**, and **ChatGPT MCP Events**. `tasks.json` (`schemaVersion: 2`) is the authoritative envelope for `tasks`, contiguous `events`, `ownerAttention`, and `lastCommittedSeq`; `subscriptions.json` is the sole authoritative store for subscription state, audit tombstones, and unpin transaction journals; `consumers.json` stores independent consumer cursors. All files share the **`1,048,576`-byte (`1 MB`) `state/` peak quota** (`<= 524,288` bytes / `512 KB` Event Foundation allocation).

---

## 1. Conditional Canonical Event Schema & `attentionRel`

- **Required Common Fields:** `schemaVersion` (`1`), `seq` (`>= 1` monotonic from `lastCommittedSeq`), `eventId` (`evt-<seq>-<8hex>`), `eventKind` (`"task" | "non_task"`), `eventType`, `timestamp`, `attentionRel` (`{ role: "opening" | "related" | "resolution" | "none", attentionId: string | null }`), `payload` (`<= 512` B; never secrets/prompts/raw logs). Optional: `correlationId`, `causationId`, `severity`, `requiresOwnerAction`.
- **Task-Associated (`eventKind: "task"`):** `taskId` required non-empty string, `executionGen` required integer `>= 0`.
- **Non-Task (`eventKind: "non_task"`):** `taskId: null`, `executionGen: null`, `objectId` required non-empty string (`subscriptionId` or `"broker"`). Mixed variants rejected.
- **Pruning Rule:** Prefix-only (`events[0]`). `isOpeningEventPinnedByAttention(e)` is `true` **iff** `e.attentionRel.role === "opening"` AND `ownerAttention` has `a.attentionId === e.attentionRel.attentionId` with `a.resolvedAt === null`. Resolved `ownerAttention` entries prune atomically with their `openingSeq` event. Quota exhaustion while `events[0]` is blocked fails closed (`429`).

---

## 2. Stable Transaction Identity (`transactionId`) & Journal State Machine

### `transactionId` Generation & Correlation
- **Format & Uniqueness:** `utx-<16hex>` (`crypto.randomBytes(8).toString('hex')`), generated once at Commit 1; globally unique across restarts and subscriptions.
- **Duplicate Owner Request Matching:** Keyed by `subscriptionId` against active `unpinTransactions` and permanent `tombstones` in `subscriptions.json`. Duplicate requests reuse the existing `transactionId` (driving forward recovery if active, or returning `200 { ok: true, duplicate: true, transactionId, tombstone }` if finalized).
- **Cross-File Correlation:**
  - `subscriptions.json`: `unpinTransactions[].transactionId` and `tombstones[].transactionId`.
  - `tasks.json`: `ownerAttention[].resolutionTxId` and `subscription.unpinned` event's `correlationId: transactionId` (canonical schema's optional `correlationId`).
  - `consumers.json`: `consumers[consumerId].lastUnpinTxId`.

### Persisted Journal States (No `PREPARED` State)
`PREPARED` is **removed** because it was never durably persisted prior to Commit 1. The journal tracks only persisted states:
`TOMBSTONE_COMMITTED` (Commit 1) -> `ATTENTION_RESOLVED` (Commit 2 + journal advance) -> `CONSUMERS_COMMITTED` (Commit 3 + journal advance) -> *removed on finalization* (permanent `tombstone` retained).

**Pre-Removal Consistency Checks:** Before removing `tx` from `unpinTransactions`, Broker verifies: (1) `tombstones` has `tombstone.transactionId === tx.transactionId`; (2) `subscriptions[tx.subscriptionId]` is `INACTIVE/EXPIRED` with `entitled: false`; (3) `tasks.json` has `attentionId` resolved with `resolutionTxId === tx.transactionId` (or already pruned after `subscription.unpinned` with `correlationId === tx.transactionId`); (4) `consumers[tx.consumerId]` has `entitled === false` and `lastUnpinTxId === tx.transactionId`.

---

## 3. Idempotent Commit 2 Protocol (`tasks.json`)

1. Inspect `tasks.json.events` for `eventType === "subscription.unpinned" && correlationId === tx.transactionId`, and `tasks.json.ownerAttention` for `attentionId === tx.attentionId`.
2. **Already Committed (Replay after crash before journal update):** If `subscription.unpinned` (`correlationId === tx.transactionId`) exists AND `attentionId` is resolved with `resolutionTxId === tx.transactionId` (or already prefix-pruned), **do not** increment `lastCommittedSeq` and **do not** emit another event; advance journal directly to `ATTENTION_RESOLVED`.
3. **Inconsistent / Missing:** If `attentionId` was resolved by a *different* `resolutionTxId`, or `subscription.unpinned` exists while `attentionId` is still unresolved, or `attentionId` is missing without a matching `subscription.unpinned` event -> **fail closed** until Owner recovery.
4. **Fresh Commit 2:** In one atomic `tasks.json` `persist()`, resolve `ownerAttention[tx.attentionId]` (`resolvedAt`, `resolvedBy`, `resolutionReason`, `resolutionTxId: tx.transactionId`), increment `lastCommittedSeq` by `1`, and append one `subscription.unpinned` event (`eventId: evt-<seq>-<8hex>`, `correlationId: tx.transactionId`).

---

## 4. Temporary File Recovery Rules

- **Exact Naming & Ownership:** `.tasks.<pid>.<8hex>.tmp` (`tasks.json`), `.subscriptions.<pid>.<8hex>.tmp` (`subscriptions.json`), `.consumers.<pid>.<8hex>.tmp` (`consumers.json`).
- **Committed vs Incomplete:** `fs.renameSync(tmp, targetPath)` is the sole commit boundary. Any `.tmp` remaining on startup was never renamed and is an incomplete write; the existing `.json` holds the last committed state.
- **Deletion vs Fail-Closed:** Known orphan `.<name>.<pid>.<8hex>.tmp` files are always unlinked on startup (never promoted to `.json`). If the authoritative `.json` is missing or corrupt while a `.tmp` exists (or ambiguous non-tmp artifacts exist), Broker **fails closed** until explicit Owner recovery.
- **Durability Note:** `.tmp` + `renameSync` + forward-recovery journal provides **process-crash recovery**, not OS-crash or hardware power-loss durability (`fsync` is not implemented).

---

## 5. Complete 11-Case Crash-Recovery Matrix

*Normal operation (pruning & dispatch) resumes only after startup finds zero active `unpinTransactions` and all cross-file consistency checks pass.*

| # | Crash / Condition | Authoritative Evidence | Startup Validation | Recovery Action & Idempotency | Pruning & Dispatch Allowed? |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Before Commit 1** | `subscriptions.json` (`EXPIRATION_PENDING`), no tombstone, no tx | All files consistent | None; Owner may retry safely (new `utx` generated) | **Yes** (pin still active) |
| **2** | **During Commit 1 `.tmp` write** | `subscriptions.json` unchanged + `.subscriptions.*.tmp` | `.subscriptions.*.tmp` detected; `subscriptions.json` valid | Unlink orphan `.tmp`; pin intact; retry safe | **Yes** (pin still active) |
| **3** | **After Commit 1** | `subscriptions.json` has tombstone + `txState: TOMBSTONE_COMMITTED` | `tx` valid; `tasks.json` not yet resolved | Halt pruning; run idempotent Commit 2 -> `ATTENTION_RESOLVED` -> Commit 3 -> finalize | **Halted** until finalized |
| **4** | **During Commit 2 `.tmp` write** | `txState: TOMBSTONE_COMMITTED` + `.tasks.*.tmp` | `tasks.json` valid; `.tasks.*.tmp` orphan | Unlink `.tasks.*.tmp`; run idempotent Commit 2 -> advance journal -> Commit 3 -> finalize | **Halted** until finalized |
| **5** | **After Commit 2 succeeds, before journal advances** | `txState: TOMBSTONE_COMMITTED`, **but** `tasks.json` has `subscription.unpinned` (`correlationId === tx.transactionId`) & resolved `attentionId` | Idempotency check detects Commit 2 already committed | **Do not** increment `lastCommittedSeq` or emit duplicate event; advance journal to `ATTENTION_RESOLVED`, run Commit 3, finalize | **Halted** until finalized |
| **6** | **After journal advances to `ATTENTION_RESOLVED`** | `txState: ATTENTION_RESOLVED`, `tasks.json` resolved, `consumers.json` stale | `tasks.json` & `subscriptions.json` match `tx.transactionId` | Run idempotent Commit 3 (`consumers.json`) -> advance journal -> finalize | **Halted** until finalized |
| **7** | **During Commit 3 `.tmp` write** | `txState: ATTENTION_RESOLVED` + `.consumers.*.tmp` | `consumers.json` valid; `.consumers.*.tmp` orphan | Unlink `.consumers.*.tmp`; run idempotent Commit 3 -> advance journal -> finalize | **Halted** until finalized |
| **8** | **After Commit 3 succeeds, before finalization** | `txState: ATTENTION_RESOLVED` (or `CONSUMERS_COMMITTED`), `consumers.json` already has `lastUnpinTxId === tx.transactionId` & `entitled: false` | Consistency check confirms Commits 1–3 all complete | Idempotently verify all 4 pre-removal checks and clear `tx` from `unpinTransactions` | **Halted** until cleared |
| **9** | **During finalization** (`subscriptions.json` `.tmp` write) | `txState: CONSUMERS_COMMITTED` + `.subscriptions.*.tmp` | `subscriptions.json` valid; `.tmp` orphan | Unlink `.tmp`; re-run pre-removal checks and clear `tx` | **Halted** until cleared |
| **10** | **Duplicate Owner request during recovery** | Active `unpinTransactions` or finalized `tombstone` for `subscriptionId` | Match by `subscriptionId` | Reuse `transactionId`; drive recovery to completion (or return `200 duplicate: true` if finalized) | Resumes once finalized |
| **11** | **Corrupt or contradictory tx state** | Invalid JSON, missing `tasks.json` with `.tmp`, mismatched `resolutionTxId`, or orphaned tombstone | Integrity check fails | **Fail closed**; reject mutations/pruning/dispatch until explicit Owner recovery | **No (Fail Closed)** |

---

## 6. Quota Impact & Preserved Invariants

- **Quota (`1,048,576 B` Total / `524,288 B` Event Sub-Cap):** `eventFoundationBytes = eventAndAttentionBytes + size(consumers.json) + size(subscriptions.json) <= 524,288 B` (including `unpinTransactions` `~300 B`, tombstones `~250–350 B`, `ownerAttention` `~200 B`), within `currentStateDirBytes + incomingTmpBytes <= 1,048,576 B` at persistence peak and `logs <= 2 x 64 KB`.
- **Preserved Invariants:** All `v1.8` invariants (`tasks.json` envelope, `subscriptions.json` sole tombstone store, `consumers.json` independent cursors, prefix-only pruning, Owner-only `ack-failure`, `72h` + `410` -> `EXPIRATION_PENDING`, read-only Pet, Phase 1 8-state machine + 6 stdio MCP tools, and **UNVERIFIED** ChatGPT Work-chat MCP Events eligibility) remain unchanged.
