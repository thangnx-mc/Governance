# TASK-EF-5.0.4 — Owner Decision Recording & Subscription Boundedness Specification

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `c3e930f941f34e3f36e4a63273ac2a00f8b8ce01` (corrected at `166e80a97b294b3e928e72122a002d746abc0409` / `71f29049afae9870fad74f9aed4602d35fb6b9c9` per `TASK-EF-5.0.5`, and at `00296c96c0c5db82ba9f42a68dc1b9b4420f0a29` per `TASK-EF-5.0.6`)
- **Implementation Baseline:** `e5a4a7d` (`implementation/broker/src/store.js`)
- **Profile:** `C — High-Risk / Security / Architecture` (Documentation & Design Analysis Only)
- **Correction Note (`TASK-EF-5.0.5`):** Replaced the initial `TASK-EF-5.0.4` sizing script (which reused one `wcSub` template with conflicting `EXPIRATION_PENDING` + `unpinTxId`, overlapping IDs, and duplicate `consumerId`) with distinct lifecycle fixtures (`makeActiveSub`, `makeExpiredSub`, `makeTomb`, `makeUtx`), unique IDs/consumers, and full `createStore(tmpDir)` runtime load validation; added `PENDING_VERIFICATION` slot/entitlement rules, atomic `(sub, tombstone)` pruning rules, and raw (`1,024 B`) vs. canonical (`512 B`) UTF-8 `callbackUrl` limits.
- **Correction Note (`TASK-EF-5.0.6`):** Corrected two assumptions in this document: (1) `MAX_UNPIN_TRANSACTIONS` is **not** bounded by `MAX_ACTIVE_SUBSCRIPTIONS` (`10`) because Commit 1 of `unpinSubscription()` (`store.js:1992-2031`) sets `sub.entitled = false` and releases the registration slot immediately, while `registerSubscription()` (`store.js:1446`) only blocks the *same* `consumerId`, allowing distinct consumers to accumulate `> 10` incomplete `unpinTransactions` (`11` demonstrated in `TASK-EF-5.0.6.md`); `MAX_UNPIN_TRANSACTIONS = 10` (`[PROPOSED — PENDING ARCHITECT REVIEW]`) must be enforced as an independent hard limit. (2) Replaced the simplified `268,385 B` `1 MB` peak estimate in Section 2.3 with `persistHook`-instrumented measurements including `tasks.json`, `consumers.json`, `subscriptions.json`, incoming `.tmp`, `2 × 64 KB` logs (`131,072 B`), and simulated `.broker.lock` (`65 B`) across `persist()`, `persistConsumers()`, and `persistSubscriptions()` (`347,142 B` max observed peak in `0`-task crash-boundary fixture; see `TASK-EF-5.0.6.md`).

---

## 1. Owner Decision Record

| Decision | Owner-Approved Policy | Proposed / Pending Architect Review | Explicit Exclusions / Unknowns |
| --- | --- | --- | --- |
| **`DEC-07`** | **Fail-closed** on expired replay cursor (`sinceSeq < oldestAvailableSeq - 1`): return explicit resync-required JSON-RPC error; no silent truncation or implicit continuation. | Exact JSON-RPC error code/data shape (`-32015` / `CURSOR_EXPIRED` with `oldestAvailableSeq`, `highWatermarkSeq`) in `EF-5.1` contract freeze. | — |
| **`DEC-08`** | **Min TTL:** `60,000 ms` (`60s`); **Max TTL:** `259,200,000 ms` (`72h`). | **Default TTL:** `3,600,000 ms` (`1h`); **`refreshBefore`:** `Math.min(300_000, Math.floor(ttlMs * 0.2))` ms. | Pending Architect review & `EF-5.1` implementation/tests. |
| **`DEC-09`** | Hard caps mandatory for active/entitled subscriptions, tombstones, unpin transactions, and `callbackUrl` UTF-8 bytes (byte quotas alone unacceptable). | `MAX_ACTIVE_SUBSCRIPTIONS = 10`, `MAX_TOMBSTONES = 50`, `MAX_UNPIN_TRANSACTIONS = 10`, `MAX_CALLBACK_URL_BYTES = 512` canonical (`1,024 B` raw). | **Worst-case capacity remains `[NOT VERIFIED]`** until `EF-5.1` implements caps & boundary tests pass. |
| **`Authorize EF-5.1`** | **Authorized** within proposed local Broker/MCP scope (`TASK-EF-5.0.1.md` `v2.3` + `DEC-07`–`09`). | Contract freeze pending Architect review of `TASK-EF-5.0.4` + `TASK-EF-5.0.5`. | **Excludes** live external tunnel/platform deployment; `EXT-01`–`EXT-04` remain **`[NOT VERIFIED]`**. |

