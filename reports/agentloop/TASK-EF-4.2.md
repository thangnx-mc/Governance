# TASK-EF-4.2 — Unpin Transaction & Crash Recovery

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baselines:** `TASK-08.22.md` (v2.0), `TASK-EF-4.0.md`, `TASK-EF-4.0.1.md`, `TASK-EF-4.1.md`, `TASK-EF-4.1.1.md`

---

## 1. Implementation Summary

### 1.1 Owner-Only Unpin Route & Immutable Identity Binding
- **Route:** `POST /subscriptions/:id/unpin` (`implementation/broker/src/broker.js`)
- **Authorization:** Enforces `requireRoles('owner')`; Worker and Pet tokens receive HTTP `403`.
- **Identity Binding:** Bound strictly to exact `subscriptionId` (`^sub-\d+-[0-9a-f]{16}$`), never by `consumerId` alone. Unknown `subscriptionId` returns `404`.
- **Stale Incarnation Rejection:** Operations targeting tombstoned/inactive/expired incarnations (`transitionSubscription`, `recordSubscriptionDelivery`) fail with HTTP `410` (`SUBSCRIPTION_TOMBSTONED`).
- **Re-Registration Isolation:** Re-registering the same `consumerId` after unpinning creates a fresh `sub-<regSeq>-<16hex>` incarnation with snapshot baseline `baselineSeq = lastDeliveredSeq = lastCommittedSeq`, leaving prior tombstones untouched.

### 1.2 Transaction ID Generation & Collision Check
- **Format:** `utx-<16hex>` via `crypto.randomBytes(8).toString('hex')` (`generateUniqueTxId()` in `implementation/broker/src/store.js`).
- **Collision Guard:** Before Commit 1, verifies the candidate `transactionId` does not appear in:
  1. `subscriptions.json` (`unpinTransactions[].transactionId`, `tombstones[].transactionId`, `subscriptions[].unpinTxId`)
  2. `consumers.json` (`consumers[].lastUnpinTxId`)
  3. `tasks.json` (`events[].correlationId`, `ownerAttention[].resolutionTxId`)
  Regenerates on collision without overwriting existing records.

### 1.3 Persisted Unpin Transaction State Machine
- **Pre-flight:** Verifies `sub.state === 'EXPIRATION_PENDING'`, no other active `unpinTransactions` for `sub.consumerId` (`409 UNPIN_RECOVERY_IN_PROGRESS`), and an open `ownerAttention` record (`kind === 'event'`, `objectId === subscriptionId`, `resolvedAt === null`).
- **Commit 1 (`TOMBSTONE_COMMITTED`):** Atomically persists `subscriptions.json` with `sub.state = finalState` (`EXPIRED` or `INACTIVE`), `sub.entitled = false`, `sub.unpinTxId = txId`, an immutable `tombstones` entry (without `secret`), and the `unpinTransactions` journal entry in `TOMBSTONE_COMMITTED`.
- **Commit 2 (`ATTENTION_RESOLVED`):** Idempotently inspects `tasks.json` (`events` for `subscription.unpinned` with `correlationId === tx.transactionId`, and `ownerAttention` for `tx.attentionId`).
  - If already committed for `tx.transactionId`, skips `lastCommittedSeq` increment and event emission and advances the journal.
  - If contradictory or missing `attentionId`, fails closed.
  - If fresh, atomically resolves `tx.attentionId` (`resolutionTxId: tx.transactionId`), increments `lastCommittedSeq` by `1`, and appends one `subscription.unpinned` event (`correlationId: tx.transactionId`), then advances the journal in `subscriptions.json` to `ATTENTION_RESOLVED`.
- **Commit 3 (`CONSUMERS_COMMITTED`):** Idempotently updates `consumers.json` for `tx.consumerId` (`entitled: false`, `subscriptionId: tx.subscriptionId`, `lastUnpinTxId: tx.transactionId`) without altering `pet` or `orch` cursors, then advances the journal in `subscriptions.json` to `CONSUMERS_COMMITTED`.
- **Finalization (4-Point Consistency Check):** Verifies:
  1. `subscriptions[tx.subscriptionId]` (`state === tx.finalState`, `entitled === false`, `unpinTxId === tx.transactionId`) and matching `tombstones` entry.
  2. `ownerAttention` record `tx.attentionId` resolved with `resolutionTxId === tx.transactionId`.
  3. `subscription.unpinned` event present with `objectId === tx.subscriptionId` and `correlationId === tx.transactionId`.
  4. `consumers[tx.consumerId]` present with `lastUnpinTxId === tx.transactionId` and `entitled === false`.
  Only when all 4 checks pass is `tx` removed from `unpinTransactions` (retaining the permanent tombstone).

