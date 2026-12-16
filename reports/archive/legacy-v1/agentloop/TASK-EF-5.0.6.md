# TASK-EF-5.0.6 — Validate Independent Unpin Bound & Atomic Storage Peak

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `71f29049afae9870fad74f9aed4602d35fb6b9c9`
- **Parent Task:** `TASK-EF-5.0.5`
- **Implementation Baseline:** `e5a4a7d` (`implementation/broker/src/store.js`)
- **Profile:** `C — High-Risk / Security / Architecture` (Documentation & Evidence Correction Only; No EF-5.1 Implementation)

---

## 1. AC-01 — Proof of Independent Unpin Transaction Boundedness

### 1.1 Source Inspection (`implementation/broker/src/store.js` at `e5a4a7d`)
- **`registerSubscription()` (`store.js:1436-1520`):**
  - Line `1446`: `if (subscriptionsState.unpinTransactions.some((tx) => tx && tx.consumerId === consumerId)) throw new StoreError(409, 'UNPIN_RECOVERY_IN_PROGRESS');`
  - Lines `1449-1453`: Rejects only if the **same `consumerId`** already has an entry in `ENTITLED_STATES`.
  - Different `consumerId` values are **not** blocked by `unpinTransactions` belonging to other consumers.
- **`unpinSubscription()` (`store.js:1928-2042`):**
  - Lines `1933-1945`: Checks if `activeTx` already exists for `subscriptionId` and drives it idempotently.
  - Line `1966`: Checks `unpinTransactions.some((t) => t.consumerId === sub.consumerId)` (per-consumer only; **no global cap** on `unpinTransactions.length`).
  - Lines `1992-2031` (**Commit 1**): Sets `updatedSub.state = finalState` (`EXPIRED` or `INACTIVE`), sets `updatedSub.entitled = false`, appends `tombstone` and `tx` (`TOMBSTONE_COMMITTED`), calls `persistSubscriptions(nextSubState)`, and updates `subscriptionsState = nextSubState` **before** calling `driveUnpinTransaction(tx)` (`store.js:2033`).
- **`driveUnpinTransaction()` (`store.js:1807-1920`) & `recoverPendingUnpinTransactions()` (`store.js:1922-1926`):**
  - `driveUnpinTransaction(tx)` executes Commit 2 (`commitEnvelope` `tasks.json`, `store.js:1848`), Commit 2b (`persistSubscriptions`, `store.js:1856`), Commit 3 (`persistConsumers`, `store.js:1896`), Commit 3b (`persistSubscriptions`, `store.js:1905`), and Commit 4 (`persistSubscriptions` removing `tx` from `unpinTransactions`, `store.js:1916`).
  - `loadAndRecover()` calls `recoverPendingUnpinTransactions()` on startup (`store.js:786`).

