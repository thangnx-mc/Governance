# TASK-EF-5.0.3 — EF-5.0 Exit Review & Owner Decision Package

- **Date:** `2026-12-06`
- **Repository:** `thangnx-mc/Governance`
- **Branch:** `main`
- **Baseline Report Commit:** `7ef110c93f267ce1705e26a157e4111c90ed9572` (`reports/agentloop/TASK-EF-5.0.1.md` `v2.3`)
- **Baseline Implementation Commit:** `e5a4a7d` (`implementation/broker/`)
- **Governance Mode:** Architect-Led Execution & Independent Acceptance (Execution Agent package; **does NOT authorize `EF-5.1`**)

---

## 1. Executive Exit Assessment

| Assessment Dimension | Verdict | Basis |
| --- | --- | --- |
| **EF-5.0 Contract / Design Completeness** | **`PASS WITH CONDITIONS`** | `TASK-EF-5.0.1.md` (`v2.3`) defines the single-stream `broker.event` contract, `INV-U1`–`INV-U4`, pre-send DNS linearization, `W1`–`W7` + `.broker.lock` lifecycle, and reproducible quota methodology; **conditioned on** resolving `DEC-07`, `DEC-08`, `DEC-09` and independent review of `v2.3`. |
| **Existing Implementation Readiness (`e5a4a7d`)** | **`FAIL`** | `e5a4a7d` satisfies the `EF-4` local Pull + Webhook baseline, **not** `EF-5.1`: 5 confirmed source defects remain unpatched (`store.js:1634-1635, 2049-2054`; `webhook.js:459-461, 511-526`; `broker.js:331`). |
| **Integration Readiness** | **`FAIL`** | `broker-mcp.js` has no `events/subscribe`, `events/unsubscribe`, or `broker.event` stream handlers; `PENDING_VERIFICATION` / `VERIFICATION_FAILED` do not exist in `store.js`; `EXT-01`–`EXT-04` are unverified. |
| **Operational Readiness** | **`FAIL`** | No `.broker.lock` multi-process guard, no bounded dispatcher shutdown drain, no `fsync` power-loss durability, and `DEC-07`–`DEC-09` operational policies remain open. |
| **Worst-Case Capacity Assurance** | **`NOT VERIFIED`** | `DEC-09` (`MAX_ACTIVE_SUBSCRIPTIONS`) is OPEN; `tombstones`, `unpinTransactions`, and `callbackUrl` length lack hard bounds in `store.js`; logical quotas do not bound physical filesystem slack. |
| **External Platform Readiness** | **`NOT VERIFIED`** | `EXT-01`–`EXT-04` are unverified against live OpenAI Work-chat / MCP Tunnel / callback endpoints; local mocks do not prove external platform support. |

---

## 2. Evidence Inventory

| Artifact / Source | What It Establishes | What It Does NOT Establish | Verification Status |
| --- | --- | --- | --- |
| `reports/agentloop/TASK-EF-5.0.1.md` (`v2.3`, `7ef110c9`) | Pre-implementation contract (`INV-U1`–`INV-U4`, pre-send DNS linearization, `W1`–`W7`, `.broker.lock`, 11 unpin + 8 proposed verification + 13 crash cases), exact `store.js` quota formulas, 8 base fixtures + `subUnpinned` variant, isolated `createStore(tmpDir)` recovery run (`479,387 B` pre / `479,772 B` post). | Does not establish runtime execution of `EF-5.1` features, full test-suite execution under `v2.3`, production workload sizing, or worst-case capacity. | `v1.0`–`v2.2` reviewed by ChatGPT Web; `v2.3` pending independent review; `createStore(tmpDir)` smoke/recovery & Node.js byte checks **directly measured**; full test suite **not executed** in `v2.3`. |
| `implementation/broker/src/{store.js,webhook.js,broker.js,broker-mcp.js}` (`e5a4a7d`) | Exact `e5a4a7d` schemas, `SUBSCRIPTION_STATES`, `RESERVED_PULL_CONSUMER_IDS`, quota formulas (`store.js:219-310`), 5 confirmed defects, absence of `events/subscribe` & `events/unsubscribe` in `broker-mcp.js`. | Does not establish `EF-5.1` behavior (`PENDING_VERIFICATION`, `.broker.lock`, `W1`/`W2`, unsubscribe halt). | **Independently inspected** against `e5a4a7d` source. |
| `reports/agentloop/TASK-EF-4.4.1.md` (`EF-4` accepted baseline; `TASK-08.22` v2.0, `EF-4.0`–`EF-4.4.1`) | Reserved Pull Consumer ID isolation (`pet`/`orch`/`owner` HTTP `400`), 11-case unpin recovery, SSFR/HMAC webhook baseline; cites `28/28` `phase1.test.js` pass (`EF-4.4.1`). | Does not establish `EF-5.1` MCP Events readiness, concurrent dispatch safety, or multi-process locking; `28/28` test run was not re-executed during `EF-5.0.2.x`. | `EF-4.4.1` **Agent-reported** (`28/28` pass in `TASK-EF-4.4.1.md`); accepted `EF-4` baseline prior to `EF-5.0`. |
| OpenAI MCP Events & Custom MCP Docs (`developers.openai.com/plugins/build/mcp-events`, `help.openai.com/.../12584461`, `openai/tunnel-client`, `modelcontextprotocol.io/specification`) | Documented protocol shapes (`events/subscribe`, `events/unsubscribe`, `ttlMs`, `refreshBefore`, `-32015`, single-stream `broker.event` compatibility). | Does not establish Work-chat eligibility, live tunnel stability, live callback verification, or platform billing/entitlement (`EXT-01`–`EXT-04`). | External docs verified in `TASK-EF-5.0.1.md`; live platform behavior **`NOT VERIFIED`**. |

