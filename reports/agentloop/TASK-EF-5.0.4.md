# TASK-EF-5.0.4 — Owner Decision Recording & Subscription Boundedness Specification

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `c3e930f941f34e3f36e4a63273ac2a00f8b8ce01`
- **Implementation Baseline:** `e5a4a7d` (`implementation/broker/src/store.js`)
- **Profile:** `C — High-Risk / Security / Architecture` (Documentation & Design Analysis Only)
- **Governance:** Executed by Antigravity; independent Architect review of this commit determines whether the `EF-5.1` contract can be frozen. Owner final acceptance and `EF-5.1` completion remain separate.

---

## 1. Owner Decision Record

| Decision | Owner-Approved Policy | Proposed / Pending Architect Review | Explicit Exclusions / Unknowns |
| --- | --- | --- | --- |
| **`DEC-07`** | **Fail-closed** on expired replay cursor (`sinceSeq < oldestAvailableSeq - 1`): return explicit resync-required JSON-RPC error; no silent truncation or implicit continuation. | Exact JSON-RPC error code/data shape (`-32015` / `CURSOR_EXPIRED` with `oldestAvailableSeq`, `highWatermarkSeq`) in `EF-5.1` contract freeze. | — |
| **`DEC-08`** | **Min TTL:** `60,000 ms` (`60s`); **Max TTL:** `259,200,000 ms` (`72h`). | **Default TTL:** `3,600,000 ms` (`1h`); **`refreshBefore`:** `Math.min(300_000, Math.floor(ttlMs * 0.2))` ms. | Pending Architect review & `EF-5.1` implementation/tests. |
| **`DEC-09`** | Hard caps mandatory for active/entitled subscriptions, tombstones, unpin transactions, and `callbackUrl` UTF-8 bytes (byte quotas alone unacceptable). | `MAX_ACTIVE_SUBSCRIPTIONS = 10`, `MAX_TOMBSTONES = 50`, `MAX_UNPIN_TRANSACTIONS = 10`, `MAX_CALLBACK_URL_BYTES = 512`. | **Worst-case capacity remains `[NOT VERIFIED]`** until `EF-5.1` implements caps & boundary tests pass. |
| **`Authorize EF-5.1`** | **Authorized** within proposed local Broker/MCP scope (`TASK-EF-5.0.1.md` `v2.3` + `DEC-07`–`09`). | Contract freeze pending Architect review of `TASK-EF-5.0.4`. | **Excludes** live external tunnel/platform deployment; `EXT-01`–`EXT-04` remain **`[NOT VERIFIED]`**. |

---

## 2. Quantitative Boundedness Analysis (`store.js` at `e5a4a7d`)

### 2.1 Existing Quotas Inspected (`store.js:31-58, 219-310`)
- **`512 KB` Event Foundation Quota (`524,288 B`):** `computeEventFoundationBytes()` sums `(tasks.json - emptyEnvelope) + consumers.json + subscriptions.json`. Governs `events`, `ownerAttention`, `consumers`, `subscriptions`, `tombstones`, and `unpinTransactions`. Fails closed with `StoreError(429)`.
- **`1 MB` `stateDir` + `.tmp` Peak Quota (`1,048,576 B`):** `dirSizeBytes(stateDir) + temporaryFileBytes <= 1,048,576 B` checked before writing `.tmp` in `persistSubscriptions()`, `persistConsumers()`, and `persist()`. Governs **all** persisted files (`tasks.json` including up to `50` `8 KB` tasks, `consumers.json`, `subscriptions.json`, `logs/broker.log` + `.1` up to `2 x 64 KB = 131,072 B`, `.broker.lock`, and the incoming `.tmp` file).

### 2.2 Reproducible Worst-Case Sizing Script (`Node.js v24.16.0`, Repo Root)

