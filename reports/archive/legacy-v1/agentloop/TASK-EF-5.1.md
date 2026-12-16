# TASK-EF-5.1 — MCP Events Implementation Report

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Frozen Baseline Commit:** `00296c96c0c5db82ba9f42a68dc1b9b4420f0a29`
- **Implementation Baseline:** `e5a4a7d` (`implementation/broker/`)
- **Profile:** `C — High-Risk / Security / Architecture`
- **Status:** `IMPLEMENTATION COMPLETE / AUTOMATED VERIFICATION PASS / PENDING ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Summary of Implemented Behavior

1. **Subscription Lifecycle & Verification (`AC-01`, `AC-02`):**
   - Added `PENDING_VERIFICATION` and `VERIFICATION_FAILED` states (`store.js`), keeping `ENTITLED_STATES` unchanged while tracking occupied registration slots via `OCCUPIED_SLOT_STATES` (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`, `PENDING_VERIFICATION`).
   - `PENDING_VERIFICATION` pins event retention only until its fixed `verificationDeadlineAt` (never extended across restarts); `VERIFICATION_FAILED` releases both slot and retention pin without creating a tombstone or `unpinTransaction`.
   - `verifyCallbackSubscription()` (`webhook.js`) sends signed `{ type: "verification", challenge }` POSTs over SSRF-pinned sockets, verifies echoed `challenge` with `crypto.timingSafeEqual`, and never logs `secret` or `verificationChallenge`.
2. **DEC-07, DEC-08, DEC-09 Enforcement (`AC-03`, `AC-04`, `AC-10`, `AC-12`):**
   - **`DEC-07`:** `events/subscribe` (`store.js`, `broker.js`, `broker-mcp.js`) fails closed with JSON-RPC `-32015` `CURSOR_EXPIRED` and `{ reason: 'CURSOR_EXPIRED', oldestAvailableSeq, highWatermarkSeq }` when `cursor < oldestAvailableSeq - 1`, without creating a subscription or advancing/truncating the cursor.
   - **`DEC-08`:** `ttlMs` must be an integer in `[60_000, 259_200_000]` (default `3_600_000 ms`), `refreshBefore = Math.min(300_000, Math.floor(ttlMs * 0.2))`, invalid values rejected (`-32602` / `400`), and TTL expiration releases the retention pin (`EXPIRED`, `entitled: false`).
   - **`DEC-09`:** `MAX_ACTIVE_SUBSCRIPTIONS = 10` (global occupied slots), `MAX_TOMBSTONES = 50` (atomic pruning of oldest completed unpinned `(subscription, tombstone)` pair; fails closed `429 TOMBSTONE_CAPACITY_PINNED` if all pinned), `MAX_UNPIN_TRANSACTIONS = 10` (independent cap checked after idempotent `activeTx` retry and before Commit 1; never blocks `recoverPendingUnpinTransactions()`), and `1,024 B` raw / `512 B` canonical UTF-8 `callbackUrl` limits.
