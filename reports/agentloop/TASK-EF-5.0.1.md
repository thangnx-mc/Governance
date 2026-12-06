# TASK-EF-5.0.1 — MCP Events Integration Contract & Pre-Implementation Review

- **Version:** `1.6` (Contract Correction per `TASK-EF-5.0.2.1`)
- **Date:** `2026-12-06`
- **Repository:** `thangnx-mc/Governance` (`thangnx-mc/analyze-and-tessting-`)
- **Branch:** `main`
- **Baseline Commit:** `60b35a4f3e317b3c9cf00c3726158c200cf7c5c6` (`v1.5`)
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
| `1.6` | `2026-12-06` | `TASK-EF-5.0.2.1` | **Contract Corrections A–G:** Fixed `deliveryHalted` vs `ACTIVE` contract & in-flight unsubscribe semantics; specified Dispatcher Concurrency `W1`–`W7` + 11 race cases; specified `.broker.lock` fail-closed ownership (no unsafe auto-delete of stale locks, ownership-token release, PID reuse limits) + 9 lock cases; added separate `512 KB` / `1 MB` / atomic-write quota model + reproducible formula; expanded crash recovery matrix (all 11 unpin + 8 verification + 8 system crash cases); kept `DEC-07`–`DEC-09` OPEN; clarified Section 10.8 under Architect-Led Governance; added `AC-01`–`AC-15` evidence matrix. |

---

## 2. Scope and Authorization

- **Authorized:** Read-only inspection of `implementation/broker/` and reports; updating `reports/agentloop/TASK-EF-5.0.1.md` to `v1.6`.
- **Prohibited:** Modifying source code, tests, configurations, dependencies, MCP schemas, network/tunnel/callback setup, resolving `DEC-07`–`DEC-09`, or starting `EF-5.1`+.
- **Authorization Boundary:** Completion of `TASK-EF-5.0.2.1` does **not** authorize `EF-5.1` implementation or imply Owner acceptance.

---

## 3. Baseline Source & Authoritative References

- **Local Implementation (`e5a4a7d`, `implementation/broker/src/`):** `broker.js`, `store.js`, `webhook.js`, `broker-mcp.js`.
- **Authoritative External Docs (Accessed `2026-12-06`):**
  - OpenAI MCP Events: `https://developers.openai.com/plugins/build/mcp-events`
  - OpenAI Help Center (Custom MCP Servers): `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`
  - OpenAI `tunnel-client`: `https://github.com/openai/tunnel-client` (`docs/end-user-guide.md`, `docs/architecture.md`)
  - MCP Specification: `https://modelcontextprotocol.io/specification`

---

## 4. Corrected Architecture, Decision Register & Invariants

### 4.1 Single-Stream `broker.event` & Dual-Key Identity (Preserved from `v1.5`)
- **Catalog (`events/list`):** One unfiltered `broker.event` covering all 15 Broker `eventType`s (`store.js:438, 755, 814, 890, 941, 978, 992, 1029, 1082, 1116, 1148, 1194, 1216, 1415, 1583, 1832`).
- **Payload:** `{ eventId: evt.eventId, name: "broker.event", timestamp: evt.timestamp, data: { ...evt }, cursor: String(evt.seq) }` with headers `webhook-id`, `webhook-timestamp`, `webhook-signature`, `X-MCP-Subscription-Id`.
- **Dual-Key Identity:** Deterministic `mcpSubscriptionId` (`mcpsub-<16hex>` from `(principal, canonicalUrl, name, canonicalArgs)` + exact `identityTuple` collision guard) mapped to immutable internal `sub-<regSeq>-<16hex>`.
- **Bounded `PENDING_VERIFICATION` Lease (`15 s`):** Persists `baselineSeq` and `entitled: true` pre-challenge; excluded from delivery until `{ type: "verification", challenge }` succeeds (`timingSafeEqual`); expires/fails durably to `VERIFICATION_FAILED` (`entitled: false`, `-32015 CallbackEndpointError`).