---

## 2. Quantitative Boundedness Analysis (`store.js` at `e5a4a7d`)

### 2.1 Existing Quotas Inspected (`store.js:31-58, 219-310`)
- **`512 KB` Event Foundation Quota (`524,288 B`):** `computeEventFoundationBytes()` sums `(tasks.json - emptyEnvelope) + consumers.json + subscriptions.json`. Fails closed with `StoreError(429)`.
- **`1 MB` `stateDir` + `.tmp` Peak Quota (`1,048,576 B`):** `dirSizeBytes(stateDir) + temporaryFileBytes <= 1,048,576 B` checked before writing `.tmp` in `persistSubscriptions()`, `persistConsumers()`, and `persist()`. Governs `tasks.json`, `consumers.json`, `subscriptions.json`, `logs/broker.log` + `.1` (`2 x 64 KB = 131,072 B`), `.broker.lock`, and the incoming `.tmp` file.

### 2.2 Reproducible `createStore(tmpDir)`-Validated Sizing Script (`Node.js v24.16.0`, Repo Root)

Execute from `C:\PROJECT\Governance` via PowerShell `@' ... '@ | node -`:

```js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createStore } = require("./implementation/broker/src/store.js");

const b = (v) => Buffer.byteLength(JSON.stringify(v, null, 2) + "\n", "utf8");

const rawUrl = "https://EXAMPLE.invalid/" + "a".repeat(512 - "https://example.invalid/".length);
const canonicalUrl = new URL(rawUrl).toString();
assert.equal(Buffer.byteLength(canonicalUrl, "utf8"), 512);
const maxSecret = "whsec_" + "a".repeat(128);

// 1. Active/Entitled subscription fixture (NO unpinTxId)
const makeActiveSub = (i) => {
  const regSeq = 100 + i;
  return {
    subscriptionId: `sub-${regSeq}-0102030405060708`,
    regSeq,
    consumerId: `act-${String(i).padStart(2, "0")}-${"c".repeat(57)}`,
    callbackUrl: canonicalUrl,
    secret: maxSecret,
    state: "EXPIRATION_PENDING",
    entitled: true,
    baselineSeq: 990,
    lastDeliveredSeq: 990,
    offlineSince: "2026-12-06T00:00:00.000Z",
    expirationPendingAt: "2026-12-09T00:00:00.000Z",
    retryCount: 99,
    nextAttemptAt: "2026-12-06T00:05:00.000Z",
    deliveryHalted: true,
    deliveryHaltedReason: "r".repeat(128),
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z"
  };
};

// 2. Expired/Unpinned subscription fixture (WITH unpinTxId, entitled: false)
const makeExpiredSub = (i) => {
  const regSeq = 200 + i;
  const txId = `utx-01020304050607${String(i).padStart(2, "0")}`;
  return {
    subscriptionId: `sub-${regSeq}-0102030405060708`,
    regSeq,
    consumerId: `exp-${String(i).padStart(2, "0")}-${"c".repeat(57)}`,
    callbackUrl: canonicalUrl,
    secret: maxSecret,
    state: "EXPIRED",
    entitled: false,
    baselineSeq: 900,
    lastDeliveredSeq: 900,
    offlineSince: "2026-12-05T00:00:00.000Z",
    expirationPendingAt: "2026-12-08T00:00:00.000Z",
    retryCount: 0,
    nextAttemptAt: null,
    deliveryHalted: true,
    deliveryHaltedReason: "r".repeat(128),
    unpinTxId: txId,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z"
  };
};

const makeTomb = (i) => {
  const regSeq = 200 + i;
  return {
    subscriptionId: `sub-${regSeq}-0102030405060708`,
    regSeq,
    consumerId: `exp-${String(i).padStart(2, "0")}-${"c".repeat(57)}`,
    transactionId: `utx-01020304050607${String(i).padStart(2, "0")}`,
    finalState: "EXPIRED",
    reason: "r".repeat(128),
    tombstonedAt: "2026-12-06T00:00:00.000Z"
  };
};

const makeUtx = (i) => {
  const regSeq = 200 + i;
  const seq = 990 + i;
  return {
    transactionId: `utx-01020304050607${String(i).padStart(2, "0")}`,
    subscriptionId: `sub-${regSeq}-0102030405060708`,
    consumerId: `exp-${String(i).padStart(2, "0")}-${"c".repeat(57)}`,
    attentionId: `att-${seq}-01020304`,
    txState: "TOMBSTONE_COMMITTED",
    finalState: "EXPIRED",
    reason: "r".repeat(128),
    actorId: "a".repeat(64),
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z"
  };
};

const activeSubs = Array.from({ length: 10 }, (_, i) => makeActiveSub(i));
const expiredSubs = Array.from({ length: 50 }, (_, i) => makeExpiredSub(i));
const tombstones = Array.from({ length: 50 }, (_, i) => makeTomb(i));
const unpinTxs = Array.from({ length: 10 }, (_, i) => makeUtx(i));

const subsStateSteady = {
  schemaVersion: 1,
  lastSubscriptionSeq: 249,
  subscriptions: Object.fromEntries([...activeSubs, ...expiredSubs].map((s) => [s.subscriptionId, s])),
  tombstones,
  unpinTransactions: []
};
const subsStateUpperBound = { ...subsStateSteady, unpinTransactions: unpinTxs };

const makeCons = (cid, entitled, subId = undefined, txId = undefined) => ({
  consumerId: cid,
  ...(subId ? { subscriptionId: subId } : {}),
  ...(txId ? { lastUnpinTxId: txId } : {}),
  entitled,
  state: "ACTIVE",
  lastAckedSeq: 900,
  updatedAt: "2026-12-06T00:00:00.000Z"
});
const consumersObj = Object.fromEntries([
  ...["pet", "orch", "owner"].map((cid) => [cid, makeCons(cid, true)]),
  ...activeSubs.map((s) => [s.consumerId, makeCons(s.consumerId, true)]),
  ...expiredSubs.map((s) => [s.consumerId, makeCons(s.consumerId, false, s.subscriptionId, s.unpinTxId)])
]);

const events = Array.from({ length: 10 }, (_, i) => {
  const seq = 990 + i;
  const subId = `sub-${200 + i}-0102030405060708`;
  return {
    schemaVersion: 1, seq, eventId: `evt-${seq}-01020304`,
    eventKind: "non_task", eventType: "subscription.expiration_pending",
    taskId: null, executionGen: null, objectId: subId,
    timestamp: "2026-12-06T00:00:00.000Z",
    attentionRel: { role: "opening", attentionId: `att-${seq}-01020304` },
    severity: "action_required", requiresOwnerAction: true, payload: { subscriptionId: subId }
  };
});
const ownerAttention = Array.from({ length: 10 }, (_, i) => {
  const seq = 990 + i;
  const subId = `sub-${200 + i}-0102030405060708`;
  return {
    attentionId: `att-${seq}-01020304`, kind: "event",
    openingEventId: `evt-${seq}-01020304`, openingSeq: seq, latestRelatedSeq: seq,
    taskId: null, executionGen: null, objectId: subId, stateAtEmit: "EXPIRATION_PENDING",
    resolvedAt: null, resolvedBy: null, resolutionReason: null, resolutionTxId: null
  };
});
const tasksEnv = { schemaVersion: 2, paused: false, lastCommittedSeq: 999, oldestAvailableSeq: 990, tasks: [], events, ownerAttention };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef505-bound-"));
let postLoadCounts;
try {
  fs.writeFileSync(path.join(tmpDir, "tasks.json"), JSON.stringify(tasksEnv, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(tmpDir, "consumers.json"), JSON.stringify(consumersObj, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(tmpDir, "subscriptions.json"), JSON.stringify(subsStateUpperBound, null, 2) + "\n", "utf8");

  const store = createStore(tmpDir);
  const allSubs = store.listSubscriptions();
  const entitledSubs = allSubs.filter((s) => s.entitled);
  const efSnap = store.getEventFoundationSnapshot();
  const postSubsFile = JSON.parse(fs.readFileSync(path.join(tmpDir, "subscriptions.json"), "utf8"));

  assert.equal(allSubs.length, 60);
  assert.equal(entitledSubs.length, 10);
  assert.equal(postSubsFile.tombstones.length, 50);
  assert.equal(postSubsFile.unpinTransactions.length, 0);
  assert.equal(efSnap.lastCommittedSeq, 1009);
  assert.equal(efSnap.ownerAttention.filter((a) => a.resolvedAt === null).length, 0);

  postLoadCounts = {
    totalSubscriptions: allSubs.length,
    entitledSubscriptions: entitledSubs.length,
    postRecoveryTombstones: postSubsFile.tombstones.length,
    postRecoveryUnpinTxs: postSubsFile.unpinTransactions.length,
    postRecoveryLastSeq: efSnap.lastCommittedSeq,
    postRecoveryEFBytes: efSnap.eventFoundationBytes,
    postRecoveryStateBytes: store.getStateBytes()
  };
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const steadySubsBytes = b(subsStateSteady);
const upperSubsBytes = b(subsStateUpperBound);
const consBytes = b(consumersObj);
console.log({
  perRecord: {
    activeSubBytes: b(activeSubs[0]), expiredSubBytes: b(expiredSubs[0]),
    tombBytes: b(tombstones[0]), utxBytes: b(unpinTxs[0]),
    consActiveBytes: b(consumersObj[activeSubs[0].consumerId]),
    consExpiredBytes: b(consumersObj[expiredSubs[0].consumerId])
  },
  steadyState: { subsBytes: steadySubsBytes, consBytes, remainingEFForEvents: 524288 - steadySubsBytes - consBytes },
  upperBoundPreRecovery: {
    subsBytes: upperSubsBytes, consBytes,
    remainingEFForEvents: 524288 - upperSubsBytes - consBytes,
    oneMbPeakWithSubsTmp: b(tasksEnv) + consBytes + upperSubsBytes + upperSubsBytes
  },
  postLoadCounts
});
```