---

## 3. Open Owner Decisions

### `DEC-07` — Expired Replay Cursor Handling

- **Exact Unresolved Question:** When a subscribing or reconnecting MCP client presents a replay `cursor` (`sinceSeq`) older than `oldestAvailableSeq - 1`, should Broker fail closed (requiring full resync) or deliver a truncated/resync notification?
- **Existing Behavior & Source Evidence:** `store.js:1284-1297` (`getEvents`) returns `{ resyncRequired: true, reason: 'CURSOR_EXPIRED', oldestAvailableSeq, highWatermarkSeq, snapshot }` when `sinceSeq < oldestAvailableSeq - 1`. No `events/subscribe` replay-cursor handler exists in `broker-mcp.js`.
- **Available Options:**
  - **Option A (Fail-Closed JSON-RPC Error):** Reject expired replay cursor in `events/subscribe` with an explicit JSON-RPC error (e.g., `-32015` or dedicated resync-required error) forcing client state resync without silently skipping events.
  - **Option B (Truncated / Snapshot Notice + New Baseline):** Accept subscription from `oldestAvailableSeq` or `lastCommittedSeq` while emitting an explicit `truncated: true` / resync marker event.
- **Data-Integrity & Security Implications:** Option A prevents silent event loss and ensures consumers never assume contiguous delivery across pruned history. Option B risks clients missing critical `task.*` / `ownerAttention` transitions unless they strictly honor `truncated` markers.
- **Quota / Capacity Implications:** Neither option increases steady-state quota directly, though Option A avoids pinning retention on stale cursors.
- **Operational Consequences:** Option A requires the client/ChatGPT connector to handle explicit resync errors; Option B shifts missed-event detection to the receiver.
- **Dependencies:** Interacts with `DEC-08` (TTL bounds) and `MAX_EVENTS = 500` / `512 KB` pruning (`store.js:34-35, 482-493`).
- **Recommended Option (Advice Only):** **Option A (Fail-Closed Error Requiring Explicit Resync)** — preserves Broker's strict contiguous-sequence guarantee (`W3`) and prevents silent gap masking.
- **Post-Decision Work:** Document exact JSON-RPC error code/payload in `TASK-EF-5.0.1.md`, implement in `broker-mcp.js`, and add expired-cursor negative/resync tests.

### `DEC-08` — Subscription TTL Bounds

- **Exact Unresolved Question:** What minimum, default, and maximum `ttlMs` (and `refreshBefore`) bounds should Broker enforce on `events/subscribe`?
- **Existing Behavior & Source Evidence:** `store.js` has no `ttlMs` or `refreshBefore` fields (`registerSubscription` `lines 1436-1506`); `OFFLINE_EXPIRATION_MS` (`72h`) applies only to unreachable webhook delivery, not subscription TTL.
- **Available Options:**
  - **Option A (Bounded Short-to-Medium TTL, e.g., min `60s`, default `1h`–`24h`, max `24h`–`72h`):** Matches OpenAI MCP Events refresh pattern while bounding orphaned subscriptions.
  - **Option B (Long TTL / Unbounded Client-Requested TTL):** Accepts arbitrary client `ttlMs` up to `7d+`.
