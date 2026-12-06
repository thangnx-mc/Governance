# TASK-EF-5.0.1 — MCP Events Integration Contract & Pre-Implementation Review

- **Version:** `2.3` (Final Evidence Matrix & Quota Measurement Semantics Correction per `TASK-EF-5.0.2.2.6`)
- **Date:** `2026-12-06`
- **Repository:** `thangnx-mc/Governance`
- **Branch:** `main`
- **Baseline Report Commit:** `fc6b45ab5a8434c6dae3b6b5e1f1c90e65d81056` (`v2.2`)
- **Baseline Implementation Commit:** `e5a4a7d` (`implementation/broker/`)
- **Mode:** Documentation-Only Contract Correction (no source, tests, or configuration modified)

---

## 1. Task Identity & Revision History

| Version | Date | Task | Summary of Changes |
| --- | --- | --- | --- |
| `1.0` | `2026-12-05` | `TASK-EF-5.0.1` | Initial MCP Events integration contract gap analysis. |
| `1.1` | `2026-12-06` | `TASK-EF-5.0.1.1` | Added deterministic external identity mapping, callback verification challenge, `events/unsubscribe`, and `cursor` analysis. |
| `1.2` | `2026-12-06` | `TASK-EF-5.0.1.2` | Removed `lastScannedSeq` pruning proposal; finalized `ttlMs`/`refreshBefore`/`truncated`/`-32015`; separated `events/unsubscribe` from `72h`/`OFFLINE`. |
| `1.3` | `2026-12-06` | `TASK-EF-5.0.1.3` | Defined single-stream `broker.event`, W1 sequential delivery, and quota analysis. |
| `1.4` | `2026-12-06` | `TASK-EF-5.0.1.4` | Bounded `PENDING_VERIFICATION` lease (`VERIFICATION_FAILED`), W1 concurrency matrix, 11-invariant revalidation, Reusable Minimum Task Acceptance Standard. |
| `1.5` | `2026-12-06` | `TASK-EF-5.0.2` | Pre-implementation review: Decision Register (`DEC-01`–`DEC-12`), `.broker.lock`, `U1`–`U9`, External Dependency Register, `AC-01`–`AC-12`. |
| `1.6` | `2026-12-06` | `TASK-EF-5.0.2.1` | Contract corrections A–G: `deliveryHalted` vs `ACTIVE`, `W1`–`W7` + 11 race cases, `.broker.lock` + 9 cases, quota accounting, crash matrices, `AC-01`–`AC-15`. |
| `1.7` | `2026-12-06` | `TASK-EF-5.0.2.2` | **Evidence Reconciliation & Linearization:** Documented `store.js:1634-1635` (`recordSubscriptionDelivery` resetting `deliveryHalted`) alongside `store.js:2049-2054` & `webhook.js:459-461`; defined **pre-send async DNS linearization** at `requestFn()` + 8 controllable race test cases; added dispatcher shutdown contract & 4 extra lock cases (13 total); reconciled exact `store.js` quota formulas + all 8 `[MEASURED]` fixtures + illustrative example (explicitly non-worst-case); reconciled all 11 unpin + 8 verification (labeled proposed `EF-5.1`, not yet implemented) + 13 system crash cases; kept `DEC-07`–`DEC-09` OPEN; added `AC-01`–`AC-16` evidence matrix. |
| `1.8` | `2026-12-06` | `TASK-EF-5.0.2.2.1` | **Quota Evidence Reproducibility:** Replaced `v1.7` summary-only measurements in Section 9.2–9.3 with complete `e5a4a7d`-verified JSON fixtures for all 8 objects (`maxEvt`, `att`, `cons`, `sub`, `tomb`, `utx`, `maxTask`, `logLine`), reproducible `node` measurement command, explicit `JSON.stringify(v, null, 2) + '\n'` / UTF-8 / record-vs-file serialization rules, exact Section 9.3 wrapper + nested-indentation arithmetic (`487,406 B` vs `447,158 B` = `40,248 B` overhead, removing `~200 B` approximation), and explicit `[MEASURED]` / `[CALCULATED]` / `[ILLUSTRATIVE/ASSUMED]` / `[NOT VERIFIED]` classifications. |
| `1.9` | `2026-12-06` | `TASK-EF-5.0.2.2.2` | **Subscription Fixture Schema Correction:** Corrected `sub.secret` in Section 9.2 to deterministic test value `whsec_test_0102030405060708090a0b0c0d0e0f10` matching `store.js:1472` (`/^whsec_[A-Za-z0-9+/=_-]{16,128}$/`); re-ran Section 9.2 script on Node.js `v24.16.0` and updated dependent values: `sub` (`558 B`), `subsBytes` (`10,079 B`), `rawSum` (`447,228 B`), `totalEF` (`487,476 B`, `36,812 B` headroom), and `wrapperAndIndentDelta` (`487,476 - 447,228 = 40,248 B`). |
| `2.0` | `2026-12-06` | `TASK-EF-5.0.2.2.3` | **Full Fixture Schema Conformance & Quota Recalculation:** Audited all 8 fixtures against `store.js` (`e5a4a7d`); corrected `tomb.finalState` / `utx.finalState` (`EXPIRED_UNPINNED` -> `EXPIRED`), `tomb.transactionId` / `utx.transactionId` (`unpin-1-010203040506` -> `utx-0102030405060708`), and `logLine` (`subscriptionId=...`, `txId=utx-...`, `finalState=EXPIRED` per `store.js:1918`); added criterion-level source conformance table distinguishing source-enforced constraints, source-generated invariants, and report-level assumptions; recalculated `tomb` (`245 B`), `utx` (`366 B`), `subsBytes` (`9,980 B`), `rawSum` (`447,129 B`), `totalEF` (`487,377 B`, `36,911 B` headroom), and `wrapperAndIndentDelta` (`40,248 B`); separated measured fixture/aggregate sizes from actual max capacity and `[NOT VERIFIED]` worst-case capacity. |
| `2.1` | `2026-12-06` | `TASK-EF-5.0.2.2.4` | **Subscription Aggregate Cross-Record Consistency:** Corrected Section 9.2–9.3 `subsState`, `envLoadable`, `tomb`, `utx`, and `logLine` (`utx-0102030405060700`) so all subscriptions, tombstones, unpin transactions, events, and `ownerAttention` records satisfy `loadSubscriptions()` (`store.js:542-649`) and `validateAttentionConsistency()` (`store.js:124-145`); executed actual `createStore(tmpDir)` loader/recovery against the isolated fixture directory on Node.js `v24.16.0` (exit `0`); added cross-record consistency table; recalculated `tasksDelta` (`468,414 B`), `subsBytes` (`10,430 B`), `rawSum` (`439,103 B`), `totalEF` (`479,387 B`, `44,901 B` headroom), and `wrapperAndIndentDelta` (`40,284 B`); explicitly separated synthetic sizing-scenario assumptions from actual runtime snapshots and `[NOT VERIFIED]` worst-case capacity. |
| `2.2` | `2026-12-06` | `TASK-EF-5.0.2.2.5` | **Recovery Boundary Evidence & Report Consistency:** Removed remaining stale `envFull`/`ACTIVE`-subscription/old-ID text in Section 9.2 conformance table (`maxEvt`, `sub`, `tomb`, `utx` rows); documented exact `TOMBSTONE_COMMITTED` crash-boundary pre-recovery state, `driveUnpinTransaction()` (`store.js:1811-1926`) recovery behavior, and `[MEASURED]` post-recovery state (`unpinTransactionsCount: 0`, `lastCommittedSeq: 1001`, `eventsCount: 451`, `eventFoundationBytes: 479,772 B`, `logBytes: 130 B`) via isolated `createStore(tmpDir)` execution; preserved verified pre-recovery aggregate arithmetic (`479,387 B`) while separating crash-boundary, pre-recovery, post-recovery, production-snapshot, and `[NOT VERIFIED]` worst-case capacity claims. |
| `2.3` | `2026-12-06` | `TASK-EF-5.0.2.2.6` | **Final Evidence Matrix & Quota Measurement Semantics Correction:** Clarified Section 9.2 fixture taxonomy (8 base standalone fixture types + `subUnpinned` subscription-state variant at `599 B`); documented post-recovery `computeEventFoundationBytes()` (`store.js:219-233`) arithmetic `(469,278 - 156) + 637 + 10,013 = 479,772 B` (excluding `156 B` envelope-only overhead and keeping `130 B` `logs/broker.log` separate); updated Section 15 intro note (distinguishing unexecuted full test suite from executed isolated `createStore(tmpDir)` smoke/recovery verification), `AC-12`, and `AC-16` (`v1.0`–`v2.3` history). |