```js
const b = (v) => Buffer.byteLength(JSON.stringify(v, null, 2) + "\n", "utf8");
const maxUrl = "https://example.invalid/" + "a".repeat(512 - "https://example.invalid/".length);
const maxSecret = "whsec_" + "a".repeat(128);
const wcSub = {
  subscriptionId: "sub-999-0102030405060708", regSeq: 999, consumerId: "c".repeat(64),
  callbackUrl: maxUrl, secret: maxSecret, state: "EXPIRATION_PENDING", entitled: true,
  baselineSeq: 999999, lastDeliveredSeq: 999999, offlineSince: "2026-12-06T00:00:00.000Z",
  expirationPendingAt: "2026-12-09T00:00:00.000Z", retryCount: 99, nextAttemptAt: "2026-12-06T00:05:00.000Z",
  deliveryHalted: true, deliveryHaltedReason: "r".repeat(128), unpinTxId: "utx-0102030405060708",
  createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z"
};
const wcTomb = {
  subscriptionId: "sub-999-0102030405060708", regSeq: 999, consumerId: "c".repeat(64),
  transactionId: "utx-0102030405060708", finalState: "EXPIRED", reason: "r".repeat(128),
  tombstonedAt: "2026-12-06T00:00:00.000Z"
};
const wcUtx = {
  transactionId: "utx-0102030405060708", subscriptionId: "sub-999-0102030405060708",
  consumerId: "c".repeat(64), attentionId: "att-999999-01020304", txState: "TOMBSTONE_COMMITTED",
  finalState: "EXPIRED", reason: "r".repeat(128), actorId: "a".repeat(64),
  createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z"
};
const wcCons = {
  consumerId: "c".repeat(64), subscriptionId: "sub-999-0102030405060708",
  lastUnpinTxId: "utx-0102030405060708", entitled: false, state: "ACTIVE",
  lastAckedSeq: 999999, registeredAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z"
};
const subs10 = Object.fromEntries(Array.from({ length: 10 }, (_, i) => {
  const id = `sub-${100 + i}-0102030405060708`;
  return [id, { ...wcSub, subscriptionId: id, regSeq: 100 + i }];
}));
const tombs50 = Array.from({ length: 50 }, (_, i) => ({
  ...wcTomb, subscriptionId: `sub-${100 + i}-0102030405060708`, regSeq: 100 + i,
  transactionId: `utx-01020304050607${String(i).padStart(2, "0")}`
}));
const utx10 = Array.from({ length: 10 }, (_, i) => ({
  ...wcUtx, subscriptionId: `sub-${100 + i}-0102030405060708`,
  transactionId: `utx-01020304050607${String(i).padStart(2, "0")}`
}));
const subsFile10_50_10 = { schemaVersion: 1, lastSubscriptionSeq: 150, subscriptions: subs10, tombstones: tombs50, unpinTransactions: utx10 };
const cons13 = Object.fromEntries(Array.from({ length: 13 }, (_, i) => {
  const cid = i < 3 ? ["pet", "orch", "owner"][i] : `consumer-${String(i).padStart(2, "0")}-${"c".repeat(52)}`;
  return [cid, { ...wcCons, consumerId: cid }];
}));
const maxTask = {
  id: "tsk-010203040506", idempotencyKey: "idem-010203040506", requestId: "req-010203040506",
  state: "COMPLETED", executionGen: 1, leaseExpiresAt: null, cancelAckAt: null,
  summary: "s".repeat(4096), resultSummary: "r".repeat(3815),
  createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z"
};
const tasksOnlyEnv = { schemaVersion: 2, paused: false, lastCommittedSeq: 1000, oldestAvailableSeq: 1001, tasks: Array(50).fill(maxTask), events: [], ownerAttention: [] };
console.log({
  urlBytes: Buffer.byteLength(maxUrl, "utf8"),
  wcSubBytes: b(wcSub), wcTombBytes: b(wcTomb), wcUtxBytes: b(wcUtx), wcConsBytes: b(wcCons),
  subsFile_10_50_10_Bytes: b(subsFile10_50_10), consFile_13_Bytes: b(cons13),
  tasks50OnlyEnvBytes: b(tasksOnlyEnv),
  remainingEFForEvents_10_50_10: 524288 - b(subsFile10_50_10) - b(cons13)
});
```

### 2.3 Observed Outputs & Quota Findings (`[CALCULATED]` / `[MEASURED]`)
- **Realistic Worst-Case Records (`e5a4a7d` schema + `512 B` URL + `134 B` secret):** `wcSubBytes = 1,418 B`, `wcTombBytes = 412 B`, `wcUtxBytes = 592 B`, `wcConsBytes = 335 B`.
- **`512 KB` Event Foundation Competition (`10` subs, `50` tombstones, `10` unpinTransactions, `13` consumers):**
  - `subscriptions.json` = **`44,261 B`** (`8.4%` of `512 KB`); `consumers.json` = **`5,155 B`** (`1.0%` of `512 KB`).
  - Remaining Event Foundation budget for `events` + `ownerAttention` = **`474,872 B`** (`90.6%` of `512 KB`), vs. `430,906 B` if `20` subs (`subsFile_20_50_20 = 65,941 B`) were allowed.
