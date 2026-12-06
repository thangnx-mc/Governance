# TASK-EF-5.0.1 — MCP Events Integration Contract & Pre-Implementation Review

- **Version:** `1.7` (Contract Correction & Evidence Reconciliation per `TASK-EF-5.0.2.2`)
- **Date:** `2026-12-06`
- **Repository:** `thangnx-mc/Governance`
- **Branch:** `main`
- **Baseline Report Commit:** `eb051d8ab642e0a35427f2a8e706b6ce43faa9de` (`v1.6`)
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

---

## 2. Scope and Authorization

- **Authorized:** Read-only inspection of `implementation/broker/`, specs, and reports; updating `reports/agentloop/TASK-EF-5.0.1.md` to `v1.7`.
- **Prohibited:** Modifying source, tests, configurations, dependencies, MCP/network/tunnel/callback settings; resolving `DEC-07`–`DEC-09`; implementing `EF-5.1`.
- **Approval Boundary:** Completion of `TASK-EF-5.0.2.2` does **not** authorize `EF-5.1` or imply Owner acceptance.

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

### 9.2 Reproducible Fixture Measurements (`JSON.stringify(v, null, 2) + '\n'`)
Measured directly via read-only `node -e` against `store.js` field schemas:
- `maxEvt` (`509 B` payload, `store.js:33` cap `512 B`): **`968 B`** `[MEASURED]`
- `att` (`ownerAttention`): **`353 B`** `[MEASURED]`
- `cons` (`consumers.json` entry): **`234 B`** `[MEASURED]`
- `sub` (active subscription): **`862 B`** `[MEASURED]`
- `tomb` (tombstone): **`244 B`** `[MEASURED]`
- `utx` (unpin transaction): **`364 B`** `[MEASURED]`
- `maxTask` (`8,156 B` compact `<= 8,192 B` `store.js:32`): **`8,198 B`** pretty-printed `[MEASURED]`
- `logLine` (`subscription_unpinned`): **`130 B`** `[MEASURED]`

### 9.3 Boundedness & Illustrative Calculation
- **Boundedness Gap:** `DEC-09` (`MAX_ACTIVE_SUBSCRIPTIONS`) is OPEN; `tombstones`, `unpinTransactions`, and `callbackUrl` length lack hard caps in `store.js`. Thus worst-case capacity is **`[NOT VERIFIED]`** as a closed mathematical bound; the implementation enforces a **logical byte quota (`512 KB` / `1 MB`, HTTP `429` fail-closed)**, not a hard collection-count ceiling.
- **Illustrative Calculation (`[CALCULATED]` — not worst-case):**
  `EF = (500 * 968) + (5 * 353) + (3 * 234) + (10 * 862) + (10 * 244) + (1 * 364) = 484,000 + 1,765 + 702 + 8,620 + 2,440 + 364 = 497,891 B` (`< 524,288 B`, excluding JSON array/object wrapper `~200 B`).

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

*(Documentation-only task: runtime tests were not executed; `PASS` entries cite source/git/measurement evidence.)*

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
| `AC-12` | Quota evidence | Section 9.2 (all 8 fixtures `[MEASURED]` via `node -e` `JSON.stringify` + `store.js:31-38`). | `PASS` |
| `AC-13` | Boundedness | Section 9.3 (`DEC-09` open, unbounded collections `[NOT VERIFIED]`, example labeled illustrative). | `PASS` |
| `AC-14` | Unpin recovery | Section 10 (all 11 `TASK-08.22` cases + 4-point check preserved). | `PASS` |
| `AC-15` | Verification/system recovery | Sections 11 & 12 (8 verification cases `[PROPOSED EF-5.1]` + 13 system crash cases). | `PASS` |
| `AC-16` | Governance & consistency | Sections 1, 13, 14 (`DEC-07`–`09` open, `v1.0`–`v1.7` history accurate, zero contradictions). | `PASS` |

---

## 16. Known Limitations & Unresolved Issues

- Existing source defects (`store.js:1634-1635, 2049-2054`; `webhook.js:459-461, 511-526`; `broker.js:331`) remain unpatched until `EF-5.1` is authorized.
- Logical byte quotas do not bound physical filesystem slack/metadata; `fsync` power-loss durability is not implemented.
- `DEC-07`–`DEC-09` and `EXT-01`–`EXT-04` remain open/unverified.

---

## 17. Recommended Next Step (Explicitly Not Authorized)

Submit `TASK-EF-5.0.1.md` (`v1.7`) for **ChatGPT Independent Review** and **Owner Decision** on `DEC-07`, `DEC-08`, and `DEC-09`. Do **not** begin `EF-5.1` implementation until explicit Owner authorization is granted.