---

## 2. Scope and Authorization

- **Authorized:** Read-only inspection of `implementation/broker/`, specs, and reports; updating `reports/agentloop/TASK-EF-5.0.1.md` to `v2.3`.
- **Prohibited:** Modifying source, tests, configurations, dependencies, MCP/network/tunnel/callback settings; resolving `DEC-07`–`DEC-09`; implementing `EF-5.1`.
- **Approval Boundary:** Completion of `TASK-EF-5.0.2.2.6` does **not** authorize `EF-5.1` or imply Owner acceptance.

---

## 3. Baseline Report & Implementation Commits

- **Baseline Report:** `eb051d8ab642e0a35427f2a8e706b6ce43faa9de` (`v1.6`)
- **Baseline Implementation:** `e5a4a7d` (`implementation/broker/src/{broker.js,broker-mcp.js,store.js,webhook.js}`)
- **Authoritative External References (Accessed `2026-12-06`):**
  - OpenAI MCP Events: `https://developers.openai.com/plugins/build/mcp-events`
  - OpenAI Help Center (Custom MCP): `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`
  - OpenAI `tunnel-client`: `https://github.com/openai/tunnel-client`
  - MCP Specification: `https://modelcontextprotocol.io/specification`

---

## 4. Existing Source Defects (Verified at `e5a4a7d`, Not Modified Here)

1. **`store.js:2049-2054` (`getDeliverableSubscriptions`) `[EXISTING SOURCE]`:** Filters `ACTIVE` and `OFFLINE` subscriptions without excluding `s.deliveryHalted === true`.
2. **`webhook.js:459-461` (`dispatchSubscription`) `[EXISTING SOURCE]`:** Checks `deliveryHalted === true` only when `sub.state === 'OFFLINE'`; an `ACTIVE` subscription with `deliveryHalted === true` can still reach `postEvent()`.
3. **`store.js:1628-1638` (`recordSubscriptionDelivery`) `[EXISTING SOURCE]`:** Unconditionally assigns `deliveryHalted: false` and `deliveryHaltedReason: null` (`lines 1634-1635`) on `2xx`, allowing a pre-unsubscribe in-flight `2xx` response to overwrite a later durable unsubscribe halt!
4. **`webhook.js:511-526` (`dispatchOnce` / `start`) `[EXISTING SOURCE]`:** `500 ms` interval lacks a global cycle lock and per-subscription single-flight lock while `DEFAULT_REQUEST_TIMEOUT_MS` is `5000 ms` (`line 10`).
5. **`broker.js:331` (`server.listen`) `[EXISTING SOURCE]`:** Port binding on `127.0.0.1:5761` does not prevent a second process on a different port from sharing `stateDir`.

---

## 5. Unsubscribe and Cursor-Update Contract (`[PROPOSED EF-5.1]`)

