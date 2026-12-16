# TASK-EF-4.0.1 — EF-4 Boundary & Retention Semantics Clarification

- **Date:** 2026-12-04
- **Scope:** Read-only investigation and proposal. No Broker source, tests, `TASK-08.22.md`, or existing reports were modified.
- **Baseline:** `85e64b8` (`TASK-EF-4.0`), `TASK-08.22.md` (`v2.0`), `implementation/broker/src/store.js`, `implementation/broker/src/broker.js`

---

## 1. Executive Verdict

**CLARIFICATION READY FOR OWNER DECISION**

Three concrete specification gaps/ambiguities must be settled before authorizing `EF-4.1`–`EF-4.3`:
1. **Webhook Retention Watermark (`lastDeliveredSeq` vs `lastAckedSeq`):** Decide whether HTTP `2xx` (`lastDeliveredSeq`) advances the retention watermark for push-only webhook subscriptions that lack an app-level ACK (**Option W1**, recommended) or whether a separate app-level ACK is required (**Option W2**).
2. **`EF-4.1` / `EF-4.2` Boundary:** Keep `EF-4.1` and `EF-4.2` separate, **provided** `EF-4.1` establishes the complete `subscriptions.json` envelope (`{ schemaVersion: 1, lastSubscriptionSeq, subscriptions, tombstones, unpinTransactions }`) upfront.
3. **Delivery Contract Details:** Define single-event sequential delivery (`seq = lastDeliveredSeq + 1`), non-`410` `4xx` handling, and test-only mock-receiver injection (`allowLoopbackMockCallbacksForTest`).

---

## 2. Verified Facts & Source References

- `src/store.js:271-281` (`getMinEntitledAckedSeq()`): Currently computes the minimum `lastAckedSeq` across `consumers.json` entries where `entitled === true` and `state` is `ACTIVE | OFFLINE | EXPIRATION_PENDING`.
- `src/store.js:283-325` (`pruneEventsAndAttention()`): Pops `events[0]` only when `!isOpeningEventPinnedByAttention` and `head.seq <= minEntitled`.
- `src/store.js:1100-1143` (`ackConsumer()`): Enforces strict `ackSeq === prev + 1` in `consumers.json`.
- `TASK-08.22.md` (`v2.0`): Defines `tasks.json` v2, `consumers.json`, `subscriptions.json`, `sub-<regSeq>-<16hex>`, `utx-<16hex>`, and `72h`/`410` -> `EXPIRATION_PENDING`. Per `TASK-08.21` / `TASK-08.22a`, OpenAI MCP Events provides HTTP `2xx` transport acceptance only, **not** an app-level `events/ack`.

---

## 3. Concrete Retention & Watermark Rules

### `lastDeliveredSeq` vs `lastAckedSeq`
- **`lastDeliveredSeq` (`subscriptions.json`)** records the highest contiguous sequence accepted with HTTP `2xx` by a webhook subscriber. It is **not** equivalent to `lastAckedSeq` (`consumers.json`) and **never** advances `pet`, `orch`, or `owner` cursors, nor resolves `ownerAttention`.
- **Combined Pruning Watermark (`getMinEntitledWatermark()`):**
  - Entitled pull consumers (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING` in `consumers.json`): contribute `consumer.lastAckedSeq`.
  - Entitled push subscriptions (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING` in `subscriptions.json`): under **Option W1 (Recommended)**, contribute `subscription.lastDeliveredSeq` (strictly sequential `seq === prev + 1`); under **Option W2**, require a separate explicit ACK cursor in `consumers.json`.
  - `INACTIVE` / `EXPIRED` subscriptions (`entitled: false`): excluded from `minWatermark`.
  - `minWatermark = min(all entitled consumer.lastAckedSeq, all entitled subscription.lastDeliveredSeq)` (or `null` if zero entitled consumers/subscriptions exist).

### Concrete Examples & Failure Scenarios
1. **Partial Delivery:** `pet` at `lastAckedSeq = 3`; `sub-1` received `1..5` (`lastDeliveredSeq = 5`). `minWatermark = min(3, 5) = 3` -> events `4..5` stay pinned for `pet`.
2. **Failed Delivery (`5xx`/timeout -> `OFFLINE`):** `pet` at `lastAckedSeq = 10`; `sub-1` fails on `seq = 5` (`lastDeliveredSeq = 4`, transitions to `OFFLINE` after `8` retries). `OFFLINE` still pins -> `minWatermark = min(10, 4) = 4` -> events `5..10` stay pinned; if quota hits `512 KB`, Broker fails closed (`429`).
3. **Duplicate Delivery:** Broker restarts or retries `seq = 5` with same `webhook-id = evt-5-...`; if `5 <= lastDeliveredSeq`, `lastDeliveredSeq` remains `5` (idempotent, never decrements or skips).
4. **Offline Recovery:** `sub-1` recovers within `72h` (`OFFLINE -> ACTIVE`), delivers `5, 6` sequentially (`lastDeliveredSeq` advances `4 -> 5 -> 6`), without touching `pet` or `orch` cursors.
5. **Quota Exhaustion:** `sub-1` is `EXPIRATION_PENDING` at `lastDeliveredSeq = 1` while `512 KB` fills -> prefix pruning stops at `seq = 2`, Broker returns `429` without dropping events.