### 4.2 Decision Register (`DEC-01`–`DEC-12`)

| ID | Topic | Classification | Summary |
| --- | --- | --- | --- |
| `DEC-01` | Single-stream `broker.event` (unfiltered) | `RESOLVED` | Unfiltered `broker.event` preserves strict W1 (`store.js:1605-1635`). |
| `DEC-02` | Dual-key identity (`mcpSubscriptionId` + `sub-<regSeq>-<16hex>`) | `RESOLVED` | Deterministic `mcpsub-<16hex>` + `identityTuple` collision guard. |
| `DEC-03` | Bounded `PENDING_VERIFICATION` lease & `VERIFICATION_FAILED` | `RESOLVED` | Non-expired re-verified on startup; expired transitions to `VERIFICATION_FAILED`. |
| `DEC-04` | Exclusive `stateDir` lock (`.broker.lock`) | `RESOLVED` | Atomic `wx` lockfile with ownership token & fail-closed stale-lock rule (Section 7). |
| `DEC-05` | Dispatcher concurrency (`W1`–`W7`) | `RESOLVED` | Global cycle guard + per-subscription single-flight + pre-send revalidation (Section 6). |
| `DEC-06` | `deliveryHalted` & `events/unsubscribe` separation | `RESOLVED` | Independent halt flag honored in all states; separate from `OFFLINE`/`72h`/unpin (Section 5). |
| `DEC-07` | Expired replay cursor (`cursor < oldestAvailableSeq - 1`) | `OWNER DECISION REQUIRED` | **OPEN:** `truncated: true` vs JSON-RPC error. |
| `DEC-08` | Default & max granted `ttlMs` | `OWNER DECISION REQUIRED` | **OPEN:** Proposed `DEFAULT_TTL_MS = 24h`, `MAX_TTL_MS = 30d`. |
| `DEC-09` | Max concurrent active subscriptions | `OWNER DECISION REQUIRED` | **OPEN:** Proposed `MAX_ACTIVE_SUBSCRIPTIONS = 10`. |
| `DEC-10` | ChatGPT Work-chat MCP Events (`2026-07-28`) eligibility | `EXTERNAL DEPENDENCY` | Account/workspace availability unverified. |
| `DEC-11` | Secure MCP Tunnel availability | `EXTERNAL DEPENDENCY` | Org tunnel & `CONTROL_PLANE_API_KEY` not provisioned. |
| `DEC-12` | Live callback verification & `whsec_` rotation | `NOT VERIFIED` | Live ChatGPT behavior not yet tested. |

### 4.3 Revalidated 11 Existing Invariants

| ID | Invariant | Current Source Evidence (`file:line`) | Proposed EF-5.1 Preservation & Test | Status |
| --- | --- | --- | --- | --- |
| `INV-01` | W1 `lastDeliveredSeq` HTTP `2xx`-only for `lastDeliveredSeq + 1` | `store.js:1605-1635`, `webhook.js:482-484` | Preserved by unfiltered stream + `W1`–`W7` concurrency guards. | `PASS` |
| `INV-02` | Owner Attention pinning & atomic pruning | `store.js:312-315, 356-380` | `events/unsubscribe` & `VERIFICATION_FAILED` never resolve `ownerAttention`. | `PASS` |
| `INV-03` | Owner-authorized `/unpin` | `broker.js:226-237`, `store.js:1928-1990` | Unsubscribe halts delivery; `/unpin` remains mandatory to tombstone. | `PASS` |
| `INV-04` | Immutable `sub-<regSeq>-<16hex>` IDs | `store.js:1472-1484` | `mcpSubscriptionId` separate; tombstoned/failed internal IDs never reused. | `PASS` |
| `INV-05` | Unpin journal (`utx-`) & crash recovery | `store.js:1679-1926` | Startup recovery leaves `unpinTransactions` intact; `409` guard preserved. | `PASS` |
| `INV-06` | Reserved Pull consumer IDs (`pet`, `orch`, `owner`) | `store.js:19, 1442-1444` | Unchanged; adapter rejects reserved IDs (`400`). | `PASS` |
| `INV-07` | Pet remains read-only | `broker.js:141-295` | Pet RBAC unchanged. | `PASS` |
| `INV-08` | Worker maps to `orch` | `broker.js:11-15, 250-254` | `ROLE_TO_CONSUMER_ID` unchanged. | `PASS` |
| `INV-09` | SSRF checks connected `socket.remoteAddress` | `webhook.js:343-372` | Applies identically to challenge & `broker.event` POSTs. | `PASS` |
| `INV-10` | Missing/corrupt authoritative state fails closed | `store.js:541-615, 670-776` | `loadSubscriptions()` & `.broker.lock` fail closed on corrupt metadata. | `PASS` |
| `INV-11` | Existing 6 stdio MCP tool names & schemas unchanged | `broker-mcp.js:7-93` | `broker-mcp.js` untouched; HTTP MCP `2026-07-28` adapter separate. | `PASS` |