- **`1 MB` `stateDir` + `.tmp` Peak Interaction:** `50` max-size tasks alone occupy **`414,709 B`** inside `tasks.json`, and `logs` occupy up to **`131,072 B`**. Because `tasks.json` (`tasks` + `events` + `ownerAttention`) coexists with its incoming `.tasks.*.tmp` during `persist()` (`1,594,357 B > 1,048,576 B` if both `tasks` and `EF` maxed simultaneously), the `1 MB` `.tmp` peak check rejects `HTTP 429` before individual caps sum to `1 MB`.
- **What Current Evidence Cannot Prove (`[NOT VERIFIED]`):**
  1. Proposed `EF-5.1` fields (`mcpSubscriptionId`, `identityTuple`, `verificationDeadlineAt`, `verifiedAt`, `refreshBefore`, `ttlMs`, `unsubscribedAt`) are not yet finalized in `store.js`, so their exact byte impact (~`+250–350 B`/sub estimated) must be measured after `EF-5.1` implementation.
  2. Logical `stat.size` does not bound physical filesystem cluster slack.

---

## 3. Recommended Bounds & Policy Table (`[PROPOSED — PENDING ARCHITECT REVIEW]`)

| Parameter | Recommended Value | Quantitative Basis & Margin | Rejection / Pruning Behavior |
| --- | --- | --- | --- |
| `MAX_ACTIVE_SUBSCRIPTIONS` | **`10`** entitled subs (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`, `PENDING_VERIFICATION`) | Caps active subs + `10` unpin txs + `50` tombs at `44,261 B` (`8.4%` of `512 KB`), leaving `90.6%` for events/attention. | Reject registration `>= 10` with `HTTP 429` (`SUBSCRIPTION_CAPACITY_REACHED`). |
| `MAX_TOMBSTONES` | **`50`** tombstones (`~20.6 KB` worst-case) | `50 * 412 B` + indent `~22 KB` (`4.2%` of `512 KB`). | FIFO-prune oldest **completed** `(sub, tombstone)` pair (no active `utx`) atomically to preserve `loadSubscriptions()` `store.js:602-609`; `HTTP 429` if all `50` are active-tx pinned. |
| `MAX_UNPIN_TRANSACTIONS` | **`10`** active transactions (`~6 KB`) | Matches `MAX_ACTIVE_SUBSCRIPTIONS` (at most `1` active unpin per entitled sub, `store.js:1966`). | Cleared automatically at Commit 4 (`store.js:1914`); fail closed `HTTP 429`/`409` if `>= 10`. |
| `MAX_CALLBACK_URL_BYTES` | **`512 B` UTF-8** | Bounds `wcSubBytes` to `1,418 B` (`e5a4a7d` schema) and prevents URL-bloat quota DoS. | Reject in `registerSubscription()` with `StoreError(400, 'callbackUrl exceeds 512 byte limit.')`. |
| Default TTL & `refreshBefore` (`DEC-08`) | Default: **`3,600,000 ms` (`1h`)**; `refreshBefore`: **`min(300_000, floor(ttlMs * 0.2))`** | Within Owner-approved `60,000 ms`–`259,200,000 ms`; bounds orphaned retention pins to `1h` by default while allowing `20%` (`<=5m`) refresh window. | Reject out-of-range or non-integer `ttlMs` with `-32602 Invalid params` / `HTTP 400`. |

---

## 4. Required `EF-5.1` Test Obligations (`AC-06`)

1. **`DEC-07`:** `events/subscribe` with expired `cursor < oldestAvailableSeq - 1` returns explicit fail-closed JSON-RPC resync error; no `subscription` created and no silent truncation; valid `cursor >= oldestAvailableSeq - 1` succeeds.
2. **`DEC-08`:** `ttlMs` boundaries (`59,999` rejected `400`/`-32602`; `60,000` accepted; `259,200,000` accepted; `259,200,001` rejected; omitted defaults to `3,600,000`; `refreshBefore` matches policy; expired TTL stops pinning `events`).
3. **`DEC-09`:** `10` active subs succeed, `11th` fails `429`; `512 B` `callbackUrl` succeeds, `513 B` UTF-8 (including multi-byte UTF-8) fails `400`; `51st` tombstone prunes oldest completed `(sub, tombstone)` pair while passing `loadSubscriptions()` on restart; `unpinTransactions` bounded at `10`; `512 KB` / `1 MB` quota checks still fail closed (`429`).

---

## 5. Changed-File Inventory & Acceptance Evidence

- **Modified:** `docs/DECISIONS.md`, `docs/REQUIREMENTS.md`, `docs/TESTING_AND_EVIDENCE.md`.
- **Created:** `reports/agentloop/TASK-EF-5.0.4.md`.
- **Unmodified:** `implementation/` (`0` changes), `TASK-EF-5.0.1.md`, `TASK-EF-5.0.3.md`, and all historical reports (`git diff --name-only` verified pre-commit; `git diff --check` exited `0`).
- **Git Verification:** Committed and pushed to `origin/main` (`HEAD == origin/main`, clean working tree).