- **Data-Integrity & Security Implications:** Shorter bounded TTLs limit blast radius of leaked/abandoned callback URLs and stale secrets; unbounded TTLs increase stale-endpoint exposure.
- **Quota / Capacity Implications:** Directly governs how long inactive/unrefreshed subscriptions pin `events` retention (`getMinEntitledWatermark`) and occupy `subscriptions.json` (`512 KB` quota).
- **Operational Consequences:** Too-short `ttlMs` increases refresh RPC churn; too-long `ttlMs` delays automatic cleanup of dead clients.
- **Dependencies:** Strongly coupled to `DEC-09` (max active subscriptions) and `DEC-07` (replay window vs. TTL).
- **Recommended Option (Advice Only):** **Option A (Strict Bounds, e.g., min `60_000 ms`, default `3_600_000 ms` or `86_400_000 ms`, max `259_200_000 ms` / `72h`)** — aligns with existing `72h` offline retention ceiling and protects `512 KB` quota.
- **Post-Decision Work:** Record exact numeric bounds in `TASK-EF-5.0.1.md`, enforce in `registerSubscription()` / `events/subscribe`, and test boundary clamping/rejection + refresh idempotency.

### `DEC-09` — Maximum Active Subscriptions (`MAX_ACTIVE_SUBSCRIPTIONS`)

- **Exact Unresolved Question:** What hard cap (`MAX_ACTIVE_SUBSCRIPTIONS`) should Broker enforce on concurrent active/entitled subscriptions (and should tombstones/unpinTransactions also be bounded)?
- **Existing Behavior & Source Evidence:** `store.js` enforces no count cap on `subscriptions`, `tombstones`, or `unpinTransactions` — only the `512 KB` Event Foundation and `1 MB` `stateDir` byte quotas (`store.js:235-310`).
- **Available Options:**
  - **Option A (Small Hard Cap, e.g., `MAX_ACTIVE_SUBSCRIPTIONS = 10` or `20`, plus bounded tombstone retention/pruning):** Gives deterministic per-subscription headroom within `512 KB`.
  - **Option B (Byte-Quota Only, No Count Cap):** Rely solely on `HTTP 429` (`512 KB` / `1 MB`).
- **Data-Integrity & Security Implications:** Option A prevents subscription-registration floods from starving `events` / `ownerAttention` space inside the shared `512 KB` Event Foundation budget.
- **Quota / Capacity Implications:** With `sub` at `558 B` (`ACTIVE`) and `500` events competing for `524,288 B`, unbounded subscriptions or unbounded `tombstones` (`245 B` each) can trigger `HTTP 429` on `appendEvent` / `commitEnvelope`. **Worst-case capacity remains `NOT VERIFIED` while `DEC-09` is open.**
- **Operational Consequences:** Option A returns deterministic `429` / capacity error on excessive registrations without destabilizing core task/event commits.
- **Dependencies:** Coupled to `DEC-08` (TTL expiration rate) and tombstone/transaction retention policy.
- **Recommended Option (Advice Only):** **Option A (Explicit `MAX_ACTIVE_SUBSCRIPTIONS`, e.g., `10`–`25`, plus bounded `callbackUrl` length and tombstone pruning policy)** — prerequisite for any future worst-case capacity proof.
- **Post-Decision Work:** Update `TASK-EF-5.0.1.md`, implement cap + `HTTP 429` rejection in `store.js`, and re-run boundedness math + capacity tests.

---

## 4. Implementation Defects & Required `EF-5.1` Work