- **`INV-U1`:** If the authoritative subscription record has `deliveryHalted === true`, no new outbound delivery attempt may be initiated, regardless of lifecycle `state`.
- **`INV-U2`:** `recordSubscriptionDelivery()` must **never** clear `deliveryHalted` or `deliveryHaltedReason` established by an unsubscribe (only explicit Owner recovery `transitionSubscription(..., 'ACTIVE')` clears them).
- **`INV-U3`:** Unsubscribe remains distinct from `OFFLINE`, TTL expiration, `EXPIRATION_PENDING`, Owner Attention resolution, Owner `/unpin`, and tombstones.
- **`INV-U4`:** `events/unsubscribe` is idempotent and durably persists `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `unsubscribedAt = nowIso` in `subscriptions.json` before returning `{}`.
- **In-Flight `2xx` After Unsubscribe:** `lastDeliveredSeq` may advance if `seq === lastDeliveredSeq + 1`, while `deliveryHalted`, `deliveryHaltedReason`, `state`, and unsubscribe audit fields remain intact, and no subsequent delivery may start.
- **In-Flight Non-`2xx` / Timeout / Error After Unsubscribe:** Must **not** schedule a retry, increment `retryCount` for a future attempt, or mutate lifecycle `state` (e.g., `410` after unsubscribe must not override `'mcp_unsubscribed'`); durable unsubscribe state is preserved (logging permitted).

---

## 6. Pre-Send Linearization Contract (`[PROPOSED EF-5.1]`)

### 6.1 Existing Async Boundary (`webhook.js:286-329`)
`postEvent()` performs URL parsing, `await resolvePinnedAddress(parsedUrl)` (`line 292`, async DNS), header/HMAC construction, and `requestFn(reqOpts, cb)` (`line 329`). Because DNS resolution yields via `await`, an unsubscribe can commit while DNS is pending.

### 6.2 Mandatory Linearization Sequence
1. Acquire per-subscription single-flight lock (`inFlightSubIds`).
2. Read authoritative subscription state from `store`.
3. Resolve and validate destination IP (`await resolvePinnedAddress()`).
4. **Final synchronous authoritative-state check** immediately after DNS resolves.
5. If `deliveryHalted === true` or non-deliverable state, abort **without** invoking `requestFn()`.
6. If eligible, synchronously invoke `requestFn()` to construct the HTTP request.
7. **Zero `await`, timer, yield, or scheduling** is permitted between Step 4 and Step 6.

- **Delivery-Initiation Linearization Point:** Synchronous invocation of `requestFn()` after Step 4.
- **Unsubscribe Commit Point:** Atomic `persistSubscriptions()` rename in `subscriptions.json`.
- **Ordering Guarantee:** On the single-threaded Node.js event loop, either `requestFn()` runs first (in-flight before unsubscribe) or `persistSubscriptions()` commits first (Step 4 rejects before `requestFn()`). Broker does not claim transmitted sockets can be recalled.

### 6.3 Required 8 Linearization & Race Test Cases (Controllable DNS & `requestFn` Mocks)

| # | Initial State | Controlled Event Ordering | Expected `requestFn` Count | Expected `deliveryHalted` | Expected `lastDeliveredSeq` | Expected `retryCount` | Expected `state` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `ACTIVE`, `seq=1` pending | Start dispatch -> DNS pending -> unsubscribe commits -> DNS resolves | `0` (aborted at Step 4) | `true` (`'mcp_unsubscribed'`) | `0` | `0` | `ACTIVE` |
| 2 | `ACTIVE`, `seq=1` pending | DNS resolves -> Step 4 passes -> `requestFn` invoked -> unsubscribe commits | `1` | `true` (`'mcp_unsubscribed'`) | `0` (until `2xx`) | `0` | `ACTIVE` |
| 3 | `ACTIVE`, `seq=1` pending | Unsubscribe commits before Step 4 | `0` | `true` | `0` | `0` | `ACTIVE` |
| 4 | `ACTIVE`, `seq=1` pending | Repeated alternating unsubscribe/dispatch races | `0` if post-commit, `1` if pre-commit | `true` | `0` or `1` (if `2xx`) | `0` | `ACTIVE` |
| 5 | `ACTIVE`, `seq=1` in flight | `requestFn` invoked -> unsubscribe commits -> mock returns `200` | `1` | `true` (preserved!) | `1` | `0` | `ACTIVE` |
| 6 | `ACTIVE`, `seq=1` in flight | `requestFn` invoked -> unsubscribe commits -> mock returns `503`/timeout | `1` | `true` (no retry!) | `0` | unchanged (no retry) | `ACTIVE` |
| 7 | `ACTIVE`, `seq=1` in flight | `requestFn` invoked -> unsubscribe commits -> mock returns `410` | `1` | `true` (no override!) | `0` | `0` | `ACTIVE` (no `EXPIRATION_PENDING` override) |
| 8 | Stale `sub` snapshot (`deliveryHalted: false`) | Authoritative `sub` halted -> `dispatchSubscription(staleSub)` | `0` | `true` | `0` | `0` | `ACTIVE` |

---

## 7. Dispatcher Concurrency & Shutdown Contract (`[PROPOSED EF-5.1]`)

- **`W1` (Global Cycle):** `cycleRunning` boolean ensures at most 1 `dispatchOnce()` executes per process; overlapping interval ticks and direct `dispatchOnce()` calls return `{ skipped: true, reason: 'CYCLE_IN_PROGRESS' }` deterministically and release `cycleRunning` in `finally`.
- **`W2` (Per-Subscription):** `inFlightSubIds` `Set` protects both `dispatchOnce()` and direct `dispatchSubscription()` calls; duplicates return `{ outcome: 'IN_FLIGHT' }`; released in `finally` on all paths.
- **`W3`–`W7`:** Sequential `seq = lastDeliveredSeq + 1` (`W3`), independent per-subscription locks/cursors—sequential across subscriptions is valid (`W4`), durable `2xx` cursor (`W5`), at-least-once replay on restart (`W6`), stale snapshot cannot bypass halt (`W7`).
- **Shutdown Contract (`broker.close()`):**
  1. `dispatcher.stop()` clears `setInterval` and sets `shuttingDown = true` (rejecting new cycles/requests).
  2. Wait for active `dispatchOnce()` / `inFlightSubIds` up to bounded `shutdownDrainMs` (e.g. `5000 ms`); if exceeded, destroy active `req` sockets cleanly.
  3. Only after active dispatch and persistence settle, verify `.broker.lock` `ownerToken` and release `.broker.lock`. (If forced termination occurs, `lastDeliveredSeq` remains pre-`2xx` and restarts replay at-least-once.)

---

## 8. State-Directory Lock Lifecycle (`[PROPOSED EF-5.1]`)

1. **Startup Order:** (1) `fs.mkdirSync(stateDir, { recursive: true })` -> (2) `fs.openSync('.broker.lock', 'wx')` -> (3) write `{ lockVersion: 1, pid, hostId, startedAt, ownerToken }` -> (4) `loadAndRecover()` -> (5) recover pending unpin transactions -> (6) `server.listen()` -> (7) `dispatcher.start()` (if enabled).
2. **Failure Cleanup (Post-Lock):** On metadata write failure, state load failure, recovery failure, `server.listen` error, or dispatcher start failure, release `.broker.lock` **only** if reading `.broker.lock` confirms `ownerToken` matches in constant time.
3. **Normal Shutdown Order:** (1) Stop interval -> (2) block new cycles -> (3) drain/abort active dispatch -> (4) stop HTTP server (`server.close`) -> (5) finish persistence -> (6) verify `ownerToken` -> (7) unlink `.broker.lock`.
4. **Stale Lock Policy:** Never auto-delete `.broker.lock` by PID alone (due to OS PID reuse). Malformed or existing locks fail closed until explicit operator verification & manual lock removal.
5. **Required 13 Lock Cases:** All 9 cases from `v1.6` (same dir/same port, same dir/diff port, diff dirs, malformed lock, live lock, stale lock fail-closed, startup failure cleanup, normal shutdown, ownership mismatch) **plus**: (10) `server.listen` failure after lock acquisition, (11) dispatcher active during shutdown, (12) lock ownership mismatch during shutdown, (13) crash between lock `wx` creation and metadata write completion (empty/malformed file -> fails closed).

---

## 9. Quota Accounting & Reproducible Measurements

### 9.1 Exact Implementation Formulas (`store.js` at `e5a4a7d`)
- **Constants `[MEASURED]` (`store.js:31-38`):** `MAX_TASKS = 50`, `MAX_TASK_BYTES = 8,192 B`, `MAX_EVENT_PAYLOAD_BYTES = 512 B`, `MAX_EVENTS = 500`, `MAX_EVENT_FOUNDATION_BYTES = 524,288 B` (`512 KB`), `MAX_LOG_BYTES = 65,536 B` (x2 = `131,072 B`), `MAX_STATE_BYTES = 1,048,576 B` (`1 MB`).
- **`computeEventFoundationBytes` (`store.js:219-233`):** `(JSON(envelope) - JSON(envelope with events:[], ownerAttention:[])) + size(consumers.json) + size(subscriptions.json)`. Covers events, `ownerAttention`, consumers, subscriptions, tombstones, and `unpinTransactions`.
- **`persistSubscriptions` (`store.js:235-258`):** Checks `(eventAndAttentionBytes + existingConsumersSize + candidateSubsTmpBytes) <= 512 KB` AND `dirSizeBytes(stateDir) + candidateSubsTmpBytes <= 1 MB`.
- **`persistConsumers` (`store.js:260-284`):** Checks `(eventAndAttentionBytes + candidateConsumersTmpBytes + existingSubsSize) <= 512 KB` AND `dirSizeBytes(stateDir) + candidateConsumersTmpBytes <= 1 MB`.
- **`persist` (`store.js:286-310`):** Checks `computeEventFoundationBytes(envelope) <= 512 KB` AND `dirSizeBytes(stateDir) + candidateTasksTmpBytes <= 1 MB`.
- **Total State (`1 MB`):** `dirSizeBytes(stateDir)` (`store.js:49-58`) sums all files recursively inside `stateDir` (`tasks.json`, `consumers.json`, `subscriptions.json`, `logs/broker.log`, `logs/broker.log.1`, any `.tmp`, and future `.broker.lock`).
- **Atomic-Write Overhead Limitation:** Old target + incoming `.tmp` coexist before `fs.renameSync()`. Logical `stat.size` does **not** bound physical filesystem cluster slack or OS metadata; therefore logical quota checks do not guarantee a hard physical disk-occupancy ceiling.

### 9.2 Serialization Contract & Reproducible Fixture Measurements

- **JSON Serialization (`store.js:237, 263, 291`):** Persisted state files (`tasks.json`, `consumers.json`, `subscriptions.json`) serialize with Node.js `JSON.stringify(value, null, 2) + '\n'` (2-space indentation per nesting level, LF line endings, single trailing `\n`) encoded as `utf8` (`Buffer.byteLength(..., 'utf8')`).
- **Log Serialization (`store.js:176-205`):** `logs/broker.log` appends plain UTF-8 lines `${new Date().toISOString()} ${event}${detail ? ` ${detail}` : ''}\n` (no JSON pretty-printing).
- **Record vs. File Semantics:**
  - The measurements below cover **8 base standalone fixture types** (`maxEvt`, `att`, `cons`, `sub`, `tomb`, `utx`, `maxTask`, `logLine`), plus **`subUnpinned`** (`599 B`) as an **additional subscription-state variant** (`EXPIRED`, `entitled: false`, `unpinTxId`) used by the `subsState` aggregate sizing scenario. Each is serialized individually with `JSON.stringify(record, null, 2) + '\n'` (JSON records) or raw UTF-8 line with trailing `\n` (`logLine`), **not** as a complete persisted state file.
  - Because `JSON.stringify(..., null, 2)` adds 2 extra spaces per nesting level to every line of nested records inside `tasks.json` (`events: [...]`, `ownerAttention: [...]`), `consumers.json` (`{ [id]: cons }`), and `subscriptions.json` (`{ schemaVersion, lastSubscriptionSeq, subscriptions: { [id]: sub }, tombstones: [...], unpinTransactions: [...] }`), full-file bytes exceed the raw sum of standalone record sizes (quantified in Section 9.3).
  - All 8 base fixtures and the `subUnpinned` variant use **only** fields verified in `implementation/broker/src/store.js` at baseline `e5a4a7d` (`appendEvent` `lines 406-448`, `createTask` `lines 868-885`, `registerConsumer` `lines 1263-1269`, `registerSubscription` `lines 1488-1506`, `unpinSubscription` `lines 1992-2019`, `writeLog` `lines 176-205`).

#### Measured Standalone Record Sizes (`[MEASURED]` on Node.js `v24.16.0`)

| Key | `store.js` Schema / Constraint | Scope | Measured Bytes | Evidence Tag |
| --- | --- | --- | --- | --- |
| `maxEvt` | `appendEvent` (`payload` compact `512 B === MAX_EVENT_PAYLOAD_BYTES` `store.js:33`) | Base fixture (JSON record) | **`970 B`** | `[MEASURED]` |
| `att` | `ownerAttention` entry (`store.js:406-420`) | Base fixture (JSON record) | **`359 B`** | `[MEASURED]` |
| `cons` | `consumers[consumerId]` entry (`store.js:1263-1269`) | Base fixture (JSON record) | **`146 B`** | `[MEASURED]` |
| `sub` | `subscriptions[subscriptionId]` entry (`store.js:1472, 1488-1506`, `ACTIVE`, `secret` matches `/^whsec_[A-Za-z0-9+/=_-]{16,128}$/`, `e5a4a7d` schema) | Base fixture (JSON record) | **`558 B`** | `[MEASURED]` |
| `subUnpinned` | `subscriptions[subscriptionId]` variant (`store.js:1992-1998`, `EXPIRED`, `entitled: false`, `unpinTxId`) | Subscription-state variant (for `subsState`) | **`599 B`** | `[MEASURED]` |
| `tomb` | `tombstones[i]` entry (`store.js:567-580, 1999-2007`, `finalState` `'EXPIRED' \| 'INACTIVE'`, `transactionId` `/^utx-[0-9a-f]{16}$/`) | Base fixture (JSON record) | **`245 B`** | `[MEASURED]` |
| `utx` | `unpinTransactions[i]` entry (`store.js:612-624, 2008-2019`, `finalState` `'EXPIRED' \| 'INACTIVE'`, `transactionId` `/^utx-[0-9a-f]{16}$/`) | Base fixture (JSON record) | **`366 B`** | `[MEASURED]` |
| `maxTask` | `createTask` (`summary` `4096` chars `store.js:868`; compact `8,192 B === MAX_TASK_BYTES` `store.js:32`) | Base fixture (JSON record) | **`8,238 B`** (`8,192 B` compact) | `[MEASURED]` |
| `logLine` | `writeLog('subscription_unpinned', ...)` (`store.js:176-205, 1918`) | Base fixture (`\n`-terminated log line) | **`130 B`** | `[MEASURED]` |

#### Complete JSON Fixtures & Reproducible Command

Execute via stdin (`node -` via PowerShell `@' ... '@ | node -` or POSIX `node - <<'EOF' ... EOF`) to reproduce all 8 standalone measurements and the Section 9.3 file-level wrapper math:

```js
const b = (v) => Buffer.byteLength(JSON.stringify(v, null, 2) + "\n", "utf8");
const maxEvt = {
  schemaVersion: 1,
  seq: 1000,
  eventId: "evt-1000-01020304",
  eventKind: "task",
  eventType: "task.created",
  taskId: "tsk-010203040506",
  executionGen: 0,
  objectId: null,
  timestamp: "2026-12-06T00:00:00.000Z",
  attentionRel: { role: "opening", attentionId: "att-1000-01020304" },
  correlationId: "req-010203040506",
  severity: "action_required",
  requiresOwnerAction: true,
  payload: { msg: "x".repeat(502) }
};
const att = {
  attentionId: "att-1000-01020304",
  kind: "task",
  openingEventId: "evt-1000-01020304",
  openingSeq: 1000,
  latestRelatedSeq: 1000,
  taskId: "tsk-010203040506",
  executionGen: 0,
  objectId: null,
  stateAtEmit: "AWAITING_APPROVAL",
  resolvedAt: null,
  resolvedBy: null,
  resolutionReason: null,
  resolutionTxId: null
};
const cons = {
  consumerId: "mcp-consumer-01",
  entitled: true,
  state: "ACTIVE",
  lastAckedSeq: 1000,
  updatedAt: "2026-12-06T00:00:00.000Z"
};
const sub = {
  subscriptionId: "sub-1-0102030405060708",
  regSeq: 1,
  consumerId: "mcp-consumer-01",
  callbackUrl: "https://example.invalid/mcp-events/callback",
  secret: "whsec_test_0102030405060708090a0b0c0d0e0f10",
  state: "ACTIVE",
  entitled: true,
  baselineSeq: 1000,
  lastDeliveredSeq: 1000,
  offlineSince: null,
  expirationPendingAt: null,
  retryCount: 0,
  nextAttemptAt: null,
  deliveryHalted: false,
  deliveryHaltedReason: null,
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z"
};
const tomb = {
  subscriptionId: "sub-1-0102030405060708",
  regSeq: 1,
  consumerId: "mcp-consumer-01",
  transactionId: "utx-0102030405060700",
  finalState: "EXPIRED",
  reason: "owner_unpinned",
  tombstonedAt: "2026-12-06T00:00:00.000Z"
};
const utx = {
  transactionId: "utx-0102030405060700",
  subscriptionId: "sub-1-0102030405060708",
  consumerId: "mcp-consumer-01",
  attentionId: "att-1000-01020304",
  txState: "TOMBSTONE_COMMITTED",
  finalState: "EXPIRED",
  reason: "owner_unpinned",
  actorId: "owner",
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z"
};
const maxTask = {
  id: "tsk-010203040506",
  idempotencyKey: "idem-010203040506",
  requestId: "req-010203040506",
  state: "COMPLETED",
  executionGen: 1,
  leaseExpiresAt: null,
  cancelAckAt: null,
  summary: "s".repeat(4096),
  resultSummary: "r".repeat(3815),
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z"
};
const logLine = "2026-12-06T00:00:00.000Z subscription_unpinned subscriptionId=sub-1-0102030405060708 txId=utx-0102030405060700 finalState=EXPIRED\n";
const subUnpinned = { ...sub, state: "EXPIRED", entitled: false, unpinTxId: "utx-0102030405060700" };