### 2.3 Observed Outputs & State-Category Distinctions (`Node.js v24.16.0`)
- **Per-Record Sizes (`[MEASURED]`):** `activeSubBytes = 1,373 B`, `expiredSubBytes = 1,379 B`, `tombBytes = 412 B`, `utxBytes = 589 B`, `consActiveBytes = 194 B`, `consExpiredBytes = 286 B`.
- **Category 1 — Valid Reachable Steady-State (`10` active subs, `50` expired subs + `50` completed tombstones, `63` consumers, `0` active `unpinTransactions`):**
  - `subscriptions.json` = **`111,759 B`**; `consumers.json` = **`21,894 B`**.
  - Remaining `512 KB` Event Foundation budget for `events` + `ownerAttention` = **`390,635 B`** (`74.5%` of `524,288 B`).
- **Category 2 — Synthetic Schema-Valid Crash-Boundary Upper Bound (`createStore(tmpDir)` loaded & recovered, exit `0`):**
  - Adds `10` active `TOMBSTONE_COMMITTED` `unpinTransactions` + `10` matching opening events/attention (`subscriptions.json = 118,141 B`, `consumers.json = 21,894 B`, remaining EF for events = **`384,253 B`**; note: the earlier `268,385 B` `1 MB` peak note here omitted `tasks.json`, `2 × 64 KB` logs, and `.broker.lock` — see `TASK-EF-5.0.6.md` for `persistHook`-instrumented `1 MB` peaks across `persist()`, `persistConsumers()`, and `persistSubscriptions()`).
  - `createStore(tmpDir)` passed `loadState()`, `loadConsumers()`, `loadSubscriptions()`, and `recoverPendingUnpinTransactions()` (`totalSubscriptions: 60`, `entitledSubscriptions: 10`, `postRecoveryTombstones: 50`, `postRecoveryUnpinTxs: 0`, `postRecoveryLastSeq: 1009`, `postRecoveryEFBytes: 154,177 B`, `postRecoveryStateBytes: 155,653 B`).