---

## 5. Unsubscribe Lifecycle & In-Flight Semantics (Correction A)

### 5.1 Existing Source Defect (Documented, Not Modified Here)
- **Observed in `store.js:2049-2054` (`getDeliverableSubscriptions`):** Filters only on `ACTIVE` / `OFFLINE` and `!activeTxSubIds.has(...)`; it does **not** exclude `s.deliveryHalted === true`.
- **Observed in `webhook.js:459-461` (`dispatchSubscription`):** Checks `if (sub.state === OFFLINE && sub.deliveryHalted === true)`, which **fails to block `deliveryHalted === true` when `sub.state === ACTIVE`**!

### 5.2 Required `EF-5.1` Unsubscribe Contract
1. `deliveryHalted` is an independent delivery-control flag honored **regardless of subscription state** (`ACTIVE`, `OFFLINE`, `PENDING_VERIFICATION`, `EXPIRATION_PENDING`).
2. `getDeliverableSubscriptions()` (`store.js`) must exclude `s.deliveryHalted === true`.
3. `dispatchSubscription()` (`webhook.js`) must reject `sub.deliveryHalted === true` regardless of `sub.state`.
4. **Pre-Send Authoritative Revalidation:** Immediately before `postEvent()` initiates an outbound socket connection (and after acquiring the per-subscription lock), the dispatcher must re-read the authoritative `store` record and abort if `deliveryHalted === true` or `state` is non-deliverable—a stale snapshot must never override a newer halted state.
5. **Durable Persistence & Idempotency:** `events/unsubscribe` durably persists `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `unsubscribedAt = nowIso` in `subscriptions.json` *before* returning `{}`; repeated `events/unsubscribe` calls return `{}` idempotently.
6. **Separation of Concerns:** Unsubscribe does **not** set `OFFLINE`, start the `72h` timer, resolve `ownerAttention`, bypass Owner `/unpin`, or alter `subscriptionId`/audit history.

### 5.3 In-Flight Request Semantics
- An HTTP request already transmitted before durable unsubscribe commits **cannot be recalled** on the wire.
- **Race Boundary Rules:**
  - An in-flight request initiated before unsubscribe committed may finish.
  - **No** subsequent request or retry may start after the durable unsubscribe transition commits.
  - A valid HTTP `2xx` response from that pre-unsubscribe in-flight request **may** advance `lastDeliveredSeq` (if `seq === lastDeliveredSeq + 1` and consistent with W1) without clearing `deliveryHalted`.
  - A failed or timed-out pre-unsubscribe in-flight request **must not** schedule or initiate a retry after unsubscribe.
  - At-least-once delivery and receiver-side deduplication (`webhook-id = evt.eventId`) remain mandatory.

---

## 6. Dispatcher Concurrency Invariants (Correction B)

*(Note: Existing `webhook.js:511-526` (`start()` at `500 ms` vs `5000 ms` timeout) does **not** currently implement `W1` or `W2`; these are mandatory `EF-5.1` requirements.)*

### 6.1 Required Invariants (`W1`–`W7`)
- **`W1` — Single active dispatch cycle:** Global `cycleRunning` guard ensures at most one `dispatchOnce()` cycle executes per Broker process; overlapping interval ticks or direct calls return immediately/wait without starting a concurrent cycle.
- **`W2` — Single in-flight request per subscription:** `inFlightSubIds` `Set` ensures at most one outbound `postEvent()` is in flight per `subscriptionId`.
- **`W3` — Sequence ordering:** A subscription never dispatches `seq + 1` while `seq` remains unresolved.
- **`W4` — Independent subscriptions:** Per-subscription locks never block or corrupt another subscription's cursor or lock state.
- **`W5` — Durable cursor:** `lastDeliveredSeq` advances only after valid HTTP `2xx` and durable `persistSubscriptions()` completion.
- **`W6` — Restart semantics:** After restart, unresolved deliveries may be retried (`lastDeliveredSeq + 1`), preserving at-least-once delivery even if the receiver processed the event before Broker persisted `lastDeliveredSeq`.
- **`W7` — Unsubscribe interaction:** A halted subscription (`deliveryHalted === true`) cannot be reintroduced by a previously captured snapshot; pre-send authoritative revalidation aborts before `postEvent()`.

### 6.2 Required 11 Dispatcher Race Cases

| # | Race Case | Required `EF-5.1` Outcome |
| --- | --- | --- |
| 1 | Two interval ticks while a cycle is running | Second tick skipped by `W1` (`cycleRunning`); zero overlapping cycles. |
| 2 | Two direct `dispatchOnce()` invocations | Second invocation serialized or rejected/coalesced by `W1`; no concurrent execution. |
| 3 | Two dispatch attempts for same subscription | Second blocked by `W2` (`inFlightSubIds`); at most 1 HTTP POST in flight. |
| 4 | Two subscriptions dispatched independently | Allowed concurrently (`W4`); independent cursors and locks. |
| 5 | Unsubscribe while cycle is collecting subscriptions | Durable `deliveryHalted` + pre-send authoritative check (`W7`) prevents initiation. |
| 6 | Unsubscribe immediately before outbound request initiation | Pre-send revalidation observes `deliveryHalted === true` and aborts before `postEvent()`. |
| 7 | Unsubscribe while HTTP delivery is in flight | In-flight POST may finish; no new retry/attempt starts after durable unsubscribe. |
| 8 | Successful `2xx` response after unsubscribe | `lastDeliveredSeq` may advance (`W5`) while `deliveryHalted` remains `true`; next `seq` never starts. |
| 9 | Failed/timed-out response after unsubscribe | Must **not** schedule retry or increment `retryCount` into a new attempt; remains halted. |
| 10 | Process termination during delivery | In-memory locks clear; `subscriptions.json` remains intact at pre-`2xx` `lastDeliveredSeq`. |
| 11 | Restart with unadvanced delivery cursor | `W6` replays `lastDeliveredSeq + 1` with identical `webhook-id`; receiver deduplicates. |

---

## 7. State-Directory Exclusive Lock Contract (Correction C)

- **Why `server.listen()` Is Insufficient:** `server.listen(port, '127.0.0.1')` (`broker.js:331`) only guards TCP port `5761`. Two Broker processes on different `BROKER_PORT`s (`5761` vs `5762`) sharing the same `stateDir` would both bind and corrupt authoritative state.
- **Required `.broker.lock` Contract (`EF-5.1`):**
  1. **Acquisition Timing:** Acquired in `createStore(stateDir)` **before** loading or modifying `tasks.json`, `consumers.json`, or `subscriptions.json`.
  2. **Atomic Creation:** `fs.openSync(path.join(stateDir, '.broker.lock'), 'wx')` (exclusive create).
  3. **Lock Metadata:** `{ lockVersion: 1, pid: process.pid, hostId: os.hostname(), startedAt: new Date().toISOString(), ownerToken: crypto.randomBytes(16).toString('hex') }`.
  4. **Existing / Malformed Lock:** If `EEXIST` and metadata is malformed, or owned by another live process -> **fail closed** immediately.
  5. **Fail-Closed Stale Lock Rule:** Startup **must NOT automatically delete** an existing `.broker.lock` merely because its metadata appears stale (PIDs can be **reused by the OS** for an unrelated process!). Recovery from a crashed process's lock requires an **explicit, documented Owner/operator recovery procedure** verifying no Broker process is operating on `stateDir` before removing `.broker.lock`.
  6. **Owner-Only Release:** A process may release `.broker.lock` (on `broker.close()` after stopping dispatcher & persistence, or on startup failure cleanup) **only** after reading `.broker.lock` and verifying `lock.ownerToken === ownToken` in constant time.

### Required 9 Lock Verification Cases
1. Same `stateDir`, same port -> second process rejected (lock + port).
2. Same `stateDir`, different port -> second process rejected by `.broker.lock`.
3. Different `stateDir`s -> independent processes allowed.
4. Malformed `.broker.lock` -> startup rejected (fail closed).
5. Existing lock with live process -> startup rejected.
6. Existing stale lock (dead PID) -> **no automatic unsafe deletion**; startup fails closed until explicit recovery.
7. Startup failure after lock acquisition -> lock released safely only if `ownerToken` matches.
8. Normal shutdown -> lock released only after dispatcher and persistence stop, and `ownerToken` matches.
9. Lock ownership mismatch -> process must **not** delete another owner's lock.

---

## 8. Quota Accounting & Reproducible Calculations (Correction D)

### 8.1 Constants & Serialization Method (`store.js:31-38, 219-310`)
- `MAX_TASKS = 50` `[MEASURED]` (`store.js:31`)
- `MAX_TASK_BYTES = 8,192 B` `[MEASURED]` (`store.js:32`)
- `MAX_EVENT_PAYLOAD_BYTES = 512 B` `[MEASURED]` (`store.js:33`)
- `MAX_EVENTS = 500` `[MEASURED]` (`store.js:34`)
- `MAX_EVENT_FOUNDATION_BYTES = 524,288 B` (`512 KB`) `[MEASURED]` (`store.js:35`)
- `MAX_LOG_BYTES = 65,536 B` (`64 KB` x 2 files = `131,072 B` max) `[MEASURED]` (`store.js:36-37`, `writeLog`)
- `MAX_STATE_BYTES = 1,048,576 B` (`1 MB`) `[MEASURED]` (`store.js:38`)
- **Serialization:** `JSON.stringify(obj, null, 2) + '\n'` (`store.js:220, 236, 262, 291`).

### 8.2 Three Accounting Models
- **A. Event Foundation Quota (`512 KB`, `store.js:219-233`):** Sums `(JSON(tasks.json) - JSON(tasks.json with events:[], ownerAttention:[])) + size(consumers.json) + size(subscriptions.json)`. Includes `events`, `ownerAttention`, `consumers`, `subscriptions`, `tombstones`, and `unpinTransactions`.
- **B. Total State Quota (`1 MB`, `store.js:49-58, 245, 271, 297`):** `dirSizeBytes(stateDir)` sums all files recursively inside `stateDir`: `tasks.json`, `consumers.json`, `subscriptions.json`, `logs/broker.log`, `logs/broker.log.1`, `.broker.lock` (proposed `~160 B`), and any `.tmp` files; excludes `node_modules/` or files outside `stateDir`.
- **C. Atomic-Write Overhead & Limitation:** `persist*()` checks `dirSizeBytes(stateDir) + incomingTmpBytes <= 1 MB` **before** `fs.writeFileSync(tmp)` + `fs.renameSync()`. **Limitation:** `computeEventFoundationBytes` checks *replacement* size against `512 KB` (not `old + tmp`), and logical `stat.size` does **not** include filesystem block/cluster slack or OS metadata—therefore logical quota checks do **not** guarantee a hard physical filesystem-occupancy ceiling.

### 8.3 Reproducible Formula & Worked Example
Measured on `store.js:433-448, 1487-1505` schemas via `Buffer.byteLength(JSON.stringify(x, null, 2))`:
- `minEvt = 321 B` `[MEASURED]`; `maxEvt (509 B payload) = 967 B` `[MEASURED]`; `sampleSub = 861 B` `[MEASURED]`.
- `taskAtt = ~320 B`, `tombstone = ~250 B`, `unpinTx = ~320 B`, `consumer = ~180 B` `[ASSUMED]` (structural estimate; exact fixture `[NOT VERIFIED]` by `node -e` for those 4).
- **Worked Worst-Case Event Foundation Formula:**
  `EF_bytes = N_evt * S_evt + N_att * S_att + S_consumers + N_sub * S_sub + N_tomb * S_tomb + N_tx * S_tx + envelope_overhead`
  - Example (`N_evt = 500` at `967 B` max + `10` subs at `861 B` + `5` open `ownerAttention` + `3` consumers + `10` tombstones):
    `483,500 + 8,610 + 1,600 + 540 + 2,500 + ~150 = 496,900 B` `[CALCULATED]` (`<= 524,288 B` `512 KB` sub-cap).
  - Total State Peak with `50` max tasks (`50 * 8,192 B = 409,600 B` `[CALCULATED]`) + `131,072 B` logs (`[MEASURED]` cap): `tasks.json` alone can reach `~893 KB`, so `dirSizeBytes(stateDir) + tmpBytes > 1,048,576 B` will trigger fail-closed HTTP `429` well before `500` max-size events if `50` max-size tasks also exist simultaneously.
- **Fail-Closed Behavior:** When `512 KB` or `1 MB` is exhausted and prefix-only pruning is blocked by `ownerAttention` or `minEntitled`, Broker rejects mutations with HTTP `429` without discarding pinned events.

---

## 9. Crash Recovery Matrix (Correction E)

### 9.1 Unpin Transaction Crash Matrix (All 11 `TASK-08.22` Cases + 4-Point Check Preserved)
*(Verified in `TASK-EF-4.2.md` & `phase1.test.js` at `e5a4a7d`.)*
1. **Before Commit 1:** `EXPIRATION_PENDING` intact, no tombstone/tx -> safe retry.
2. **During Commit 1 `.tmp`:** Orphan `.subscriptions.*.tmp` unlinked -> safe retry.
3. **After Commit 1 (`TOMBSTONE_COMMITTED`):** Pruning halted -> startup runs Commit 2, Commit 3, 4-point check, finalizes.
4. **During Commit 2 `.tmp`:** Orphan `.tasks.*.tmp` unlinked -> startup runs Commit 2, Commit 3, finalizes.
5. **After Commit 2, before journal advance:** Idempotent Commit 2 detects `subscription.unpinned` (`correlationId === txId`) -> skips `seq`/event, advances to `ATTENTION_RESOLVED`, runs Commit 3, finalizes.
6. **After `ATTENTION_RESOLVED`:** Startup runs Commit 3, 4-point check, finalizes.
7. **During Commit 3 `.tmp`:** Orphan `.consumers.*.tmp` unlinked -> startup runs Commit 3, finalizes.
8. **After Commit 3 (`CONSUMERS_COMMITTED`), before finalization:** Startup verifies **4-point consistency check** (subscription, tombstone, `ownerAttention.resolutionTxId`, `subscription.unpinned` + `consumers[id].lastUnpinTxId`) -> clears `tx`, retains tombstone.
9. **During finalization `.tmp`:** Orphan `.subscriptions.*.tmp` unlinked -> re-verifies 4-point check -> clears `tx`.
10. **Duplicate Owner request during recovery:** Matches exact `subscriptionId` -> drives active `tx` forward or returns `200 duplicate: true`.
11. **Corrupt/contradictory state:** **Fail closed** (startup blocked).

### 9.2 Verification, Dispatch & System Crash Matrix

| Crash Point | Durable Pre-State | Durable Post-State | Recovery Action & Authoritative Outcome | Startup Allowed? |
| --- | --- | --- | --- | --- |
| **Lock acquisition (`.broker.lock`)** | No lock or `wx` created | `.broker.lock` may exist without running owner | Fails closed on restart; requires explicit operator lock recovery if stale (no unsafe auto-delete). | **Blocked** until lock cleared |
| **Atomic persistence (`.tmp` write)** | Authoritative `.json` intact | Orphan `.(tasks\|consumers\|subscriptions).*.tmp` | `cleanupOrphanTmps()` unlinks `.tmp`; missing authoritative `.json` with `.tmp` fails closed (`store.js:763`). | **Allowed** (unless authoritative missing) |
| **Subscription registration** | `lastSubscriptionSeq = N` | Either pre-rename (`N`) or post-rename (`N+1`, `PENDING_VERIFICATION`) | If pre-rename: safe retry. If `PENDING_VERIFICATION`: unexpired re-verifies; expired -> `VERIFICATION_FAILED`. | **Allowed** |
| **Event delivery (`postEvent` in flight)** | `lastDeliveredSeq = S - 1` | `lastDeliveredSeq = S - 1` | Replays `seq = S` with identical `webhook-id` (at-least-once). | **Allowed** |
| **Remote `2xx` before `lastDeliveredSeq` persist** | `lastDeliveredSeq = S - 1` | `lastDeliveredSeq = S - 1` | Replays `seq = S` with identical `webhook-id`; receiver deduplicates. | **Allowed** |
| **Unsubscription (`events/unsubscribe`)** | `deliveryHalted = false` | Either pre-rename (`false`) or post-rename (`true, 'mcp_unsubscribed'`) | Client retries `events/unsubscribe` idempotently; once `true`, no new delivery starts. | **Allowed** |
| **Unpin recovery** | Active `tx` in `unpinTransactions` | Same or next journal phase | `recoverPendingUnpinTransactions()` drives forward idempotently before `server.listen()`. | **Allowed** (unless corrupt) |
| **Incomplete/malformed `tx` metadata** | Invalid `tx` / missing tombstone | Corrupt `subscriptions.json` | `loadSubscriptions()` + `validateUnpinTransactionIdentity()` **fail closed** (no ambiguous repair). | **Blocked** |

---

## 10. Owner Decisions & External Dependencies (Correction F)

- **Open Owner Decisions (Agent Must NOT Resolve):** `DEC-07` (expired replay cursor), `DEC-08` (TTL bounds), `DEC-09` (max active subscriptions).
- **Unverified External Dependencies:** `EXT-01` (Work-chat MCP Events eligibility), `EXT-02` (Secure MCP Tunnel availability), `EXT-03` (live callback verification & secret rotation), `EXT-04` (platform billing/entitlement).
- **Boundary:** Local mock tests validate Broker logic only—never external platform support. `EF-5.1` is **not** authorized by this report.

---

## 11. Acceptance-Standard Governance Clarification (Correction G)

In `v1.4` Section 10.8 (*No Hidden Acceptance Criteria*), legacy wording restricted reviewer rejection criteria. Under the **Architect-Led Execution & Independent Acceptance** directive (which **takes precedence** over any conflicting legacy text):
1. ChatGPT (Architect) owns the technical acceptance specification before implementation.
2. The Owner approves the task and may reject a completed task even when all reported tests pass.
3. Reviewers must not arbitrarily introduce minor retroactive preferences.
4. Newly discovered **material** security, data-integrity, data-loss, or invariant violations may block acceptance when backed by concrete evidence and impact analysis.
5. Material new requirements must be reviewed and approved before becoming implementation scope, unless the discovered issue proves the existing result is unsafe to accept.

---

## 12. Complete `AC-01` through `AC-15` Evidence Matrix

*(Documentation-only task: runtime tests were not executed; all `PASS` results are supported by git/source inspection and explicit specification analysis.)*

| AC | Requirement | Evidence | Result |
| --- | --- | --- | --- |
| `AC-01` | Scope control | `git diff --name-only` verified pre-commit: only `reports/agentloop/TASK-EF-5.0.1.md` modified. | `PASS` |
| `AC-02` | Unsubscribe contract | Section 5.1–5.2 (`deliveryHalted === true` honored in all states; `store.js:2049-2054` & `webhook.js:459-461` gap documented). | `PASS` |
| `AC-03` | In-flight semantics | Section 5.3 (durable boundary, in-flight completion, no post-unsubscribe retry, at-least-once + receiver dedup). | `PASS` |
| `AC-04` | Dispatcher concurrency | Section 6.1 (`W1`–`W7` explicitly defined; `webhook.js:511-526` current gap documented). | `PASS` |
| `AC-05` | Race matrix | Section 6.2 (all 11 required dispatcher race cases specified). | `PASS` |
| `AC-06` | State-directory ownership | Section 7 (`broker.js:331` port-only vs `.broker.lock` `wx`, `ownerToken`, fail-closed stale lock, PID reuse). | `PASS` |
| `AC-07` | Lock test matrix | Section 7 (all 9 required lock verification cases specified). | `PASS` |
| `AC-08` | Quota accounting | Section 8 (`store.js:31-38, 49-58, 219-310`, `512 KB`/`1 MB`/`.tmp` overhead, `[MEASURED]`/`[CALCULATED]`/`[ASSUMED]`). | `PASS` |
| `AC-09` | Crash recovery | Section 9 (all 11 unpin cases + 4-pt check + 8 system crash cases + `PENDING_VERIFICATION` lease). | `PASS` |
| `AC-10` | Owner decisions | Section 4.2 & 10 (`DEC-07`, `DEC-08`, `DEC-09` remain OPEN / `OWNER DECISION REQUIRED`). | `PASS` |
| `AC-11` | External dependencies | Section 10 & `v1.5` Section 13 (`EXT-01`–`EXT-04` separated from local mock verification). | `PASS` |
| `AC-12` | Governance conflict | Section 11 (clarifies Section 10.8 under Architect-Led Execution & Independent Acceptance). | `PASS` |
| `AC-13` | Internal consistency | Cross-checked Decision Register, Invariants, Lifecycle, Concurrency, Lock, and Quota sections. | `PASS` |
| `AC-14` | Evidence integrity | Exact `file:line` citations, `node -e` measurements, and `[ASSUMED]`/`[NOT VERIFIED]` labels used throughout. | `PASS` |
| `AC-15` | Version and history | Updated to `v1.6` with complete `v1.0`–`v1.6` revision history. | `PASS` |

---

## 13. Known Limitations & Unresolved Issues

- **Existing Source Gaps (Documented, Not Fixed Here):** `store.js:2049-2054` & `webhook.js:459-461` (`deliveryHalted` on `ACTIVE`), `webhook.js:511-526` (missing `W1`/`W2` locks), and `broker.js:331` (missing `.broker.lock`).
- **Logical vs Physical Disk Quota:** Logical `stat.size` checks do not bound filesystem cluster slack or concurrent log writes between check and rename.
- **Open Decisions & External Dependencies:** `DEC-07`–`DEC-09` and `EXT-01`–`EXT-04`.

---

## 14. Recommended Next Step (Not Authorized)

Submit `TASK-EF-5.0.1.md` (`v1.6`) for **ChatGPT Independent Review** and **Owner Decision** on `DEC-07`, `DEC-08`, and `DEC-09`. Do **not** begin `EF-5.1` implementation until explicit Owner authorization is granted.