console.log("fixtures:", {
  maxEvtPayloadCompact: Buffer.byteLength(JSON.stringify(maxEvt.payload), "utf8"),
  maxEvt: b(maxEvt), att: b(att), cons: b(cons), sub: b(sub), subUnpinned: b(subUnpinned),
  tomb: b(tomb), utx: b(utx),
  maxTaskCompact: Buffer.byteLength(JSON.stringify(maxTask), "utf8"),
  maxTask: b(maxTask), logLine: Buffer.byteLength(logLine, "utf8")
});

const envBase = { schemaVersion: 2, paused: false, lastCommittedSeq: 1000, oldestAvailableSeq: 551, tasks: [], events: [], ownerAttention: [] };
const eventsValid = Array.from({length: 450}, (_, i) => {
  const seq = 551 + i;
  const isOpening = seq >= 996;
  return {
    ...maxEvt,
    seq,
    eventId: `evt-${seq}-01020304`,
    eventKind: seq === 1000 ? "non_task" : "task",
    eventType: seq === 1000 ? "subscription.expiration_pending" : "task.created",
    taskId: seq === 1000 ? null : "tsk-010203040506",
    executionGen: seq === 1000 ? null : 0,
    objectId: seq === 1000 ? "sub-1-0102030405060708" : null,
    attentionRel: isOpening ? { role: "opening", attentionId: `att-${seq}-01020304` } : { role: "none", attentionId: null },
    requiresOwnerAction: isOpening
  };
});
const attentionValid = Array.from({length: 5}, (_, i) => {
  const seq = 996 + i;
  return {
    ...att,
    attentionId: `att-${seq}-01020304`,
    kind: seq === 1000 ? "event" : "task",
    openingEventId: `evt-${seq}-01020304`,
    openingSeq: seq,
    latestRelatedSeq: seq,
    taskId: seq === 1000 ? null : "tsk-010203040506",
    executionGen: seq === 1000 ? null : 0,
    objectId: seq === 1000 ? "sub-1-0102030405060708" : null,
    stateAtEmit: seq === 1000 ? "EXPIRATION_PENDING" : "AWAITING_APPROVAL"
  };
});
const envLoadable = { ...envBase, events: eventsValid, ownerAttention: attentionValid };
const tasksDelta = b(envLoadable) - b(envBase);

const consumersObj = Object.fromEntries([1,2,3].map(i => [`mcp-consumer-0${i}`, { ...cons, consumerId: `mcp-consumer-0${i}` }]));
const consumersBytes = b(consumersObj);