| Item | Classification | Source Path & Lines (`e5a4a7d`) | Description |
| --- | --- | --- | --- |
| `getDeliverableSubscriptions` ignores `deliveryHalted` | **Confirmed source defect** | `store.js:2049-2054` | Filters `ACTIVE`/`OFFLINE` without excluding `s.deliveryHalted === true`. |
| `dispatchSubscription` checks `deliveryHalted` only for `OFFLINE` | **Confirmed source defect** | `webhook.js:459-461` | `ACTIVE` subscription with `deliveryHalted === true` can still reach `postEvent()`. |
| `recordSubscriptionDelivery` resets `deliveryHalted` | **Confirmed source defect** | `store.js:1628-1638` (`1634-1635`) | Unconditionally sets `deliveryHalted: false, deliveryHaltedReason: null` on `2xx`, allowing in-flight `2xx` to undo durable unsubscribe. |
| Overlapping `dispatchOnce` / `start` cycles | **Confirmed source defect** | `webhook.js:511-526`, `line 10` | `500 ms` interval lacks global `cycleRunning` and per-sub `inFlightSubIds` locks while `DEFAULT_REQUEST_TIMEOUT_MS` is `5000 ms`. |
| No multi-process `stateDir` lock | **Confirmed source defect** | `broker.js:331` | `server.listen(port, '127.0.0.1')` allows a second process on another port to corrupt `stateDir`. |
| MCP Events RPCs & single-stream mapping | **Missing implementation** | `broker-mcp.js` (absent) | `events/subscribe`, `events/unsubscribe`, `broker.event` mapping, and `ttlMs`/`refreshBefore` are not implemented. |
| `PENDING_VERIFICATION` / `VERIFICATION_FAILED` lifecycle & challenge | **Missing implementation** | `store.js:20-26`, `webhook.js` (absent) | Callback verification challenge (`timingSafeEqual`) and bounded verification lease do not exist at `e5a4a7d`. |
| `INV-U1`–`INV-U4`, pre-send DNS linearization, `W1`–`W7`, `.broker.lock`, bounded `dispatcher.stop()` | **Design proposal** | `TASK-EF-5.0.1.md` (`v2.3` Sec. 5–8, 11–12) | Contract specified and ready for `EF-5.1` implementation once authorized; **not implemented**. |
| `EXT-01`–`EXT-04` live platform verification | **External dependency** | External (OpenAI platform / tunnel) | Work-chat eligibility, Secure Tunnel, live callback verification, and billing/entitlement. |
| Power-loss `fsync` & physical disk slack bounds | **Unverified assumption** | `store.js:49-58, 251-253, 277-279` | `fs.renameSync` gives process-crash atomicity only; `fsync` is absent and `stat.size` does not bound filesystem cluster slack. |

---

## 5. Capacity & Durability Assessment

- **What Is Guaranteed (`[FACT]` from `store.js:31-38, 219-310`):**
  - `persist`, `persistConsumers`, and `persistSubscriptions` fail closed with `StoreError(429)` whenever logical `computeEventFoundationBytes` exceeds **`524,288 B` (`512 KB`)** or `dirSizeBytes(stateDir) + temporaryFileBytes` exceeds **`1,048,576 B` (`1 MB`)**.
  - Per-record caps exist for `MAX_EVENT_PAYLOAD_BYTES = 512 B` (`store.js:33, 99, 396`) and `MAX_TASK_BYTES = 8,192 B` (`store.js:32, 883`).
- **What Is Merely Measured (`[MEASURED]` on Node.js `v24.16.0`):**
  - 8 base standalone records (`maxEvt: 970 B`, `att: 359 B`, `cons: 146 B`, `sub: 558 B`, `tomb: 245 B`, `utx: 366 B`, `maxTask: 8,238 B`, `logLine: 130 B`) + `subUnpinned` variant (`599 B`).
  - Synthetic crash-boundary sizing scenario: **`479,387 B`** pre-recovery Event Foundation (`468,414 + 543 + 10,430`, `40,284 B` wrapper/indentation overhead) and **`479,772 B`** post-recovery (`(469,278 - 156) + 637 + 10,013`, with `130 B` `logs/broker.log` excluded from `eventFoundationBytes`).
  - Production workload sizing is **`NOT MODELED`**.
- **What Remains `NOT VERIFIED`:**
  - **Worst-case capacity:** **`NOT VERIFIED`** — `DEC-09` is open, and `tombstones`, `unpinTransactions`, and `callbackUrl` length lack hard bounds in `store.js`. Note also that `500` copies of `maxEvt` (`970 B`) yield `tasksDelta = 529,604 B > 524,288 B`, hitting `HTTP 429` before `MAX_EVENTS = 500`.
  - **Physical disk-occupancy ceiling:** Logical `stat.size` does not bound OS filesystem cluster slack or metadata.
  - **Power-loss durability:** `fs.renameSync` + `.tmp` cleanup provides **process-crash atomicity only**; directory/file `fsync` is not implemented.

---

## 6. External Integration Readiness