### 1.2 Concrete Accumulation Sequence (Proving `unpinTransactions.length > MAX_ACTIVE_SUBSCRIPTIONS`)
Because Commit 1 (`store.js:1992-2031`) sets `sub.entitled = false` and `sub.state = EXPIRED`/`INACTIVE` **before** `driveUnpinTransaction(tx)` runs, the active registration slot (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`, `PENDING_VERIFICATION`) is **immediately released** at Commit 1. Meanwhile, `registerSubscription()` (`store.js:1446`) only blocks the *same* `consumerId`:
1. Consumers `c-1`..`c-10` occupy all `10` active slots.
2. `c-1` transitions to `EXPIRATION_PENDING` (`transitionSubscription()`).
3. `unpinSubscription(sub-1)` completes Commit 1 (`subscriptions.json` persists `tx-1` and `sub-1.entitled = false`), then fails or crashes before Commit 4 (e.g., crash or `StoreError(429)` at Commit 2 `commitEnvelope()`).
4. Active slots drop from `10` to `9`; distinct consumer `c-11` passes `store.js:1446` (`c-11 !== c-1`) and registers into the freed slot.
5. Repeating steps 2–4 for `c-2`..`c-11` accumulates **`11` incomplete `unpinTransactions`** (`> MAX_ACTIVE_SUBSCRIPTIONS = 10`) while active/entitled subscriptions remain `<= 10`.

*(Verified directly in Section 4 below: `entitledActiveSlots = 10`, `accumulatedUnpinTransactions = 11`, `distinctConsumersInUnpinTxs = 11`, then `postRecoveryUnpinTransactions = 0` after `createStore()` recovery.)*

### 1.3 Independent `MAX_UNPIN_TRANSACTIONS = 10` Policy (`[PROPOSED — PENDING ARCHITECT REVIEW]`)
- **Independent Hard Limit:** `MAX_UNPIN_TRANSACTIONS` MUST be treated as an independent hard limit, not derived from `MAX_ACTIVE_SUBSCRIPTIONS`.
- **Operational Consequences of `10`:** Under normal synchronous execution, `driveUnpinTransaction()` drains `tx` to `0` before `unpinSubscription()` returns, so `10` only saturates if `>= 10` distinct consumers simultaneously experience interrupted/failed unpin transactions. At `~589 B` per `unpinTransaction` (`~5,890 B` for `10`), `10` fits comfortably within `512 KB` and `1 MB` alongside `10` active subscriptions and `50` tombstones.
- **Behavior When Saturated (`unpinTransactions.length >= 10`):**
  1. `unpinSubscription()` MUST still allow **idempotent retry** of an already-active `unpinTransaction` (`store.js:1933-1945` runs *before* new-transaction creation).
  2. New `unpinSubscription()` calls (before Commit 1, at `store.js:1968`) MUST fail closed with `StoreError(429, 'UNPIN_TRANSACTION_CAPACITY_REACHED')`.
  3. `recoverPendingUnpinTransactions()` (`store.js:1922-1926`) MUST NOT be blocked by the cap; it only drives existing transactions forward to Commit 4 (`store.js:1914`), reducing `unpinTransactions.length` toward `0`.
  4. `registerSubscription()` (`store.js:1446`) continues to block the *same* `consumerId` (`409 UNPIN_RECOVERY_IN_PROGRESS`). Whether `registerSubscription()` should *also* reject unrelated consumers when `unpinTransactions.length >= 10` is a policy trade-off: **not** blocking unrelated consumers avoids a global registration outage from a localized stuck transaction (while `MAX_ACTIVE_SUBSCRIPTIONS = 10`, `MAX_TOMBSTONES = 50`, and `512 KB`/`1 MB` quotas still bound total state).
- **Permanent-Block / Deadlock Risk Identified (`store.js:348-350`):**
  - For the **affected `consumerId`**, a stuck transaction permanently blocks `registerSubscription()` (`409 UNPIN_RECOVERY_IN_PROGRESS`) until Commit 4 completes.
  - **Quota-pruning deadlock:** `pruneEventsAndAttention()` (`store.js:348-350`) returns `state` unchanged whenever `subscriptionsState.unpinTransactions.length > 0`. If `512 KB` Event Foundation or `1 MB` `stateDir` quota is full when Commit 2 (`commitEnvelope` appending `subscription.unpinned`) runs, `commitEnvelope()`'s `429` retry (`store.js:487-489`) calls `pruneEventsAndAttention(..., true)`, which is a **no-op** while `unpinTransactions.length > 0`! Thus, an unpin transaction stuck at `TOMBSTONE_COMMITTED` due to `429` quota exhaustion cannot self-heal via event pruning under current `e5a4a7d` semantics. (Existing recovery semantics are **not** modified in this task.)

---

## 2. AC-02 — Actual `1 MB` Atomic Storage Peak (`persistHook`-Instrumented)

### 2.1 Exact Quota Formula (`store.js:49-58, 235-311`)
All three persistence functions enforce `dirSizeBytes(stateDir) + temporaryFileBytes <= MAX_STATE_BYTES` (`1,048,576 B`), where `dirSizeBytes(stateDir)` recursively sums **all** regular files under `stateDir`:
- `tasks.json` (envelope + tasks + `events` + `ownerAttention`)
- `consumers.json`
- `subscriptions.json`
- `logs/broker.log` + `logs/broker.log.1` (`2 × 65,536 B = 131,072 B` max per `MAX_LOG_BYTES = 64 KB`, `MAX_LOG_FILES = 2` at `store.js:36-37`)
- `.broker.lock` (`[PROPOSED EF-5.1]` — not yet created by `store.js` at `e5a4a7d`; simulated at `65 B` in the script below)
- Incoming `.tmp` file (`temporaryFileBytes`) written before `fs.renameSync(tmp, targetPath)`.

### 2.2 Observed `persistHook` Measurements (`Node.js v24.16.0`, `0`-Task Fixture + `2 × 64 KB` Logs + `65 B` `.broker.lock`)

| State / Persistence Path | Pre-Write `dirSizeBytes` (B) | Incoming `.tmp` (B) | Peak `dir + .tmp` (B) | `1 MB` Headroom (`1,048,576 - Peak`) |
| --- | ---: | ---: | ---: | ---: |
| **Steady-State** — `persistConsumers()` (`consumers.json`) | `238,183` | `17,909` | **`256,092`** | `792,484 B` |
| **Steady-State** — `persist()` (`tasks.json`) | `172,901` | `607` | **`173,508`** | `875,068 B` |
| **Steady-State** — `persistSubscriptions()` (`subscriptions.json`) | `173,398` | `89,175` | **`262,573`** | `786,003 B` |
| **Crash-Boundary Recovery (`50` writes across `10` txs)** — max `persist()` (`tasks.json`) | `253,029` | `11,745` | **`264,774`** | `783,802 B` |
| **Crash-Boundary Recovery** — max `persistConsumers()` (`consumers.json`) | `253,742` | `17,553` | **`271,295`** | `777,281 B` |
| **Crash-Boundary Recovery** — max `persistSubscriptions()` (`subscriptions.json`) | `253,788` | `93,354` | **`347,142`** | `701,434 B` |

- **Notes:**
  - In Steady-State, `registerConsumer()` emitted a log line to `logs/broker.log` (`65,536 B`), triggering rotation over `broker.log.1`, which reduced `logs/` from `131,072 B` to `65,618 B` before `persist()` and `persistSubscriptions()` ran.
  - In Crash-Boundary Recovery, `writeLog('subscription_unpinned', ...)` only runs at Commit 4 (`store.js:1918`), so during Commit 2/2b/3/3b of the first recovered transaction, the full `131,072 B` (`2 × 65,536 B`) log pair remained on disk alongside `tasks.json` (`11,745 B`), `consumers.json` (`17,553 B`), `subscriptions.json` (`93,353 B`), `.broker.lock` (`65 B`), and `.subscriptions.*.tmp` (`93,354 B`), producing the observed max peak of **`347,142 B <= 1,048,576 B`**.
  - When `tasks.json` is small (`0` tasks), `persistSubscriptions()` has the largest `.tmp` (`93,354 B`) and dominates the `1 MB` peak. When `tasks.json` approaches `50` max-size tasks (`~414,709 B`), `persist()` (`tasks.json` `.tmp`) dominates and can hit `1,048,576 B` (`429`), which is enforced fail-closed by `store.js:298`.

---

## 3. AC-03 — Event Foundation (`512 KB` = `524,288 B`) Analysis

| Component | Steady-State (`0` unpinTxs) | Crash-Boundary Pre-Recovery (`10` `TOMBSTONE_COMMITTED` txs) | Crash-Boundary Post-Recovery (`10` `subscription.unpinned` evts) |
| --- | ---: | ---: | ---: |
| `events` + `ownerAttention` (`tasks.json - overhead`) | `0 B` | `10,874 B` | `18,014 B` |
| `consumers.json` (`63` consumers) | `17,737 B` | `17,507 B` | `17,967 B` |
| `subscriptions.json` (`10` active, `50` expired+tombstones) | `89,152 B` | `93,354 B` | `89,152 B` |
| **Total `computeEventFoundationBytes()`** | **`106,889 B`** | **`121,735 B`** | **`125,133 B`** |
| **Remaining `512 KB` EF Headroom** | **`417,399 B` (`79.6%`)** | **`402,553 B` (`76.8%`)** | **`399,155 B` (`76.1%`)** |

- **Explicit Unverified Boundaries (`[NOT VERIFIED]`):** Production worst-case capacity is **not** proven here. Proposed `EF-5.1` fields (`mcpSubscriptionId`, `identityTuple`, `verificationDeadlineAt`, `verifiedAt`, `refreshBefore`, `ttlMs`, `unsubscribedAt`) are not finalized in `store.js`, and logical `stat.size` does not bound physical filesystem cluster/block allocation.

---

## 4. AC-05 — Reproducible Verification Script & Actual Output (`Node.js v24.16.0`)

- **Command (run from `C:\PROJECT\Governance`, exit code `0`):**

```powershell
Set-Location C:\PROJECT\Governance
@'
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('./implementation/broker/src/store.js');

function dirSizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function fileSize(p) {
  return fs.existsSync(p) ? fs.statSync(p).size : 0;
}

function measureEF(stateDir) {
  const tasksRaw = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks.json'), 'utf8'));
  const fullTasksBytes = fileSize(path.join(stateDir, 'tasks.json'));
  const overheadBytes = Buffer.byteLength(JSON.stringify({ ...tasksRaw, events: [], ownerAttention: [] }, null, 2) + '\n', 'utf8');
  const eventsAndAttentionBytes = fullTasksBytes - overheadBytes;
  const consumersBytes = fileSize(path.join(stateDir, 'consumers.json'));
  const subscriptionsBytes = fileSize(path.join(stateDir, 'subscriptions.json'));
  const efBytes = eventsAndAttentionBytes + consumersBytes + subscriptionsBytes;
  return {
    tasksBytes: fullTasksBytes,
    tasksOverheadBytes: overheadBytes,
    eventsAndAttentionBytes,
    consumersBytes,
    subscriptionsBytes,
    efBytes,
    efRemainingBytes: 524288 - efBytes,
  };
}

// PART 1: AC-01 Proof
const ac1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ef506-ac1-'));
let failTasksPersist = false;
const store1 = createStore(ac1Dir, {
  allowLoopbackMockCallbacksForTest: true,
  persistHook: ({ tasksPath }) => {
    if (failTasksPersist && tasksPath) throw new Error('SIMULATED_CRASH_BEFORE_COMMIT_2');
  },
});

const subs = [];
for (let i = 1; i <= 10; i++) {
  subs.push(store1.registerSubscription({
    consumerId: `c-${i}`,
    callbackUrl: `https://example.com/hook/${i}`,
    secret: 'whsec_test_secret_1234567890abcdef',
  }));
}

for (let i = 0; i < 11; i++) {
  const sub = subs[i];
  store1.transitionSubscription(sub.subscriptionId, 'EXPIRATION_PENDING', 'ttl_expired');
  failTasksPersist = true;
  let threw = false;
  try {
    store1.unpinSubscription(sub.subscriptionId);
  } catch (e) {
    threw = e.message === 'SIMULATED_CRASH_BEFORE_COMMIT_2';
  }
  failTasksPersist = false;
  if (!threw) throw new Error('Expected simulated crash at Commit 2');

  const nextIdx = 11 + i;
  if (nextIdx <= 21) {
    subs.push(store1.registerSubscription({
      consumerId: `c-${nextIdx}`,
      callbackUrl: `https://example.com/hook/${nextIdx}`,
      secret: 'whsec_test_secret_1234567890abcdef',
    }));
  }
}

const subFileAfterAccum = JSON.parse(fs.readFileSync(path.join(ac1Dir, 'subscriptions.json'), 'utf8'));
const ac1Result = {
  entitledActiveSlots: Object.values(subFileAfterAccum.subscriptions).filter((s) => s.entitled).length,
  accumulatedUnpinTransactions: subFileAfterAccum.unpinTransactions.length,
  distinctConsumersInUnpinTxs: new Set(subFileAfterAccum.unpinTransactions.map((t) => t.consumerId)).size,
};
createStore(ac1Dir, { allowLoopbackMockCallbacksForTest: true });
const subFileAfterRec = JSON.parse(fs.readFileSync(path.join(ac1Dir, 'subscriptions.json'), 'utf8'));
ac1Result.postRecoveryUnpinTransactions = subFileAfterRec.unpinTransactions.length;
ac1Result.postRecoveryTombstones = subFileAfterRec.tombstones.length;
fs.rmSync(ac1Dir, { recursive: true, force: true });

// PART 2: AC-02 & AC-03
function makeSub(regSeq, consumerId, state, nowIso, unpinTxId = undefined) {
  const hex = regSeq.toString(16).padStart(16, '0');
  const subscriptionId = `sub-${regSeq}-${hex}`;
  const entitled = state === 'ACTIVE' || state === 'OFFLINE' || state === 'EXPIRATION_PENDING';
  const sub = {
    subscriptionId,
    regSeq,
    consumerId,
    callbackUrl: `https://example.com/webhook/${'a'.repeat(460)}/${regSeq}`,
    secret: 'whsec_' + 's'.repeat(128),
    state,
    entitled,
    baselineSeq: 1000,
    lastDeliveredSeq: 1000,
    offlineSince: state === 'OFFLINE' || state === 'EXPIRATION_PENDING' ? nowIso : null,
    expirationPendingAt: state === 'EXPIRATION_PENDING' ? nowIso : null,
    retryCount: 0,
    nextAttemptAt: null,
    deliveryHalted: false,
    deliveryHaltedReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  if (unpinTxId) sub.unpinTxId = unpinTxId;
  return sub;
}

function makeTomb(sub, txId, finalState, nowIso) {
  return {
    subscriptionId: sub.subscriptionId,
    regSeq: sub.regSeq,
    consumerId: sub.consumerId,
    transactionId: txId,
    finalState,
    reason: 'owner_unpinned',
    tombstonedAt: nowIso,
  };
}

function makeUtx(sub, txId, attId, finalState, nowIso) {
  return {
    transactionId: txId,
    subscriptionId: sub.subscriptionId,
    consumerId: sub.consumerId,
    attentionId: attId,
    txState: 'TOMBSTONE_COMMITTED',
    finalState,
    reason: 'owner_unpinned',
    actorId: 'owner',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function seedFixture({ includeCrashUtx, includeMaxLogs, includeSimulatedLock }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ef506-peak-'));
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  const nowIso = '2026-12-07T00:00:00.000Z';

  if (includeMaxLogs) {
    fs.writeFileSync(path.join(dir, 'logs', 'broker.log'), Buffer.alloc(65536, 'L'));
    fs.writeFileSync(path.join(dir, 'logs', 'broker.log.1'), Buffer.alloc(65536, 'L'));
  }
  if (includeSimulatedLock) {
    fs.writeFileSync(path.join(dir, '.broker.lock'), JSON.stringify({ pid: 99999, port: 5761, startedAt: nowIso }) + '\n');
  }

  const subs = {};
  const tombstones = [];
  const unpinTransactions = [];
  const consumers = {
    pet: { consumerId: 'pet', lastAckedSeq: 1000, updatedAt: nowIso, entitled: true, state: 'ACTIVE' },
    orch: { consumerId: 'orch', lastAckedSeq: 1000, updatedAt: nowIso, entitled: true, state: 'ACTIVE' },
    owner: { consumerId: 'owner', lastAckedSeq: 1000, updatedAt: nowIso, entitled: true, state: 'ACTIVE' },
  };
  const events = [];
  const ownerAttention = [];
  let seq = 1000;

  for (let i = 1; i <= 10; i++) {
    const cid = `consumer-active-${String(i).padStart(2, '0')}`;
    const s = makeSub(i, cid, 'ACTIVE', nowIso);
    subs[s.subscriptionId] = s;
    consumers[cid] = { consumerId: cid, lastAckedSeq: 1000, updatedAt: nowIso, entitled: true, state: 'ACTIVE' };
  }

  for (let i = 11; i <= 60; i++) {
    const cid = `consumer-expired-${String(i).padStart(2, '0')}`;
    const txId = `utx-${i.toString(16).padStart(16, '0')}`;
    const s = makeSub(i, cid, 'EXPIRED', nowIso, txId);
    subs[s.subscriptionId] = s;
    tombstones.push(makeTomb(s, txId, 'EXPIRED', nowIso));

    const isCrashUtx = includeCrashUtx && i > 50;
    if (isCrashUtx) {
      seq += 1;
      const evtId = `evt-${seq}-00000001`;
      const attId = `att-${seq}-00000001`;
      events.push({
        schemaVersion: 1,
        seq,
        eventId: evtId,
        eventKind: 'non_task',
        eventType: 'subscription.expiration_pending',
        taskId: null,
        executionGen: null,
        objectId: s.subscriptionId,
        timestamp: nowIso,
        attentionRel: { role: 'opening', attentionId: attId },
        severity: 'action_required',
        requiresOwnerAction: true,
        payload: { subscriptionId: s.subscriptionId, consumerId: cid, reason: 'ttl_expired' },
      });
      ownerAttention.push({
        attentionId: attId,
        kind: 'event',
        openingEventId: evtId,
        openingSeq: seq,
        latestRelatedSeq: seq,
        taskId: null,
        executionGen: null,
        objectId: s.subscriptionId,
        stateAtEmit: 'EXPIRATION_PENDING',
        resolvedAt: null,
        resolvedBy: null,
        resolutionReason: null,
        resolutionTxId: null,
      });
      unpinTransactions.push(makeUtx(s, txId, attId, 'EXPIRED', nowIso));
      consumers[cid] = { consumerId: cid, subscriptionId: s.subscriptionId, lastAckedSeq: 1000, registeredAt: nowIso, entitled: true, state: 'ACTIVE', updatedAt: nowIso };
    } else {
      consumers[cid] = { consumerId: cid, subscriptionId: s.subscriptionId, lastUnpinTxId: txId, lastAckedSeq: 1000, registeredAt: nowIso, entitled: false, updatedAt: nowIso };
    }
  }

  fs.writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify({
    schemaVersion: 2,
    paused: false,
    lastCommittedSeq: seq,
    oldestAvailableSeq: events.length > 0 ? events[0].seq : seq + 1,
    tasks: [],
    events,
    ownerAttention,
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'consumers.json'), JSON.stringify(consumers, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'subscriptions.json'), JSON.stringify({
    schemaVersion: 1,
    lastSubscriptionSeq: 60,
    subscriptions: subs,
    tombstones,
    unpinTransactions,
  }, null, 2) + '\n');

  return dir;
}

function openWithHook(dir) {
  const traces = [];
  const store = createStore(dir, {
    allowLoopbackMockCallbacksForTest: true,
    persistHook: (info) => {
      const target = info.tasksPath ? 'tasks.json' : info.consumersPath ? 'consumers.json' : 'subscriptions.json';
      const tmpBytes = fileSize(info.tmp);
      const peakDirBytesWithTmp = dirSizeBytes(dir);
      const preWriteDirBytes = peakDirBytesWithTmp - tmpBytes;
      traces.push({
        target,
        preWriteDirBytes,
        tmpBytes,
        peakDirBytesWithTmp,
        maxStateBytes: 1048576,
        headroomBytes: 1048576 - peakDirBytesWithTmp,
        tasksBytes: fileSize(path.join(dir, 'tasks.json')),
        consumersBytes: fileSize(path.join(dir, 'consumers.json')),
        subscriptionsBytes: fileSize(path.join(dir, 'subscriptions.json')),
        log0Bytes: fileSize(path.join(dir, 'logs', 'broker.log')),
        log1Bytes: fileSize(path.join(dir, 'logs', 'broker.log.1')),
        lockBytes: fileSize(path.join(dir, '.broker.lock')),
      });
    },
  });
  return { store, traces };
}

const steadyDir = seedFixture({ includeCrashUtx: false, includeMaxLogs: true, includeSimulatedLock: true });
const steadyInitial = {
  dirBytes: dirSizeBytes(steadyDir),
  ...measureEF(steadyDir),
  logBytes: fileSize(path.join(steadyDir, 'logs', 'broker.log')) + fileSize(path.join(steadyDir, 'logs', 'broker.log.1')),
  lockBytes: fileSize(path.join(steadyDir, '.broker.lock')),
};
const steadyRec = openWithHook(steadyDir);
steadyRec.store.registerConsumer('steady-pull', 1000);
steadyRec.store.setPaused(true, 'steady_check');
steadyRec.store.transitionSubscription(Object.keys(JSON.parse(fs.readFileSync(path.join(steadyDir, 'subscriptions.json'), 'utf8')).subscriptions)[0], 'OFFLINE', 'steady_check');
fs.rmSync(steadyDir, { recursive: true, force: true });

const crashDir = seedFixture({ includeCrashUtx: true, includeMaxLogs: true, includeSimulatedLock: true });
const crashPreRecovery = {
  dirBytes: dirSizeBytes(crashDir),
  ...measureEF(crashDir),
  logBytes: fileSize(path.join(crashDir, 'logs', 'broker.log')) + fileSize(path.join(crashDir, 'logs', 'broker.log.1')),
  lockBytes: fileSize(path.join(crashDir, '.broker.lock')),
};
const crashRec = openWithHook(crashDir);
const crashPostRecovery = {
  dirBytes: dirSizeBytes(crashDir),
  ...measureEF(crashDir),
  logBytes: fileSize(path.join(crashDir, 'logs', 'broker.log')) + fileSize(path.join(crashDir, 'logs', 'broker.log.1')),
  lockBytes: fileSize(path.join(crashDir, '.broker.lock')),
};
const maxByTarget = {};
for (const t of crashRec.traces) {
  if (!maxByTarget[t.target] || t.peakDirBytesWithTmp > maxByTarget[t.target].peakDirBytesWithTmp) {
    maxByTarget[t.target] = t;
  }
}
fs.rmSync(crashDir, { recursive: true, force: true });

console.log(JSON.stringify({
  ac1Result,
  steadyInitial,
  steadyPersistPeaks: steadyRec.traces,
  crashPreRecovery,
  crashPostRecovery,
  crashRecoveryTraceCount: crashRec.traces.length,
  crashMaxPeakByTarget: maxByTarget,
}, null, 2));
'@ | node -
```

- **Actual Output (`exit 0`):**

```json
{
  "ac1Result": {
    "entitledActiveSlots": 10,
    "accumulatedUnpinTransactions": 11,
    "distinctConsumersInUnpinTxs": 11,
    "postRecoveryUnpinTransactions": 0,
    "postRecoveryTombstones": 11
  },
  "steadyInitial": {
    "dirBytes": 238183,
    "tasksBytes": 157,
    "tasksOverheadBytes": 157,
    "eventsAndAttentionBytes": 0,
    "consumersBytes": 17737,
    "subscriptionsBytes": 89152,
    "efBytes": 106889,
    "efRemainingBytes": 417399,
    "logBytes": 131072,
    "lockBytes": 65
  },
  "steadyPersistPeaks": [
    {
      "target": "consumers.json",
      "preWriteDirBytes": 238183,
      "tmpBytes": 17909,
      "peakDirBytesWithTmp": 256092,
      "maxStateBytes": 1048576,
      "headroomBytes": 792484,
      "tasksBytes": 157,
      "consumersBytes": 17737,
      "subscriptionsBytes": 89152,
      "log0Bytes": 65536,
      "log1Bytes": 65536,
      "lockBytes": 65
    },
    {
      "target": "tasks.json",
      "preWriteDirBytes": 172901,
      "tmpBytes": 607,
      "peakDirBytesWithTmp": 173508,
      "maxStateBytes": 1048576,
      "headroomBytes": 875068,
      "tasksBytes": 157,
      "consumersBytes": 17909,
      "subscriptionsBytes": 89152,
      "log0Bytes": 82,
      "log1Bytes": 65536,
      "lockBytes": 65
    },
    {
      "target": "subscriptions.json",
      "preWriteDirBytes": 173398,
      "tmpBytes": 89175,
      "peakDirBytesWithTmp": 262573,
      "maxStateBytes": 1048576,
      "headroomBytes": 786003,
      "tasksBytes": 607,
      "consumersBytes": 17909,
      "subscriptionsBytes": 89152,
      "log0Bytes": 129,
      "log1Bytes": 65536,
      "lockBytes": 65
    }
  ],
  "crashPreRecovery": {
    "dirBytes": 253029,
    "tasksBytes": 11031,
    "tasksOverheadBytes": 157,
    "eventsAndAttentionBytes": 10874,
    "consumersBytes": 17507,
    "subscriptionsBytes": 93354,
    "efBytes": 121735,
    "efRemainingBytes": 402553,
    "logBytes": 131072,
    "lockBytes": 65
  },
  "crashPostRecovery": {
    "dirBytes": 192201,
    "tasksBytes": 18171,
    "tasksOverheadBytes": 157,
    "eventsAndAttentionBytes": 18014,
    "consumersBytes": 17967,
    "subscriptionsBytes": 89152,
    "efBytes": 125133,
    "efRemainingBytes": 399155,
    "logBytes": 66846,
    "lockBytes": 65
  },
  "crashRecoveryTraceCount": 50,
  "crashMaxPeakByTarget": {
    "tasks.json": {
      "target": "tasks.json",
      "preWriteDirBytes": 253029,
      "tmpBytes": 11745,
      "peakDirBytesWithTmp": 264774,
      "maxStateBytes": 1048576,
      "headroomBytes": 783802,
      "tasksBytes": 11031,
      "consumersBytes": 17507,
      "subscriptionsBytes": 93354,
      "log0Bytes": 65536,
      "log1Bytes": 65536,
      "lockBytes": 65
    },
    "subscriptions.json": {
      "target": "subscriptions.json",
      "preWriteDirBytes": 253788,
      "tmpBytes": 93354,
      "peakDirBytesWithTmp": 347142,
      "maxStateBytes": 1048576,
      "headroomBytes": 701434,
      "tasksBytes": 11745,
      "consumersBytes": 17553,
      "subscriptionsBytes": 93353,
      "log0Bytes": 65536,
      "log1Bytes": 65536,
      "lockBytes": 65
    },
    "consumers.json": {
      "target": "consumers.json",
      "preWriteDirBytes": 253742,
      "tmpBytes": 17553,
      "peakDirBytesWithTmp": 271295,
      "maxStateBytes": 1048576,
      "headroomBytes": 777281,
      "tasksBytes": 11745,
      "consumersBytes": 17507,
      "subscriptionsBytes": 93353,
      "log0Bytes": 65536,
      "log1Bytes": 65536,
      "lockBytes": 65
    }
  }
}
```

---

## 5. Changed-File Inventory & Boundary Status

- **Modified:** `reports/agentloop/TASK-EF-5.0.4.md` (in-place correction note + `MAX_UNPIN_TRANSACTIONS` & `1 MB` peak references).
- **Created:** `reports/agentloop/TASK-EF-5.0.6.md`.
- **Unchanged:** All source code, test code, runtime configuration, dependencies, lockfiles, and canonical `docs/*.md`.
- **Pending:** Architect review and `EF-5.1` contract freeze (`EF-5.1` implementation not authorized by this task; worst-case production capacity remains `[NOT VERIFIED]`).