---

## 4. Recommended `EF-4.1` / `EF-4.2` Boundary & Dependency Sequence

- **Keep `EF-4.1` and `EF-4.2` Separate:**
  - **`EF-4.1` (Subscription Lifecycle):** Defines the full `subscriptions.json` envelope (`{ schemaVersion: 1, lastSubscriptionSeq, subscriptions, tombstones: [], unpinTransactions: [] }`), immutable `sub-<regSeq>-<16hex>`, `ACTIVE`/`OFFLINE`/`EXPIRATION_PENDING`/`RE_REGISTERED`, `.subscriptions.*.tmp` cleanup, fail-closed `loadSubscriptions()`, `409 UNPIN_RECOVERY_IN_PROGRESS` guard, and Owner registration/list routes. *Failure behavior:* Corrupt `subscriptions.json` or missing `subscriptions.json` when `lastCommittedSeq > 0` fails closed on startup.
  - **`EF-4.2` (Unpin Transaction & Recovery):** Adds Owner-authorized unpinning (`EXPIRATION_PENDING -> INACTIVE/EXPIRED`), `unpinTransactions` (`utx-<16hex>` + collision check), `tombstones`, `ownerAttention.resolutionTxId`, idempotent Commit 2, and all 11 `persistHook` crash-recovery tests. *Failure behavior:* Crash between Commit 1 and Commit 2 halts pruning on restart until forward recovery completes Commit 2 & 3.
  - **`EF-4.3` (Event Delivery):** Adds outbound dispatcher after `EF-4.1` and `EF-4.2` are verified.

---

## 5. Minimum Event Delivery Contract (`EF-4.3`)

- **Ordering & Batching:** One event per webhook POST in strict sequential order (`seq = lastDeliveredSeq + 1`); no multi-event batching.
- **Retries & Status Codes:**
  - `2xx`: Advance `lastDeliveredSeq` by `1` atomically in `subscriptions.json`; if `OFFLINE`, transition `OFFLINE -> ACTIVE`.
  - `410 Gone`: Immediately halt retries; transition `ACTIVE/OFFLINE -> EXPIRATION_PENDING`, emit `subscription.expiration_pending` (`non_task`, `requiresOwnerAction: true`), keep pinning.
  - `413 Payload Too Large`: Halt retries (no retry storm), transition to `OFFLINE` (still pinning within `72h`).
  - `5xx` / timeout / other `4xx`: Exponential backoff up to `MAX_RETRIES = 8` (same `webhook-id`, fresh `webhook-timestamp` + HMAC-SHA256), then transition to `OFFLINE` (still pinning for `72h`).
- **Restart Recovery:** Uncommitted in-flight deliveries replay from `lastDeliveredSeq + 1` (at-least-once).
- **Secrets & SSRF:** `whsec_...` stored only in `subscriptions.json` (excluded from `tasks.json`, `logs/`, events, snapshots, tombstones). Production blocks `http://`, loopback, RFC1918, metadata IPs, DNS rebinding, and redirects; local tests use an explicit test-only option (`allowLoopbackMockCallbacksForTest: true`) for a local mock receiver.

---

## 6. Specification Consistency Classification (vs. `TASK-08.22` v2.0)

| Item | Classification | Notes |
| :--- | :--- | :--- |
| Immutable `sub-<regSeq>-<16hex>`, `utx-<16hex>`, 11-case unpin recovery, `72h` + `410` -> `EXPIRATION_PENDING`, `512 KB` / `1 MB` quota | **Already specified** | Directly in `TASK-08.22.md` `v2.0`. |
| Whether `lastDeliveredSeq` advances retention watermark for push-only subscriptions lacking app-level ACK | **Contradiction requiring a decision** | Needs Owner choice: Option W1 (`lastDeliveredSeq` transport watermark) vs Option W2 (require separate app ACK). |
| `subscriptions.json` top-level `{ schemaVersion, lastSubscriptionSeq, ... }` wrapper; single-event sequential delivery; `413`/non-`410` `4xx` retry rule | **Missing specification** | Proposed cleanly in Sections 4–5 above. |
| Exponential backoff ms/jitter; in-process timer vs test-triggered dispatch tick | **Implementation detail (deferrable)** | Safe to finalize in `EF-4.3`. |

---

## 7. Decisions Requiring Owner Approval (Before `EF-4.1`)

1. **Retention Watermark Policy (Option W1 vs W2):** Approve **Option W1** (use strict sequential HTTP `2xx` `lastDeliveredSeq` as the transport retention watermark for push-only webhook subscriptions, while keeping `consumers.json` `lastAckedSeq` and `ownerAttention` completely independent) OR require Option W2.
2. **Authorize `EF-4.1`** (Subscription Lifecycle) with the `subscriptions.json` wrapper schema and `EF-4.1`–`EF-4.3` boundaries above.