- **Category 3 — Theoretical Impossible Combination (Cannot Coexist):** `50` max-size tasks (`414,709 B`) + full `512 KB` Event Foundation (`524,288 B`) + `.tmp` (`524,288 B`) + logs (`131,072 B`) = `1,594,357 B > 1,048,576 B` — rejected by `1 MB` `stateDir` + `.tmp` peak quota (`HTTP 429`).
- **Unverified Limitations (`[NOT VERIFIED]`):** Proposed `EF-5.1` fields (`mcpSubscriptionId`, `identityTuple`, `verificationDeadlineAt`, `verifiedAt`, `refreshBefore`, `ttlMs`, `unsubscribedAt`) are not finalized in `store.js`, and logical `stat.size` does not bound physical filesystem cluster slack.

---

## 3. Recommended Bounds & Lifecycle Specifications (`[PROPOSED — PENDING ARCHITECT REVIEW]`)

| Parameter | Recommended Value | Lifecycle / Retention / Rejection Specification |
| --- | --- | --- |
| `MAX_ACTIVE_SUBSCRIPTIONS` | **`10`** occupied slots (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`, `PENDING_VERIFICATION`) | **`PENDING_VERIFICATION` Clarification:** Consumes `1` of `10` registration slots, is **not** in `ENTITLED_STATES`, pins retention only until `verificationDeadlineAt`, and releases the slot on `VERIFICATION_FAILED` without creating a tombstone or `unpinTransaction` (`VERIFICATION_FAILED` entries pruned FIFO / bounded `<= 10`). Reject slot `>= 10` with `HTTP 429` (`SUBSCRIPTION_CAPACITY_REACHED`). |
| `MAX_TOMBSTONES` | **`50`** tombstones | Only **completed** tombstones (no matching active `unpinTransactions` entry) may be pruned. Pruning removes **both** the oldest completed tombstone and its paired expired/inactive `subscriptions[id]` entry atomically (preserving `store.js:602-609` and crash recovery). Active `unpinTransactions` protect their matching `(sub, tombstone)` pair; if all `50` are transaction-pinned, fail closed with `HTTP 429` (`TOMBSTONE_CAPACITY_PINNED`). |
| `MAX_UNPIN_TRANSACTIONS` | **`10`** active transactions (`[PROPOSED]`) | **Independent hard limit** (NOT bounded by `MAX_ACTIVE_SUBSCRIPTIONS` because Commit 1 releases the registration slot while `store.js:1446` only blocks the same `consumerId`). Enforce `unpinTransactions.length >= 10` before Commit 1 (`store.js:1968`) with `StoreError(429, 'UNPIN_TRANSACTION_CAPACITY_REACHED')`; preserve idempotent `activeTx` retry (`store.js:1933-1945`) and `recoverPendingUnpinTransactions()` (`store.js:1922-1926`); cleared at Commit 4 (`store.js:1914`). See `TASK-EF-5.0.6.md` for saturation/deadlock analysis. |
| `MAX_CALLBACK_URL_BYTES` | **`1,024 B` raw / `512 B` canonical UTF-8** | Check `Buffer.byteLength(rawInput, 'utf8') <= 1024` before `new URL(...)`, then `Buffer.byteLength(parsedUrl.toString(), 'utf8') <= 512` (UTF-8 bytes, not JS `.length`). Reject violations with `StoreError(400)`. |
| Default TTL & `refreshBefore` (`DEC-08`) | Default: **`3,600,000 ms` (`1h`)**; `refreshBefore`: **`min(300_000, floor(ttlMs * 0.2))`** | Within Owner-approved `60,000 ms`–`259,200,000 ms`; reject out-of-range/non-integer `ttlMs` with `-32602 Invalid params` / `HTTP 400`. |

---

## 4. Required `EF-5.1` Test Obligations (`AC-06`)

1. **`DEC-07`:** `events/subscribe` with expired `cursor < oldestAvailableSeq - 1` returns explicit fail-closed JSON-RPC resync error without creating a subscription or truncating events.
2. **`DEC-08`:** `ttlMs` boundaries (`59,999` rejected `400`/`-32602`; `60,000` & `259,200,000` accepted; `259,200,001` rejected; omitted defaults to `3,600,000`; `refreshBefore` matches policy; expired TTL releases retention pin).
3. **`DEC-09`:** `10` active/pending-verification slots succeed, `11th` fails `429`; `VERIFICATION_FAILED` frees slot without creating a tombstone; `1,024 B` raw / `512 B` canonical UTF-8 multi-byte `callbackUrl` boundary checks (`400`); `51st` tombstone atomically prunes oldest completed `(sub, tombstone)` pair while passing `loadSubscriptions()` on restart; active `unpinTransactions` protect matching records (`429` if all pinned); `512 KB` / `1 MB` quotas still fail closed.

---

## 5. Changed-File Inventory & Git Evidence

- **Modified:** `docs/DECISIONS.md`, `docs/REQUIREMENTS.md`, `docs/TESTING_AND_EVIDENCE.md`.
- **Created:** `reports/agentloop/TASK-EF-5.0.4.md` (corrected in `TASK-EF-5.0.5`), `reports/agentloop/TASK-EF-5.0.5.md`.
- **Unmodified:** `implementation/` (`0` changes), `TASK-EF-5.0.1.md`, `TASK-EF-5.0.3.md`, and all prior historical reports (`git diff --check` exited `0`).