3. **Unsubscribe Invariants & Pre-Send DNS Linearization (`AC-05`, `AC-06`):**
   - Implemented `events/unsubscribe` (`INV-U1`–`INV-U4`): idempotent durable persistence of `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `unsubscribedAt = nowIso` before returning `{}`.
   - Fixed `recordSubscriptionDelivery()` (`INV-U2` — never clears `deliveryHalted` or `deliveryHaltedReason`), `recordSubscriptionDeliveryFailure()` (no retry/mutation after `mcp_unsubscribed`), `transitionSubscription()` (no `http_410` override of `mcp_unsubscribed`), and `getDeliverableSubscriptions()` (`mcp_unsubscribed` excluded).
   - `webhook.js` `dispatchSubscription()` performs Step 4 synchronous authoritative-state check immediately after `await resolvePinnedAddress()` with zero `await`/yield before synchronous `requestFn()` invocation.
4. **Dispatcher Concurrency & Bounded Shutdown (`AC-07`, `AC-08`):**
   - `W1` (`cycleRunning` lock), `W2` (`inFlightSubIds` per-subscription single-flight lock), `W3`–`W7` (sequential `lastDeliveredSeq + 1`, independent cursors, durable `2xx` persistence, restart replay, stale snapshot protection), and `async stop()` (clear interval, set `shuttingDown`, drain up to `shutdownDrainMs`, destroy active `req` sockets on timeout, settle active promises before lock release).
5. **State-Directory Process Lock (`.broker.lock`) (`AC-09`):**
   - `acquireStateLock()` (`broker.js`) creates `stateDir`, acquires `.broker.lock` via `fs.openSync(..., 'wx')`, writes `{ lockVersion: 1, pid, hostId, startedAt, ownerToken }`, fails closed on existing/malformed/stale locks without PID-based auto-deletion, and `releaseLockIfOwned()` verifies `ownerToken` with `timingSafeEqual` before unlinking on failure cleanup or normal shutdown.

---

## 2. Test Commands, Exit Codes & Actual Results

### 2.1 EF-5.1 Test Suite (`implementation/broker/test/ef51.test.js`)
- **Command:** `Set-Location C:\PROJECT\Governance\implementation\broker; node --test test\ef51.test.js`
- **Exit Code:** `0` (`6/6 PASS`, `1425.454 ms`)
- **Actual Output:**
  - `✔ AC-01 & AC-02: registration, PENDING_VERIFICATION, challenge verification, failure release, and no deadline extension on restart (49.7572ms)`
  - `✔ AC-03 & AC-04: DEC-08 TTL boundaries, retention pin release, and DEC-07 -32015 CURSOR_EXPIRED via broker-mcp (32.1902ms)`
  - `✔ AC-05 & AC-06: INV-U1..U4 and all 8 Pre-Send DNS Linearization race cases (155.9286ms)` — verified all 8 controllable `dnsLookup` + `httpRequestFn` race orderings (`requestFn` count, `deliveryHalted`, `lastDeliveredSeq`, `retryCount`, `state`).
  - `✔ AC-07 & AC-08: Dispatcher W1-W6 concurrency and bounded shutdown drain/abort (132.8337ms)`
  - `✔ AC-09: All 13 .broker.lock lifecycle cases (131.4421ms)` — verified same-dir/same-port, same-dir/diff-port, diff-dirs, malformed lock, live lock, stale PID lock, startup failure cleanup, normal shutdown, ownership mismatch, `EADDRINUSE` after lock, active dispatcher during shutdown, ownership mismatch during shutdown, and crash during lock metadata write.
  - `✔ AC-10, AC-11 & AC-12: DEC-09 bounds, independent MAX_UNPIN_TRANSACTIONS=10, atomic tombstone pruning, and real .broker.lock 1MB/512KB quota measurement (836.092ms)`

### 2.2 Existing Broker Regression Suite (`implementation/broker/test/phase1.test.js`)
- **Command:** `Set-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js`
- **Exit Code:** `0` (`28/28 PASS`: `P1-01`–`P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1`, `EF-4.3.2`, `EF-4.3.3`, `EF-4.4.1`)

---

## 3. Real `.broker.lock` & Quota Measurements (`AC-11`, `Node.js v24.16.0`)

Measured directly from `startBroker()` + `persistHook` on `C:\PROJECT\Governance`:
- **Actual `.broker.lock` metadata size:** **`162 B`** (replacing the earlier `65 B` simulated lockfile; varies slightly by `os.hostname()` length).
- **Observed `persistHook` atomic write peaks (`stateDir` + `.tmp <= 1,048,576 B`):**
  - `tasks.json` (initial): `preWrite = 162 B`, `.tmp = 151 B`, `peak = 313 B`
  - `consumers.json`: `preWrite = 364 B`, `.tmp = 164 B`, `peak = 528 B`
  - `tasks.json` (after `createTask`): `preWrite = 603 B`, `.tmp = 1,486 B`, `peak = 2,089 B`
  - `subscriptions.json`: `preWrite = 2,024 B`, `.tmp = 740 B`, `peak = 2,764 B`
  - Event Foundation bytes after sample writes: `1,868 B <= 524,288 B`.
- Applying the real `162 B` `.broker.lock` delta (`+97 B` vs. `65 B` simulation) to the `TASK-EF-5.0.6.md` `0`-task crash-boundary fixture yields `347,239 B <= 1,048,576 B`.

---

## 4. Changed-File Inventory (`AC-15`, `AC-16`)

- **Implementation:**
  - `implementation/broker/src/store.js`
  - `implementation/broker/src/webhook.js`
  - `implementation/broker/src/broker.js`
  - `implementation/broker/src/broker-mcp.js`
- **Tests:**
  - `implementation/broker/test/ef51.test.js`
- **Documentation & Reports:**
  - `docs/ARCHITECTURE.md`
  - `docs/REQUIREMENTS.md`
  - `docs/SECURITY.md`
  - `docs/DECISIONS.md`
  - `docs/TESTING_AND_EVIDENCE.md`
  - `docs/PROJECT_CONTEXT.md`
  - `reports/agentloop/TASK-EF-5.0.4.md` (clerical baseline-history correction: `71f29049afae9870fad74f9aed4602d35fb6b9c9` for `TASK-EF-5.0.5`, `00296c96c0c5db82ba9f42a68dc1b9b4420f0a29` for `TASK-EF-5.0.6`)
  - `reports/agentloop/TASK-EF-5.1.md`

---

## 5. Residual Risks & `NOT VERIFIED` Claims

- **`EXT-01`–`EXT-04` (`[NOT VERIFIED]`):** Live external tunnel deployment, Work-chat MCP Events eligibility, live callback verification, and platform billing/entitlement were explicitly excluded and remain unverified.
- **Physical Filesystem Allocation (`[NOT VERIFIED]`):** Logical `stat.size` quota checks (`512 KB` / `1 MB`) do not bound physical filesystem cluster slack or OS metadata; `fsync` power-loss durability is not implemented.
- **Quota-Pruning Deadlock Under `unpinTransactions.length > 0`:** Preserved existing `store.js:348-350` recovery/pruning semantics as instructed (`unpinTransactions.length > 0` halts `pruneEventsAndAttention()`).
- **Acceptance:** Pending independent Architect review and final Owner acceptance.