| ID | Dependency | Current Status | Evidence Required to Move to `VERIFIED` |
| --- | --- | --- | --- |
| `EXT-01` | Work-chat MCP Events eligibility | **`NOT VERIFIED`** | Official account/workspace entitlement confirmation and successful end-to-end `events/subscribe` handshake from live Work-chat / ChatGPT MCP client. |
| `EXT-02` | Secure MCP Tunnel availability | **`NOT VERIFIED`** | Verified tunnel endpoint stability, TLS/header forwarding, and reconnect behavior under `openai/tunnel-client` (or approved ingress). |
| `EXT-03` | Live callback verification & secret rotation | **`NOT VERIFIED`** | Live signed verification challenge (`{type:"verification",challenge}`) echoed and validated via `timingSafeEqual`, plus verified secret rotation without event loss. |
| `EXT-04` | Platform billing / entitlement | **`NOT VERIFIED`** | Confirmed platform plan/tier eligibility and quota/rate-limit behavior under live OpenAI MCP Events execution. |

---

## 7. EF-5.1 Entry Gates

### Mandatory Pre-EF-5.1 Gates
1. **Owner Decisions Recorded:** `DEC-07`, `DEC-08`, and `DEC-09` explicitly decided (or explicitly deferred with Owner-accepted risk).
2. **Contract Consistency Approved:** Independent Architect review sign-off on `TASK-EF-5.0.1.md` (`v2.3`).
3. **Boundedness Policy Defined:** Hard cap (`DEC-09`) and `callbackUrl` / tombstone bounds specified before coding quota changes.
4. **Security & Verification Contract Locked:** `whsec_` regex, SSRF DNS-pinning + Step 4 post-DNS sync check, and `timingSafeEqual` challenge flow confirmed in spec.
5. **Crash Recovery & Idempotency Scope Confirmed:** `.broker.lock` fail-closed policy, `INV-U1`–`INV-U4`, and `W1`–`W7` + `dispatcher.stop()` drain approved.
6. **Regression & Test Matrix Ready:** Existing `EF-4` suite (`28/28`) + 8 linearization cases + 13 lock cases + 8 verification cases defined as `EF-5.1` exit tests.
7. **Scope & Rollback Boundary:** Explicit Owner authorization for `EF-5.1` code changes only; no live external deployment/tunnel changes without separate authorization.

### Safely Deferrable Items (With Explicit Owner Acknowledgment)
- **Live `EXT-01`–`EXT-04` integration testing:** May be deferred to a dedicated `EF-5.2` live-integration phase while `EF-5.1` implements and verifies all local Broker/MCP contracts with deterministic mocks.
- **`fsync` power-loss durability:** May remain deferred if Owner explicitly accepts process-crash-only durability for local state files.

---

## 8. Recommended Phase Plan (Proposal Only — Not Authorized)

1. **`WP-1` (State & Concurrency Core — `store.js`, `webhook.js`, `broker.js`):** Fix the 5 confirmed source defects (`getDeliverableSubscriptions`, `dispatchSubscription`, `recordSubscriptionDelivery`, `W1`/`W2` + Step 4 post-DNS sync check, `.broker.lock` + bounded `dispatcher.stop()`), plus `DEC-09` / `DEC-08` bounds. *Verify:* `EF-4` regression + 8 linearization + 13 lock tests.
2. **`WP-2` (Verification & MCP RPC Surface — `store.js`, `webhook.js`, `broker-mcp.js`):** Implement `PENDING_VERIFICATION` / `VERIFICATION_FAILED`, signed challenge verification, `events/subscribe` (`DEC-07`/`DEC-08`), `events/unsubscribe`, and single-stream `broker.event` mapping. *Verify:* 8 verification recovery tests + `DEC-07`/`DEC-08` tests.
3. **`WP-3` (Capacity & Independent Review Gate):** Run deterministic quota/capacity tests under `DEC-09` bounds and submit `EF-5.1` implementation for ChatGPT independent review before any `EF-5.2` external tunnel/platform testing.

---

## 9. Owner Decision Sheet

| Decision | Architect Recommendation | Owner Decision | Consequence if Deferred |
| --- | --- | --- | --- |
| `DEC-07` (Expired replay cursor) | **Option A:** Fail closed with explicit resync-required error (preserve `W3` contiguity). | `PENDING OWNER` | Cannot implement `events/subscribe` cursor validation deterministically. |
| `DEC-08` (TTL bounds) | **Option A:** Enforce bounded `ttlMs` (e.g., min `60s`, max `72h`) + `refreshBefore`. | `PENDING OWNER` | Orphaned subscriptions may pin `events` retention indefinitely. |
| `DEC-09` (Max active subscriptions) | **Option A:** Enforce explicit `MAX_ACTIVE_SUBSCRIPTIONS` + tombstone/URL bounds. | `PENDING OWNER` | **Worst-case capacity remains `NOT VERIFIED`**; registrations can starve event quota. |

**Authorize EF-5.1:** `PENDING OWNER`
