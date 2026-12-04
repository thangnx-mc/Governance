# TASK-EF-4.2.2 — Unpin Recovery vs Event Retention Compatibility

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baselines:** `TASK-08.22.md` (v2.0), `TASK-EF-4.2.md`, `TASK-EF-4.2.1.md`, commit `7971ef9`

---

## 1. Root Cause & Fix

### 1.1 Root Cause
During `loadAndRecover()` in `implementation/broker/src/store.js`, when `RUNNING`/`CANCELLING` tasks were reconciled to `INTERRUPTED` (or v1->v2 migration occurred), `commitEnvelope(state)` -> `pruneEventsAndAttention()` was invoked **before** `loadConsumers()` and `loadSubscriptions()` ran. Because `subscriptionsState.unpinTransactions` was still empty (`[]`) at that point, `pruneEventsAndAttention()` could prune a resolved Owner Attention record and its opening event if all entitled consumer watermarks had advanced past that opening event, causing subsequent `recoverPendingUnpinTransactions()` -> `validateUnpinTransactionIdentity()` to fail.

### 1.2 Fixes Implemented (`implementation/broker/src/store.js`)
1. **Load Consumers & Subscriptions Before Startup Reconciliation Commit (`loadAndRecover`):**
   - Set `lastCommittedSeq = state.lastCommittedSeq` and call `loadConsumers()` and `loadSubscriptions(hasSubTmps)` **before** `if (changed) commitEnvelope(state)`, ensuring `subscriptionsState.unpinTransactions`, `subscriptions`, and `consumers` are all populated before any startup `commitEnvelope()` or `pruneEventsAndAttention()` runs.
2. **Defense-in-Depth Active Transaction Pinning (`isEventPinnedByActiveUnpinTx` & `pruneEventsAndAttention`):**
   - `pruneEventsAndAttention()` continues to halt pruning whenever `subscriptionsState.unpinTransactions.length > 0`.
   - Added `isEventPinnedByActiveUnpinTx(evt)` inside the pruning loop to explicitly pin any event whose `correlationId === tx.transactionId`, `attentionRel.attentionId === tx.attentionId`, or `eventKind === 'non_task' && objectId === tx.subscriptionId` for any active `tx` in `unpinTransactions`.
   - Once `tx` passes `verifyFourPointConsistency(tx)` and is removed from `unpinTransactions`, normal prefix-only pruning resumes according to existing watermark and retention rules.

---

## 2. Regression Tests (`EF-4.2.2`)

Added `EF-4.2.2` in `implementation/broker/test/phase1.test.js` with `> 500` events (`openingSeq === 1`), `pet`, `orch`, and an active push subscription `subActive` all advanced to `lastCommittedSeq`, and an unrelated open task attention after `openingSeq`:
- **Normal Commit 2 execution:** Unpin completes without losing opening event/attention evidence; after finalization, normal prefix pruning advances `oldestAvailableSeq > openingSeq` and atomically prunes the resolved attention while preserving the unrelated open task attention.
- **Crash after Commit 2 event persistence (before `ATTENTION_RESOLVED` journal) with a `RUNNING` task on restart:** `loadAndRecover()` reconciles `RUNNING -> INTERRUPTED` without pruning `openingSeq`, recovers `tx` without duplicating `subscription.unpinned`, and allows prefix pruning after finalization.
- **Crash after `ATTENTION_RESOLVED` journal persistence:** Restart completes Commit 3 and finalization without sequence increment or duplicate event; prefix pruning resumes after finalization.
- **Crash after Commit 3 / before final journal removal (`CONSUMERS_COMMITTED`):** Restart completes 4-point consistency check and finalization without sequence increment; prefix pruning resumes after finalization.

---

## 3. Full Regression Results & Source Mirror Hashes

### Test Command & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `2DF6C6C8FB98F95D93875FE5431C97449B4417A3FF31CA860660D2EBD8412F58` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `996BCF02B34A8A8559C51842EA40328A87207790B7F203961461F1387B686E99` | `True` |
| `test/phase1.test.js` | `0857ACFB9B9EECCE2491229B099430BC9E74DC23255C5469BFF6E4CF23C95D1E` | `True` |