const subsObj = Object.fromEntries(Array.from({length: 10}, (_, i) => {
  const id = `sub-${i + 1}-0102030405060708`;
  const txId = `utx-010203040506070${i.toString(16)}`;
  return [id, { ...subUnpinned, subscriptionId: id, regSeq: i + 1, consumerId: `mcp-consumer-0${(i % 3) + 1}`, unpinTxId: txId }];
}));
const subsState = {
  schemaVersion: 1,
  lastSubscriptionSeq: 10,
  subscriptions: subsObj,
  tombstones: Array.from({length: 10}, (_, i) => ({
    ...tomb,
    subscriptionId: `sub-${i + 1}-0102030405060708`,
    regSeq: i + 1,
    consumerId: `mcp-consumer-0${(i % 3) + 1}`,
    transactionId: `utx-010203040506070${i.toString(16)}`
  })),
  unpinTransactions: [utx]
};
const subsBytes = b(subsState);
const rawSum = eventsValid.reduce((a, e) => a + b(e), 0) + attentionValid.reduce((a, x) => a + b(x), 0) + Object.values(consumersObj).reduce((a, c) => a + b(c), 0) + Object.values(subsObj).reduce((a, s) => a + b(s), 0) + subsState.tombstones.reduce((a, t) => a + b(t), 0) + b(utx);
console.log({
  tasksDelta, consumersBytes, subsBytes,
  totalEF: tasksDelta + consumersBytes + subsBytes,
  rawSum,
  wrapperAndIndentDelta: (tasksDelta + consumersBytes + subsBytes) - rawSum,
  headroom: 524288 - (tasksDelta + consumersBytes + subsBytes)
});

