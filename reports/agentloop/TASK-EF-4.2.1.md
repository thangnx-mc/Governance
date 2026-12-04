# TASK-EF-4.2.1 — Unpin Identity-Binding & Recovery Integrity Fix

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baselines:** `TASK-08.22.md` (v2.0), `TASK-EF-4.2.md`, commit `069b854`

---

## 1. Root Cause

In `EF-4.2` (commit `069b854`), `driveUnpinTransaction()` and `verifyFourPointConsistency()` in `implementation/broker/src/store.js` did not enforce full cross-record identity binding before advancing recovery:
1. Owner Attention was looked up by `tx.attentionId` without verifying `att.kind === 'event'`, `att.objectId === tx.subscriptionId`, or the existence of a valid opening event belonging to `tx.subscriptionId`.
2. Commit 3 did not verify `tx.consumerId === sub.consumerId` before updating `consumers.json`.
3. `verifyFourPointConsistency()` did not independently verify all subscription, tombstone, Owner Attention, opening/resolution event, and consumer identity relationships.
4. `loadSubscriptions()` did not check duplicate tombstone/transaction IDs or cross-record correspondence between `unpinTransactions`, `tombstones`, and `subscriptions`.

---

## 2. Exact Identity Invariants Enforced

### 2.1 `validateUnpinTransactionIdentity(tx)`
Executed before Commit 2, before Commit 3, and inside `verifyFourPointConsistency(tx)`:
- **Subscription:** `sub = subscriptions[tx.subscriptionId]` exists with `sub.subscriptionId === tx.subscriptionId`, `tx.consumerId === sub.consumerId`, `sub.unpinTxId === tx.transactionId`, `sub.state === tx.finalState`, `sub.entitled === false`.
- **Tombstone:** Exactly one tombstone for `tx.subscriptionId` exists with matching `subscriptionId`, `consumerId === sub.consumerId`, `regSeq === sub.regSeq`, `transactionId === tx.transactionId`, and `finalState === tx.finalState`.
- **Owner Attention:** `att` matches `attentionId === tx.attentionId`, `kind === 'event'`, `objectId === tx.subscriptionId`, and has a valid opening event (`eventId === att.openingEventId`, `seq === att.openingSeq`, `eventKind === 'non_task'`, `objectId === tx.subscriptionId`, `attentionRel.role === 'opening'`, `attentionRel.attentionId === tx.attentionId`). If already resolved, `att.resolutionTxId === tx.transactionId`.

### 2.2 `validateResolutionEventForTx(evt, tx)` (Commit 2, Commit 3, Finalization)
- Verifies `eventKind === 'non_task'`, `eventType === 'subscription.unpinned'`, `objectId === tx.subscriptionId`, `correlationId === tx.transactionId`, `attentionRel.role === 'resolution'`, `attentionRel.attentionId === tx.attentionId`, and `payload.subscriptionId === tx.subscriptionId && payload.consumerId === tx.consumerId`.
- Rejects multiple events sharing `correlationId === tx.transactionId` and fails closed on any contradictory state without emitting a second resolution event.

### 2.3 Commit 3 & 4-Point Consistency Check
- Commit 3 updates only `targetConsumerId = sub.consumerId` (`=== tx.consumerId`), never modifying `pet` or `orch` cursors.
- `verifyFourPointConsistency(tx)` independently verifies `validateUnpinTransactionIdentity(tx)`, resolved `ownerAttention` (`resolutionTxId === tx.transactionId`), single `validateResolutionEventForTx` event, and `consumers[tx.consumerId]` (`consumerId === sub.consumerId`, `subscriptionId === tx.subscriptionId`, `lastUnpinTxId === tx.transactionId`, `entitled === false`).

### 2.4 `loadSubscriptions()` Persisted-State Validation
- Rejects duplicate `tombstones` (`subscriptionId` or `transactionId`) and duplicate `unpinTransactions` (`transactionId` or `subscriptionId`).
- Verifies tombstone-to-subscription and transaction-to-subscription/tombstone correspondence.
- Preserves valid finalized historical tombstones whose `unpinTransactions` journal entry has already been removed.

---

## 3. Corruption & Recovery Regression Tests (`EF-4.2.1`)

All 9 required corruption/recovery scenarios were added to `implementation/broker/test/phase1.test.js` (`EF-4.2.1`) and verified to fail closed on startup without mutating `tasks.json`, `consumers.json`, unrelated Owner Attention records, or unrelated consumer cursors:
1. Transaction `attentionId` changed to an unrelated open task attention.
2. Transaction `attentionId` changed to another subscription's attention.
3. Transaction `consumerId` changed to another consumer (`pet`).
4. Tombstone `consumerId` or `regSeq` mismatches the subscription.
5. Tombstone `finalState` mismatches the transaction.
6. Subscription `state` mismatches transaction `finalState`.
7. Existing resolution event has the wrong `attentionRel.attentionId`.
8. Existing resolution event has the wrong `objectId` or `payload.consumerId`.
9. Already-resolved attention references a different `resolutionTxId`.

---

## 4. Full Regression Results & Source Mirror Hashes

### Test Command & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `2DF6C6C8FB98F95D93875FE5431C97449B4417A3FF31CA860660D2EBD8412F58` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `25F6C08603E1E6DFBEEA99C61BB66190C7AF3F6CA212A64D242966949AA7C1A7` | `True` |
| `test/phase1.test.js` | `F51AA2E9B6F8D0475DC12A4C00AEAA428D8C8532728E5324310976ED7C242CBB` | `True` |
