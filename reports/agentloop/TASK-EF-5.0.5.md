# TASK-EF-5.0.5 — Correct Subscription Capacity Fixtures & Validate Reachable State

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `166e80a97b294b3e928e72122a002d746abc0409`
- **Implementation Baseline:** `e5a4a7d` (`implementation/broker/src/store.js`)
- **Profile:** `C — High-Risk / Security / Architecture` (Documentation-Only Correction)

---

## 1. Findings Addressed

1. **Separated mutually exclusive lifecycle fixtures (`AC-01`, `AC-02`):** Replaced `wcSub` with `makeActiveSub` (`EXPIRATION_PENDING`, `entitled: true`, no `unpinTxId`, unique `sub-100..109` & `act-00..09`) and `makeExpiredSub` (`EXPIRED`, `entitled: false`, matching `unpinTxId`, unique `sub-200..249` & `exp-00..49`), matching `makeTomb` (`regSeq: 200..249`) and `makeUtx` (`utx-0102030405060700..09` + open `event`-kind `ownerAttention` `att-990..999`).
2. **Runtime `createStore(tmpDir)` validation (`AC-03`, `AC-09`):** Executed the complete script on Node.js `v24.16.0` (`exit 0`), seeding `tasks.json`, `consumers.json` (`63` consumers), and `subscriptions.json` (`60` subs, `50` tombstones, `10` active `unpinTransactions`), invoking `createStore(tmpDir)`, and asserting `totalSubscriptions: 60`, `entitledSubscriptions: 10`, `postRecoveryTombstones: 50`, `postRecoveryUnpinTxs: 0`, `postRecoveryLastSeq: 1009`, `postRecoveryEFBytes: 154,177`, `postRecoveryStateBytes: 155,653`.
3. **Recalculated quota competition (`AC-04`):** `activeSubBytes = 1,373 B`, `expiredSubBytes = 1,379 B`, `tombBytes = 412 B`, `utxBytes = 589 B`. Steady-state (`10` active, `50` expired + `50` completed tombstones, `63` consumers) uses `subsBytes = 111,759 B`, `consBytes = 21,894 B`, leaving `390,635 B` (`74.5%` of `512 KB`) for events/attention; crash-boundary upper bound (`+10` active `unpinTransactions`) uses `subsBytes = 118,141 B`, leaving `384,253 B` (`1 MB` peak with `subscriptions.json` `.tmp` = `268,385 B`).
4. **Pending-verification, tombstone/unpin pruning, & URL bounds (`AC-05`–`AC-08`):** Clarified `PENDING_VERIFICATION` slot occupancy vs. bounded-lease retention (`VERIFICATION_FAILED` frees slot without tombstone), atomic `(sub, tombstone)` pair pruning protecting active-tx pairs (`429` if all pinned), and `1,024 B` raw / `512 B` canonical UTF-8 `callbackUrl` checks; preserved all Owner-approved vs. proposed distinctions.

---

## 2. Changed Files & Git Verification

- **Modified:** `reports/agentloop/TASK-EF-5.0.4.md`, `docs/TESTING_AND_EVIDENCE.md`.
- **Created:** `reports/agentloop/TASK-EF-5.0.5.md`.
- **Unmodified:** `implementation/` (`0` changes), all prior historical reports (`git diff --name-only` verified pre-commit; `git diff --check` exited `0`).