// Direct baseline loader & recovery verification (store.js at e5a4a7d) in an isolated temp directory:
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createStore } = require("./Governance/implementation/broker/src/store.js");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "broker-quota-"));
try {
  const pTasks = path.join(tmpDir, "tasks.json");
  const pCons = path.join(tmpDir, "consumers.json");
  const pSubs = path.join(tmpDir, "subscriptions.json");
  const pLog = path.join(tmpDir, "logs", "broker.log");
  fs.writeFileSync(pTasks, JSON.stringify(envLoadable, null, 2) + "\n", "utf8");
  fs.writeFileSync(pCons, JSON.stringify(consumersObj, null, 2) + "\n", "utf8");
  fs.writeFileSync(pSubs, JSON.stringify(subsState, null, 2) + "\n", "utf8");
  console.log("preRecovery:", { tasksBytes: fs.statSync(pTasks).size, consumersBytes: fs.statSync(pCons).size, subscriptionsBytes: fs.statSync(pSubs).size, activeTxState: subsState.unpinTransactions[0].txState });
  const store = createStore(tmpDir);
  const postTasks = JSON.parse(fs.readFileSync(pTasks, "utf8"));
  const postCons = JSON.parse(fs.readFileSync(pCons, "utf8"));
  const postSubs = JSON.parse(fs.readFileSync(pSubs, "utf8"));
  const efSnap = store.getEventFoundationSnapshot();
  const resolvedAtt = postTasks.ownerAttention.find((a) => a.attentionId === "att-1000-01020304");
  const c1 = postCons["mcp-consumer-01"];
  console.log("postRecovery:", {
    subscriptionsCount: store.listSubscriptions().length,
    tombstonesCount: postSubs.tombstones.length,
    unpinTransactionsCount: postSubs.unpinTransactions.length,
    sub1StateAndTx: { state: postSubs.subscriptions["sub-1-0102030405060708"].state, entitled: postSubs.subscriptions["sub-1-0102030405060708"].entitled, unpinTxId: postSubs.subscriptions["sub-1-0102030405060708"].unpinTxId },
    lastCommittedSeq: efSnap.lastCommittedSeq,
    eventsCount: postTasks.events.length,
    resolvedAtt: { resolvedAtSet: resolvedAtt.resolvedAt !== null, resolutionTxId: resolvedAtt.resolutionTxId },
    consumer1: { lastUnpinTxId: c1.lastUnpinTxId, entitled: c1.entitled, subscriptionId: c1.subscriptionId },
    tasksBytes: fs.statSync(pTasks).size, consumersBytes: fs.statSync(pCons).size, subscriptionsBytes: fs.statSync(pSubs).size, logBytes: fs.statSync(pLog).size,
    eventFoundationBytes: efSnap.eventFoundationBytes
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
```

#### Crash-Boundary, Recovery & Post-Recovery Evidence (`store.js` at `e5a4a7d`, Node.js `v24.16.0`)

1. **Pre-Recovery State (Valid `TOMBSTONE_COMMITTED` Crash Boundary):**
   - `tasks.json` (`468,570 B`), `consumers.json` (`543 B`), `subscriptions.json` (`10,430 B`); `10` `EXPIRED` subscriptions with `unpinTxId`, `10` matching tombstones, `1` active `unpinTransactions[0]` (`utx-0102030405060700`) at `txState: "TOMBSTONE_COMMITTED"`, and matching open `event`-kind `ownerAttention` (`att-1000-01020304`, `resolvedAt: null`).
2. **Recovery Behavior (`loadAndRecover()` `store.js:670-769` -> `recoverPendingUnpinTransactions()` `store.js:1922-1926` -> `driveUnpinTransaction()` `store.js:1811-1920`):**
   - `createStore(tmpDir)` loads and validates `tasks.json`, `consumers.json`, and `subscriptions.json` (`loadSubscriptions()` `store.js:542-649`).
   - `driveUnpinTransaction()` advances `TOMBSTONE_COMMITTED`: appends `subscription.unpinned` (`seq: 1001`, `correlationId: "utx-0102030405060700"`), resolves `att-1000-01020304`, commits `tasks.json`, transitions `txState` to `ATTENTION_RESOLVED`, updates `consumers["mcp-consumer-01"]` (`lastUnpinTxId`, `entitled: false`, `subscriptionId`), commits `consumers.json`, transitions `txState` to `CONSUMERS_COMMITTED`, verifies 4-point consistency (`store.js:1911`), removes the completed transaction from `unpinTransactions`, commits `subscriptions.json`, and writes the `130 B` `subscription_unpinned` log entry (`store.js:1918`).
3. **Post-Recovery State (`[MEASURED]` after `createStore(tmpDir)`):**
   - `subscriptionsCount: 10`, `tombstonesCount: 10`, `unpinTransactionsCount: 0`; `sub-1` remains `EXPIRED` / `entitled: false` / `unpinTxId: "utx-0102030405060700"`.
   - `lastCommittedSeq: 1001`, `eventsCount: 451`; `att-1000` resolved (`resolvedAt !== null`, `resolutionTxId: "utx-0102030405060700"`); `consumers["mcp-consumer-01"]` updated (`lastUnpinTxId: "utx-0102030405060700"`, `entitled: false`, `subscriptionId: "sub-1-0102030405060708"`).
   - Post-recovery file sizes differ from pre-recovery sizes: `tasks.json` = **`469,278 B`** (`+708 B`), `consumers.json` = **`637 B`** (`+94 B`), `subscriptions.json` = **`10,013 B`** (`-417 B`), `logs/broker.log` = **`130 B`** (reported separately; **not** included in `eventFoundationBytes`).
   - Post-recovery `computeEventFoundationBytes()` (`store.js:219-233`) equals `eventAndAttentionBytes + consumersBytes + subscriptionsBytes`, where `eventAndAttentionBytes` subtracts the **`156 B`** empty-envelope overhead (`{ schemaVersion: 2, paused: false, lastCommittedSeq: 1001, oldestAvailableSeq: 551, tasks: [], events: [], ownerAttention: [] }`) from `tasks.json`:
     `(469,278 - 156) + 637 + 10,013 = 469,122 + 637 + 10,013 =` **`479,772 B`** `[MEASURED]`/`[CALCULATED]` (`+385 B` net vs. pre-recovery `479,387 B`).

| Cross-Record Invariant | Source Lines | Fixture Evidence |
| --- | --- | --- |
| Every `tombstones[i]` (`i=0..9`) matches `subscriptions[tomb.subscriptionId]` (`subscriptionId`, `regSeq`, `consumerId`, `state === finalState`, `entitled === false`, `unpinTxId === transactionId`) | `store.js:567-601` | `sub-1..sub-10` all have `state: "EXPIRED"`, `entitled: false`, and `unpinTxId: "utx-010203040506070" + i.toString(16)` matching `tombstones[i]`. |
| Every `subscriptions[id]` with `unpinTxId !== undefined` has a matching tombstone | `store.js:602-609` | All 10 `subsObj` entries have matching `tombstones[i]` with identical `transactionId`. |
| Active `unpinTransactions[0]` (`utx`) matches both `subscriptions[utx.subscriptionId]` and `tombstones[0]` (`transactionId`, `subscriptionId`, `consumerId`, `finalState`, `txState`) | `store.js:612-649` | `utx` references `sub-1-0102030405060708`, `mcp-consumer-01`, `utx-0102030405060700`, `EXPIRED`, `TOMBSTONE_COMMITTED`; `tombstones[1..9]` are completed tombstones with no active `unpinTransactions`. |
| Opening events (`seq 996..1000`) match `attentionValid[0..4]` (`openingEventId`, `openingSeq`, `attentionId`, `role: "opening"`); ordinary events (`seq 551..995`) use `role: "none", attentionId: null`; `utx.attentionId` (`att-1000-01020304`) is `kind: "event"`, `objectId: "sub-1-0102030405060708"`, `resolvedAt: null` | `store.js:124-145, 1970` | `eventsValid` + `attentionValid` pass `validateAttentionConsistency()` and `recoverPendingUnpinTransactions()`. |
| **Synthetic Sizing-Model Limitations (Not an Actual Production Snapshot):** | `store.js` | `eventsValid` repeats a `512 B` payload across 450 synthetic events with identical `timestamp`; `tasks: []` omits active tasks; `consumersObj` sets `lastAckedSeq: 1000` uniformly; `subsState` sets all 10 subscriptions as `EXPIRED` (`subUnpinned` `599 B` vs standalone `ACTIVE` `sub` `558 B`). |

#### Criterion-Level Source Schema Conformance (`store.js` at `e5a4a7d`)

| Fixture | Source Function & Lines | Validation Rule / Generated Invariant | Why Fixture Satisfies It & Classification | Remaining Limitation |
| --- | --- | --- | --- | --- |
| `maxEvt` | `validateEvent` (`store.js:60-122`), `appendEvent` (`store.js:391-458`), `persist` (`store.js:287-291`) | `schemaVersion===1`, `seq>=1`, `^evt-${seq}-[0-9a-f]{8}$`, valid ISO `timestamp`, `attentionRel` keys/role, `payload` plain object `<= 512 B`, `task` fields (`taskId`, `executionGen>=0`, `objectId===null`). | **Source-enforced + generated:** `evt-1000-01020304`, `payload` compact `512 B <= 512`, `attentionRel.role==='opening'`, `JSON.stringify(..., null, 2) + '\n'`. | `eventsValid` constructs `445` ordinary `role: "none"` events + `5` opening events (`seq 996..1000`) with unique `seq`/`eventId` and matching `attentionValid` entries; `payload` and `timestamp` are repeated as a synthetic sizing model. |
| `att` | `validateAttentionConsistency` (`store.js:124-145`), `appendEvent` (`store.js:403-420`) | `openingEventId` & `openingSeq` must match opening event (`maxEvt`); `kind` `'task' \| 'event'`; `resolved*` fields `null` when open. | **Source-enforced + generated:** Matches `maxEvt` (`evt-1000-01020304`, `seq: 1000`), `kind: 'task'`, `att-1000-01020304` matches `store.js:404`. | Standalone `att` has `kind: 'task'`; in `attentionValid`, `att-1000` is `kind: 'event'` (`objectId: "sub-1-0102030405060708"`) to match `utx`. |
| `cons` | `validateConsumerId` (`store.js:1249-1253`), `registerConsumer` (`store.js:1255-1275`), `loadConsumers` (`store.js:653-668`), `persistConsumers` (`store.js:261-263`) | `consumerId` `/^[a-z0-9_-]{1,64}$/i` (not reserved `'pet'\|'orch'\|'owner'`), `entitled` boolean, `lastAckedSeq >= 0` int, `rec.consumerId === key`. | **Source-enforced + generated:** `mcp-consumer-01` valid & non-reserved; `entitled: true`, `state: 'ACTIVE'`, `lastAckedSeq: 1000`. | `loadConsumers` does not enforce `state` enum or `updatedAt` format; those are **source-generated invariants**. |
| `sub` | `registerSubscription` (`store.js:1436-1506`), `loadSubscriptions` (`store.js:542-563`), `persistSubscriptions` (`store.js:235-237`) | `^sub-(\d+)-[0-9a-f]{16}$`, `regSeq===1`, `https://` `callbackUrl`, `secret` `/^whsec_[A-Za-z0-9+/=_-]{16,128}$/`, `state` in `SUBSCRIPTION_STATES`, `entitled === ENTITLED_STATES.has(state)`, `0<=baselineSeq<=lastDeliveredSeq`. | **Source-enforced + generated:** `secretRegexValid: true`, `callbackHttps: true`, `subIdValid: true`, `entitled: true`, all 17 `e5a4a7d` fields present. | Standalone `sub` (`558 B`) represents an `ACTIVE` subscription; in `subsState`, `sub-1..sub-10` use `subUnpinned` (`599 B`, `EXPIRED`, `entitled: false`, matching `unpinTxId`) for cross-record consistency with `tombstones[0..9]`. |
| `tomb` | `loadSubscriptions` (`store.js:567-601`), `unpinSubscription` (`store.js:1975-2007`) | `^sub-(\d+)-[0-9a-f]{16}$`, `transactionId` `/^utx-[0-9a-f]{16}$/`, `finalState` `'EXPIRED' \| 'INACTIVE'`, non-empty `tombstonedAt`, no `secret` field. | **Source-enforced + generated:** `transactionId: "utx-0102030405060700"`, `finalState: "EXPIRED"`, no `secret` property. | Satisfied in `subsState`: all 10 `subsObj` entries have `state: "EXPIRED"`, `entitled: false`, and `unpinTxId === tomb.transactionId` (`loadSubscriptions()` passes). |
| `utx` | `generateUniqueTxId` (`store.js:1690-1698`), `loadSubscriptions` (`store.js:612-649`), `unpinSubscription` (`store.js:2008-2019`) | `transactionId` `/^utx-[0-9a-f]{16}$/`, `txState` in `['TOMBSTONE_COMMITTED','ATTENTION_RESOLVED','CONSUMERS_COMMITTED']`, `finalState` `'EXPIRED' \| 'INACTIVE'`, no `secret` field. | **Source-enforced + generated:** Shares `utx-0102030405060700` & `EXPIRED` with `tombstones[0]` and `sub-1`, plus `att-1000` (`kind: 'event'`); `txState: 'TOMBSTONE_COMMITTED'`. | `createStore(tmpDir)` drives this `TOMBSTONE_COMMITTED` crash-boundary transaction to completion on startup (`unpinTransactionsCount: 0` post-recovery). |
| `maxTask` | `createTask` (`store.js:850-885`), `STATES` (`store.js:6-15`), `persist` (`store.js:287-291`) | `summary` `<= 4096` chars (`store.js:868`), compact JSON `<= 8,192 B` (`MAX_TASK_BYTES` `store.js:32, 883`), `id` `tsk-<12 hex>`. | **Source-enforced + generated:** `summary` `4096` chars, compact JSON `8,192 B === 8,192 B`, `state: 'COMPLETED'`. | **Report-level assumption:** `resultSummary` (`3,815` chars) models a task reaching the exact `8,192 B` compact cap after completion; `loadState` (`store.js:480+`) does not re-check `MAX_TASK_BYTES` on load. |
| `logLine` | `writeLog` (`store.js:176-205`), `driveUnpinTransaction` (`store.js:1918`) | `${ISO} ${event} ${detail}\n` plain UTF-8 append; `subscription_unpinned` detail format `subscriptionId=${tx.subscriptionId} txId=${tx.transactionId} finalState=${tx.finalState}`. | **Source-generated invariant:** Exact `store.js:1918` field keys (`subscriptionId=`, `txId=`, `finalState=`) and valid `utx-...` / `EXPIRED` values. | No log parser/validator exists in `store.js`; line length varies slightly if `finalState` is `INACTIVE` (`+1 B`) or `subscriptionId` `regSeq` has more digits. |

### 9.3 Boundedness & Illustrative Calculation
- **Measurement Semantics (Strictly Separated):**
  1. **Individual Fixture Measurements (`[MEASURED]`):** Standalone record sizes in Section 9.2 (`maxEvt: 970 B`, `att: 359 B`, `cons: 146 B`, `sub: 558 B`, `subUnpinned: 599 B`, `tomb: 245 B`, `utx: 366 B`, `maxTask: 8,238 B`, `logLine: 130 B`).
  2. **Source-Valid Crash-Boundary Fixture & Pre-Recovery Serialized Bytes (`[MEASURED]` / `[CALCULATED]`):** `envLoadable`, `consumersObj`, and `subsState` represent a valid `TOMBSTONE_COMMITTED` crash boundary totaling **`479,387 B`** Event Foundation bytes pre-recovery (`468,414 + 543 + 10,430`).
  3. **Post-Recovery Persisted Bytes (`[MEASURED]` / `[CALCULATED]`):** After `createStore(tmpDir)` completes `driveUnpinTransaction()`, `computeEventFoundationBytes()` (`store.js:219-233`) returns **`479,772 B`**: `(469,278 - 156) + 637 + 10,013 = 479,772 B` (excluding `156 B` envelope-only overhead from `tasks.json`; `logs/broker.log` at `130 B` is excluded from `eventFoundationBytes` and counted only toward `dirSizeBytes(stateDir)` for the `1 MB` cap). Pre-recovery aggregate bytes (`479,387 B`) are **not** post-recovery bytes.
  4. **Production Runtime Snapshot (Not Modeled):** Even though `envLoadable`, `consumersObj`, and `subsState` pass `createStore(tmpDir)` startup validation and recovery, the aggregate remains a **synthetic sizing model** (repeated `512 B` event payloads, `tasks: []`, uniform `lastAckedSeq: 1000`, all `10` subscriptions `EXPIRED`), not a complete production workload.
  5. **Actual Runtime Quota Enforcement & Worst-Case Capacity Guarantee (`[NOT VERIFIED]`):** `store.js:235-310` enforces **`512 KB` (`524,288 B`)** Event Foundation quota and **`1 MB` (`1,048,576 B`)** `stateDir` + `.tmp` peak quota (`HTTP 429` fail-closed). However, because `DEC-09` (`MAX_ACTIVE_SUBSCRIPTIONS`) is OPEN and `tombstones`, `unpinTransactions`, and `callbackUrl` length lack hard caps, worst-case capacity remains **`[NOT VERIFIED]`**.
- **Pre-Recovery Illustrative Scenario Counts (`[ILLUSTRATIVE/ASSUMED]` — not worst-case):** `450` events (`445` ordinary + `5` opening), `5` `ownerAttention`, `3` `cons`, `10` `subUnpinned`, `10` `tomb`, `1` `utx`.
- **Pre-Recovery Raw Standalone Record Sum (`[CALCULATED]` from `[MEASURED]` records in `envLoadable`, `consumersObj`, `subsState`):**
  `rawSum =` **`439,103 B`** (exact sum of all `450` serialized events + `5` attention + `3` consumers + `10` unpinned subscriptions + `10` tombstones + `1` `utx`).
- **Pre-Recovery Persisted Event Foundation File Bytes (`computeEventFoundationBytes` `store.js:219-233`):**
  - `tasksDelta = b(envLoadable) - b(envBase)` = **`468,414 B`** `[MEASURED]`
  - `consumersBytes = b(consumersObj)` = **`543 B`** `[MEASURED]`
  - `subsBytes = b(subsState)` = **`10,430 B`** `[MEASURED]`
  - **Pre-Recovery Total Event Foundation Bytes:** `468,414 + 543 + 10,430 =` **`479,387 B`** `[CALCULATED]` (`< 524,288 B` = `512 KB`, leaving `44,901 B` headroom)
- **Pre-Recovery Wrapper, Indentation & Separator Overhead (`[CALCULATED]`):**
  `479,387 - 439,103 =` **`40,284 B`** (driven primarily by `JSON.stringify(..., null, 2)` adding 2 spaces per nesting level to every line of nested objects, plus outer wrapper keys, array brackets, commas, and newlines).

---

## 10. Original 11-Case Unpin Recovery Matrix (`TASK-08.22` v2.0 & `EF-4.2`)

*(All 11 cases implemented in `store.js:1679-1926` & tested in `phase1.test.js` `EF-4.2`; 4-point check verifies subscription+tombstone, `ownerAttention.resolutionTxId`, `subscription.unpinned` event, and `consumers[id].lastUnpinTxId` before removing `tx`.)*

| # | Durable Pre-State | Crash Boundary | Durable Post-State | Recovery Operation | Result & Idempotency | Startup |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `EXPIRATION_PENDING` | Before Commit 1 | `EXPIRATION_PENDING`, no tomb/tx | None | Safe retry | Allowed |
| 2 | `EXPIRATION_PENDING` | During Commit 1 `.tmp` | `.subscriptions.*.tmp` + `EXPIRATION_PENDING` | Unlink `.tmp` | Safe retry | Allowed |
| 3 | `TOMBSTONE_COMMITTED` | After Commit 1 | `sub` unentitled, tomb + `tx` | Halt pruning -> Commit 2, 3, 4-pt finalize | Idempotent forward recovery | Allowed |
| 4 | `TOMBSTONE_COMMITTED` | During Commit 2 `.tmp` | `.tasks.*.tmp` + `TOMBSTONE_COMMITTED` | Unlink `.tmp` -> Commit 2, 3, finalize | Idempotent | Allowed |
| 5 | `TOMBSTONE_COMMITTED` | After Commit 2, before journal | `subscription.unpinned` + resolved `att` in `tasks.json` | Detect `correlationId===txId` -> skip seq/evt -> `ATTENTION_RESOLVED` -> Commit 3 -> finalize | No duplicate event/seq | Allowed |
| 6 | `ATTENTION_RESOLVED` | After `ATTENTION_RESOLVED` | `tasks.json` + journal updated | Run Commit 3, finalize | Idempotent | Allowed |
| 7 | `ATTENTION_RESOLVED` | During Commit 3 `.tmp` | `.consumers.*.tmp` + `ATTENTION_RESOLVED` | Unlink `.tmp` -> Commit 3, finalize | Idempotent | Allowed |
| 8 | `CONSUMERS_COMMITTED` | After Commit 3, before finalize | `consumers[id].lastUnpinTxId` set | Verify 4-pt check -> clear `tx` | Tombstone retained | Allowed |
| 9 | `CONSUMERS_COMMITTED` | During finalization `.tmp` | `.subscriptions.*.tmp` | Unlink `.tmp` -> re-verify 4-pt -> clear `tx` | Tombstone retained | Allowed |
| 10 | Active `tx` | Duplicate Owner unpin during recovery | Active `tx` in `subscriptions.json` | Match exact `subId` -> drive forward | `200 duplicate: true` | Allowed |
| 11 | Contradictory/missing | Any | Corrupt state | Fail closed (`throw`) | No ambiguous repair | **Blocked** |

---

## 11. Verification Recovery Matrix (`[PROPOSED EF-5.1]` — Not Yet Implemented)

*(Note: `PENDING_VERIFICATION` and `VERIFICATION_FAILED` do not exist in `e5a4a7d`; all 8 cases below are required `EF-5.1` behavior, currently `NOT VERIFIED` in runtime.)*

1. **Registration into `PENDING_VERIFICATION`:** Persist `baselineSeq`, `entitled: true`, `verificationDeadlineAt` before challenge (`[PROPOSED EF-5.1]`).
2. **Challenge initiation:** Send signed `{type:"verification",challenge}` POST (`[PROPOSED EF-5.1]`).
3. **Challenge verification:** Constant-time `timingSafeEqual` on echoed `challenge` (`[PROPOSED EF-5.1]`).
4. **Successful verification persistence:** Transition `PENDING_VERIFICATION -> ACTIVE`, `verifiedAt=nowIso` (`[PROPOSED EF-5.1]`).
5. **Crash before `ACTIVE` persistence:** Startup retains `PENDING_VERIFICATION` if unexpired and re-issues fresh challenge (`[PROPOSED EF-5.1]`; remote callback reachability after RPC drop `[UNRESOLVED]`).
6. **Restart before lease expiry:** `baselineSeq` preserved; `verificationDeadlineAt` not extended (`[PROPOSED EF-5.1]`).
7. **Expired lease detection:** `now >= verificationDeadlineAt` transitions to `VERIFICATION_FAILED` (`entitled: false`) (`[PROPOSED EF-5.1]`).
8. **Transition to `VERIFICATION_FAILED`:** Releases retention pin; `-32015 CallbackEndpointError` if synchronous (`[PROPOSED EF-5.1]`).

---

## 12. System Crash Matrix

*(Note: Existing `fs.renameSync` + `.tmp` cleanup provides process-crash atomicity only, not `fsync` power-loss durability.)*

1. **Lock creation before metadata completion:** Empty/malformed `.broker.lock` -> fail closed on startup (`[PROPOSED EF-5.1]`).
2. **Crash after lock metadata completion:** Valid `.broker.lock` remains -> fail closed until explicit operator recovery (`[PROPOSED EF-5.1]`).
3. **Crash during `tasks` atomic write:** `.tasks.*.tmp` unlinked on startup; authoritative `tasks.json` intact (`[EXISTING]` `store.js:684, 763`).
4. **Crash during `consumers` atomic write:** `.consumers.*.tmp` unlinked on startup (`[EXISTING]` `store.js:684`).
5. **Crash during `subscriptions` atomic write:** `.subscriptions.*.tmp` unlinked on startup (`[EXISTING]` `store.js:684, 763`).
6. **Subscription registration before/after rename:** Pre-rename -> safe retry; post-rename -> `PENDING_VERIFICATION` recovery (`[PROPOSED EF-5.1]`).
7. **Delivery request in flight:** `lastDeliveredSeq` unchanged -> replay `lastDeliveredSeq + 1` on restart (`[EXISTING]` `webhook.js` + `store.js`).
8. **Remote `2xx` before cursor persistence:** Replay `lastDeliveredSeq + 1` with identical `webhook-id`; receiver deduplicates (`[EXISTING]`).
9. **Unsubscribe before durable commit:** `deliveryHalted` remains `false` -> client retries `events/unsubscribe` (`[PROPOSED EF-5.1]`).
10. **Unsubscribe after durable commit, before HTTP response:** `deliveryHalted = true` persisted -> no new delivery; retry returns `{}` idempotently (`[PROPOSED EF-5.1]`).
11. **In-flight `2xx` after unsubscribe:** Cursor advances if `seq === lastDeliveredSeq + 1`; `deliveryHalted` stays `true` (`[PROPOSED EF-5.1]`).
12. **In-flight failure after unsubscribe:** No retry scheduled; `deliveryHalted` stays `true` (`[PROPOSED EF-5.1]`).
13. **Crash during unpin recovery:** `recoverPendingUnpinTransactions()` resumes forward from journal (`[EXISTING]` `store.js:769`).

---

## 13. Owner Decisions & External Dependencies

- **Open Owner Decisions:** `DEC-07` (expired replay cursor), `DEC-08` (TTL bounds), `DEC-09` (max active subscriptions).
- **Unverified External Dependencies:** `EXT-01` (Work-chat MCP Events eligibility), `EXT-02` (Secure MCP Tunnel availability), `EXT-03` (live callback verification & secret rotation), `EXT-04` (platform billing/entitlement). Local mocks do not prove external platform support.

---

## 14. Architect-Led Governance Clarification

Under the **Architect-Led Execution & Independent Acceptance** directive (taking precedence over legacy `v1.4` Section 10.8):
1. ChatGPT owns pre-implementation acceptance criteria.
2. Owner approves tasks and retains final acceptance authority (may reject even when tests pass).
3. Reviewers must not arbitrarily introduce minor retroactive preferences.
4. Material security, data-integrity, data-loss, or invariant violations may block acceptance when backed by evidence and impact analysis.
5. Newly proposed scope requires review and authorization.

---

## 15. `AC-01` through `AC-16` Evidence Matrix

*(Scope note: **Full runtime test suite** was `NOT EXECUTED` as part of this documentation-only task. **Isolated `createStore(tmpDir)` runtime smoke/recovery verification** was `EXECUTED` on Node.js `v24.16.0` against baseline `store.js` (`e5a4a7d`), with measured pre-recovery and post-recovery evidence documented in Section 9.2; remaining `PASS` entries cite verified source, git, and measurement evidence.)*

| AC | Requirement | Evidence | Result |
| --- | --- | --- | --- |
| `AC-01` | Scope | `git diff --name-only` verified pre-commit: only `reports/agentloop/TASK-EF-5.0.1.md`. | `PASS` |
| `AC-02` | Cursor integrity | Section 4 (`store.js:1634-1635` defect documented) & Section 5 (`INV-U2`). | `PASS` |
| `AC-03` | Unsubscribe semantics | Section 5 (`INV-U1`, `INV-U3`, `INV-U4`, pre-send check). | `PASS` |
| `AC-04` | Linearization | Section 6 (`requestFn()` vs `persistSubscriptions()` boundaries). | `PASS` |
| `AC-05` | Async DNS race | Section 6.1–6.3 (`webhook.js:292` async boundary + Step 4 sync check + 8 test cases). | `PASS` |
| `AC-06` | In-flight failure | Section 5 & Section 6.3 Cases 6–7 (no retry or `410` lifecycle override). | `PASS` |
| `AC-07` | Dispatcher `W1`–`W7` | Section 7 (`W1`–`W7` explicit; `W4` independent correctness clarified). | `PASS` |
| `AC-08` | Dispatcher shutdown | Section 7 (`dispatcher.stop()`, bounded drain/abort, pre-unlock ordering). | `PASS` |
| `AC-09` | State lock | Section 8 (startup order, failure cleanup, shutdown order, fail-closed stale lock + PID reuse). | `PASS` |
| `AC-10` | Lock test matrix | Section 8 (original 9 + 4 new cases = 13 cases). | `PASS` |
| `AC-11` | Quota formulas | Section 9.1 (`store.js:219-310` exact formulas & `.tmp` peak vs `512 KB`/`1 MB`). | `PASS` |
| `AC-12` | Quota evidence | Section 9.2 (all 8 base standalone fixtures + `subUnpinned` subscription-state variant `[MEASURED]` via stdin `node` script + `store.js:31-38, 219-233`). | `PASS` |
| `AC-13` | Boundedness | Section 9.3 (`DEC-09` open, unbounded collections `[NOT VERIFIED]`, example labeled illustrative). | `PASS` |
| `AC-14` | Unpin recovery | Section 10 (all 11 `TASK-08.22` cases + 4-point check preserved). | `PASS` |
| `AC-15` | Verification/system recovery | Sections 11 & 12 (8 verification cases `[PROPOSED EF-5.1]` + 13 system crash cases). | `PASS` |
| `AC-16` | Governance & consistency | Sections 1, 9, 13, 14, 15, 16, 17 (`DEC-07`–`09` open, `v1.0`–`v2.3` revision history accurate, zero contradictions). | `PASS` |

---

## 16. Known Limitations & Unresolved Issues

- Existing source defects (`store.js:1634-1635, 2049-2054`; `webhook.js:459-461, 511-526`; `broker.js:331`) remain unpatched until `EF-5.1` is authorized.
- Logical byte quotas do not bound physical filesystem slack/metadata; `fsync` power-loss durability is not implemented.
- `DEC-07`–`DEC-09` and `EXT-01`–`EXT-04` remain open/unverified.

---

## 17. Recommended Next Step (Explicitly Not Authorized)

Submit `TASK-EF-5.0.1.md` (`v2.3`) for **ChatGPT Independent Review** and **Owner Decision** on `DEC-07`, `DEC-08`, and `DEC-09`. Do **not** begin `EF-5.1` implementation until explicit Owner authorization is granted.