### 1.4 Startup Recovery, Pruning Halt & Guards
- `loadAndRecover()` cleans up orphan `.(tasks|consumers|subscriptions).*.tmp` files, loads and validates `tasks.json`, `consumers.json`, and `subscriptions.json` (including `tombstones` and `unpinTransactions`), and executes `recoverPendingUnpinTransactions()` before accepting registrations or serving requests.
- `pruneEventsAndAttention()` halts pruning whenever `subscriptionsState.unpinTransactions.length > 0`.
- `registerSubscription()` rejects new registrations for a `consumerId` with `409 UNPIN_RECOVERY_IN_PROGRESS` while an unpin transaction for that `consumerId` is active.
- `transitionSubscription(subId, 'EXPIRATION_PENDING')` opens an `ownerAttention` record and emits `subscription.expiration_pending` (`objectId: subId`).

---

## 2. Crash-Recovery Matrix Verification (All 11 Scenarios)

All 11 scenarios from `TASK-08.22.md` v2.0 were verified in `implementation/broker/test/phase1.test.js` (`EF-4.2`):
1. **Before Commit 1:** `EXPIRATION_PENDING` intact, no tombstone/tx -> safe retry succeeds.
2. **During Commit 1 `.tmp`:** Orphan `.subscriptions.*.tmp` unlinked on startup, pin intact -> safe retry succeeds.
3. **After Commit 1 (`TOMBSTONE_COMMITTED`):** Registration blocked (`409 UNPIN_RECOVERY_IN_PROGRESS`) while active; startup recovery drives Commit 2 -> Commit 3 -> finalization; repeated restarts remain idempotent.
4. **During Commit 2 `.tmp`:** Orphan `.tasks.*.tmp` unlinked on startup -> recovery completes Commit 2, Commit 3, finalization.
5. **After Commit 2, before journal advance:** Idempotent Commit 2 detects `subscription.unpinned` (`correlationId === txId`) -> skips `lastCommittedSeq` increment and event emission, advances to `ATTENTION_RESOLVED`, runs Commit 3, finalizes.
6. **After `ATTENTION_RESOLVED`:** Startup recovery completes Commit 3 and finalizes.
7. **During Commit 3 `.tmp`:** Orphan `.consumers.*.tmp` unlinked on startup -> recovery completes Commit 3 and finalizes.
8. **After Commit 3 (`CONSUMERS_COMMITTED`), before finalization:** Startup verifies 4-point consistency check -> removes `tx`, retains permanent tombstone.
9. **During finalization `.tmp`:** Orphan `.subscriptions.*.tmp` unlinked on startup -> re-verifies 4-point consistency check -> removes `tx`, retains permanent tombstone.
10. **Duplicate Owner request during active recovery:** Matched by exact `subscriptionId`, drives active `tx` forward and returns `{ ok: true, duplicate: true, transactionId, tombstone }`.
11. **Corrupt / contradictory state:** Missing tombstone with `TOMBSTONE_COMMITTED` tx fails closed on startup.

---

## 3. Security, Quota & Regression Verification

- **Security:** `whsec_` secrets are excluded from `tasks.json`, `consumers.json`, `tombstones`, `events`, `broker.log`, and API responses. Unpinning one subscription never resolves unrelated `ownerAttention` records and never modifies `pet` or `orch` cursors.
- **Quota:** `subscriptions.json` (including `unpinTransactions` and `tombstones`), `consumers.json`, and `tasks.json` events/attention remain accounted within the `512 KB` Event Foundation sub-cap and `1 MB` `state/` peak quota.
- **Limitations:** Process-crash recovery relies on atomic `fs.renameSync` and `.tmp` cleanup (`fsync` is not implemented). EF-4.3 outbound webhook delivery remains out of scope.

### Test Command & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `2DF6C6C8FB98F95D93875FE5431C97449B4417A3FF31CA860660D2EBD8412F58` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `B446AA9CEFD10C9EBB7711E261A6B213132CB84EE2C09F955E73A315D860D7AB` | `True` |
| `test/phase1.test.js` | `0976C19A1BD8E226B7D2A5D91742CB800990A9904202BF579C7A2AEA711AB5D6` | `True` |
