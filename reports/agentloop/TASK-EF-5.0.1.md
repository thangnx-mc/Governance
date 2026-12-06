# TASK-EF-5.0.1 — MCP Events Integration Contract & Pre-Implementation Review

- **Version:** `1.5` (Pre-Implementation Contract Review per `TASK-EF-5.0.2`)
- **Date:** `2026-12-06`
- **Baseline Commit:** `0c2299cf32871c9ad14f06e01a7aee859b12532e` (`main`)
- **Repository:** `thangnx-mc/Governance`
- **Mode:** Documentation and Design-Review Only (no source, tests, config, or runtime state modified)
- **Recommendation:** `READY WITH CONDITIONS` *(Contract is complete for independent review and Owner decision; EF-5.1 implementation is NOT authorized)*

---

## Revision History

| Version | Date | Task | Summary of Changes |
| --- | --- | --- | --- |
| `1.0` | `2026-12-05` | `TASK-EF-5.0.1` | Initial MCP Events integration contract gap analysis. |
| `1.1` | `2026-12-06` | `TASK-EF-5.0.1.1` | Added deterministic external identity mapping, callback verification challenge, `events/unsubscribe`, and `cursor` analysis. |
| `1.2` | `2026-12-06` | `TASK-EF-5.0.1.2` | Removed `lastScannedSeq` pruning proposal; finalized `ttlMs`/`refreshBefore`/`truncated`/`-32015`; separated `events/unsubscribe` from `72h`/`OFFLINE`. |
| `1.3` | `2026-12-06` | `TASK-EF-5.0.1.3` | Defined single-stream `broker.event`, W1 sequential delivery, and quota analysis. |
| `1.4` | `2026-12-06` | `TASK-EF-5.0.1.4` | Bounded `PENDING_VERIFICATION` lease (`VERIFICATION_FAILED`), W1 concurrency matrix, 11-invariant revalidation, Reusable Minimum Task Acceptance Standard. |
| `1.5` | `2026-12-06` | `TASK-EF-5.0.2` | Pre-implementation contract review: added **Decision Register (`DEC-01`–`DEC-12`)**, full **state-transition table** (preconditions, durable writes, retry, failure, recovery), **state-directory `.broker.lock` ownership contract**, **`[MEASURED]`/`[CALCULATED]`/`[ASSUMPTION]` quota model**, **dependency-ordered EF-5.1 contract & units (`U1`–`U9`)**, **External Capability Dependency Register (`EXT-01`–`EXT-04`)**, **EF-5.1 test matrix**, and **`AC-01`–`AC-12` evidence matrix**. |

---

## 1. Executive Summary

This `v1.5` pre-implementation review consolidates the `EF-5.1` contract for integrating Broker (`implementation/broker/` at `0c2299cf32871c9ad14f06e01a7aee859b12532e`) with OpenAI MCP Events (`2026-07-28`) and Secure MCP Tunnel.

Key `v1.5` refinements:
- **State-Directory Ownership (`DEC-04`):** `server.listen(port, '127.0.0.1')` (`broker.js:331`) only guards TCP port `5761`, not `stateDir`. `EF-5.1` must add an exclusive `.broker.lock` (`wx`) file in `stateDir` to fail closed if two processes on different ports target the same `stateDir`.
- **Complete Lifecycle & Recovery:** Every transition across `PENDING_VERIFICATION`, `ACTIVE`, `VERIFICATION_FAILED`, `OFFLINE`, `EXPIRATION_PENDING`, `EXPIRED`/`INACTIVE`, and `deliveryHalted` (`'mcp_unsubscribed'`) is specified with preconditions, durable writes, retry, failure, and recovery rules.
- **Evidence-Labeled Quota Model:** Exact `[MEASURED]` serialized sizes (`321 B` min event, `967 B` max event, `861 B` subscription) and `[CALCULATED]` capacity bounds confirm `EF-5.1` fits cleanly within `512 KB` / `1 MB` limits with fail-closed `429` enforcement.

---

## 2. Decision Register

| ID | Topic | Classification | Status / Summary |
| --- | --- | --- | --- |
| `DEC-01` | Single-stream `broker.event` (unfiltered) | `RESOLVED` | Expose 1 unfiltered `broker.event` carrying all 15 Broker `eventType`s in `data`; defer filtering to preserve strict W1 (`store.js:1605-1635`). |
| `DEC-02` | Dual-key identity (`mcpSubscriptionId` + `sub-<regSeq>-<16hex>`) | `RESOLVED` | Deterministic `mcpsub-<16hex>` from `(principal, canonicalUrl, name, canonicalArgs)` + full `identityTuple` collision check, mapped to immutable `sub-<regSeq>-<16hex>`. |
| `DEC-03` | Bounded `PENDING_VERIFICATION` lease & `VERIFICATION_FAILED` | `RESOLVED` | Persist `PENDING_VERIFICATION` (`entitled: true`) with `verificationDeadlineAt` (`15 s`); retain & re-verify on restart if unexpired, else transition to `VERIFICATION_FAILED` (`entitled: false`). |
| `DEC-04` | Exclusive `stateDir` lock (`.broker.lock`) | `RESOLVED` | Require `fs.openSync(lockPath, 'wx')` with `{ pid, port, startedAt }` and stale-PID check (`ESRCH`) in `createStore()`, failing closed on active multi-process `stateDir` sharing. |
| `DEC-05` | Single-flight dispatch lock (`inFlightSubIds` + `cycleRunning`) | `RESOLVED` | Add per-subscription single-flight and global cycle guards in `webhook.js` (`start()` at `500 ms` vs `5000 ms` timeout). |
| `DEC-06` | `events/unsubscribe` separation | `RESOLVED` | Immediately set `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`, return `{}` idempotently; distinct from `OFFLINE` `72h`; Owner `/unpin` still required for tombstone. |
| `DEC-07` | Expired replay cursor (`cursor < oldestAvailableSeq - 1`) | `OWNER DECISION REQUIRED` | Proposed: `baselineSeq = lastCommittedSeq, truncated = true`. Alternative: return JSON-RPC error. Requires Owner confirmation (also `EXTERNAL DEPENDENCY` for ChatGPT preference). |
| `DEC-08` | Default & max granted `ttlMs` (`DEFAULT_TTL_MS = 24h`, `MAX_TTL_MS = 30d`) | `OWNER DECISION REQUIRED` | Bounds `refreshBefore = now + grantedTtlMs * 0.8`. Requires Owner approval of exact bounds. |
| `DEC-09` | Max concurrent active subscriptions (`MAX_ACTIVE_SUBSCRIPTIONS = 10`) | `OWNER DECISION REQUIRED` | Operational quota safeguard (`8.4 KB` = `1.6%` of `512 KB`). Requires Owner approval. |
| `DEC-10` | ChatGPT Work-chat MCP Events (`2026-07-28`) eligibility | `EXTERNAL DEPENDENCY` | Documented on `developers.openai.com/plugins/build/mcp-events`, but Owner workspace eligibility is unverified. |
| `DEC-11` | Secure MCP Tunnel (`tunnel-client`) availability | `EXTERNAL DEPENDENCY` | Documented on `github.com/openai/tunnel-client`, but Owner org tunnel & `CONTROL_PLANE_API_KEY` are not yet provisioned. |
| `DEC-12` | Live callback verification & `whsec_` rotation behavior | `NOT VERIFIED` | Challenge format documented (`{type:"verification",challenge}` -> `{"challenge"}`), but live ChatGPT timeout/re-verify after HTTP drop and refresh secret rotation are not yet observed. |

---

## 3. Resolved Contract Decisions

- `DEC-01` through `DEC-06` are fully specified and internally consistent with `store.js`, `broker.js`, `webhook.js`, and `broker-mcp.js` at `0c2299cf32871c9ad14f06e01a7aee859b12532e`.

## 4. Explicit Unresolved Decisions

- **Owner Decisions Required (`DEC-07`, `DEC-08`, `DEC-09`):** Confirm expired-cursor `truncated: true` vs error, `DEFAULT_TTL_MS` / `MAX_TTL_MS`, and `MAX_ACTIVE_SUBSCRIPTIONS`, plus explicit authorization of `EF-5.1`.
- **External Dependencies (`DEC-10`, `DEC-11`, `DEC-12`):** Workspace eligibility, Tunnel provisioning, and live ChatGPT callback behavior (none of these block local mock-tested `EF-5.1` Broker core changes, but all block real-world `EF-5.3` integration).

---

## 5. Subscription Lifecycle and Recovery Model

### 5.1 State-Transition Table

| Transition | Preconditions | Durable Writes (`subscriptions.json` / `tasks.json`) | Resulting State | Retry / Failure / Recovery |
| --- | --- | --- | --- | --- |
| `(none) -> PENDING_VERIFICATION` | Valid URL (`https://` or mock), valid `whsec_`, `identityTuple` collision check pass, no active `unpinTransactions` for `consumerId` | `subscriptions.json`: new `sub-<regSeq>-<16hex>`, `state='PENDING_VERIFICATION'`, `entitled=true`, `baselineSeq`, `lastDeliveredSeq=baselineSeq`, `verificationDeadlineAt=now+15s` | `PENDING_VERIFICATION` (`entitled: true`, excluded from `getDeliverableSubscriptions()`) | On restart: if `now < verificationDeadlineAt`, retain & re-issue fresh challenge; if `now >= verificationDeadlineAt`, transition to `VERIFICATION_FAILED`. |
| `PENDING_VERIFICATION -> ACTIVE` | Signed `{type:"verification",challenge}` POST returns `2xx` echoing exact challenge (`crypto.timingSafeEqual`) | `subscriptions.json`: `state='ACTIVE'`, `verifiedAt=nowIso`, `verificationDeadlineAt=null`, `refreshBefore` | `ACTIVE` (`entitled: true`, deliverable) | If local persist fails after remote `2xx`: restart re-issues fresh challenge within lease; `baselineSeq` preserved (`0` lost events). |
| `PENDING_VERIFICATION -> VERIFICATION_FAILED` | Non-`2xx`, challenge mismatch, SSRF/redirect block, timeout, or `now >= verificationDeadlineAt` | `subscriptions.json`: `state='VERIFICATION_FAILED'`, `entitled=false`, `deliveryHalted=true`, `deliveryHaltedReason` | `VERIFICATION_FAILED` (terminal, `entitled: false`) | Immediately releases retention pin. Returns `-32015 CallbackEndpointError` if synchronous. Never reused; re-subscribe creates new `sub-<newRegSeq>-<16hex>`. |
| `ACTIVE -> ACTIVE` (Delivery `2xx`) | `seq === lastDeliveredSeq + 1`, valid HTTP `2xx` | `subscriptions.json`: `lastDeliveredSeq=seq`, `retryCount=0`, `nextAttemptAt=null` | `ACTIVE` (`entitled: true`) | Delayed/duplicate `2xx` for `<= lastDeliveredSeq` is idempotent no-op (`store.js:1621-1623`). |
| `ACTIVE -> OFFLINE` | `MAX_RETRIES = 8` exhausted (`429`/`5xx`/timeout), OR `413` / permanent `4xx` / SSRF (`deliveryHalted=true`) | `subscriptions.json`: `state='OFFLINE'`, `offlineSince`, `retryCount`, `nextAttemptAt` / `deliveryHalted` | `OFFLINE` (`entitled: true`) | Bounded probes (`offlineProbeIntervalMs`) if not halted; halted stays halted until Owner recovery or `72h` expiry. |
| `OFFLINE -> ACTIVE` | Bounded probe receives HTTP `2xx` (or Owner `/transition` to `ACTIVE`) | `subscriptions.json`: `state='ACTIVE'`, `offlineSince=null`, `retryCount=0`, `deliveryHalted=false` | `ACTIVE` (`entitled: true`) | Resumes sequential delivery from `lastDeliveredSeq + 1`. |
| `ACTIVE/OFFLINE -> EXPIRATION_PENDING` | HTTP `410 Gone` OR `now - offlineSince >= 72h` | `tasks.json`: `subscription.expiration_pending` + open `ownerAttention`; `subscriptions.json`: `state='EXPIRATION_PENDING'`, `entitled=true` | `EXPIRATION_PENDING` (`entitled: true`) | Never auto-unpins; awaits Owner `/unpin`. |
| `ACTIVE/OFFLINE -> deliveryHalted ('mcp_unsubscribed')` | Client calls `events/unsubscribe` matching `(principal, name, args, url)` | `subscriptions.json`: `deliveryHalted=true`, `deliveryHaltedReason='mcp_unsubscribed'`, `unsubscribedAt=nowIso` | Delivery halted (`entitled` unchanged until `/unpin`) | Repeated `events/unsubscribe` returns `{}` idempotently. Does NOT trigger `72h` `OFFLINE`, resolve `ownerAttention`, or bypass `/unpin`. |
| `EXPIRATION_PENDING -> EXPIRED/INACTIVE` | Owner calls `POST /subscriptions/:id/unpin` | 3-commit journal (`TOMBSTONE_COMMITTED` -> `ATTENTION_RESOLVED` -> `CONSUMERS_COMMITTED` -> finalized) | `EXPIRED`/`INACTIVE` + permanent tombstone | Crash at any phase recovers forward on startup (`EF-4.2`); `409 UNPIN_RECOVERY_IN_PROGRESS` blocks re-reg until finalized. |

### 5.2 Verification Challenge Retry & Duplicate/Delayed Callbacks
- **Challenge Reuse:** Each verification attempt **must generate a fresh CSPRNG single-use challenge** (never reusing an in-flight challenge after crash/retry, per `developers.openai.com/plugins/build/mcp-events`).
- **Duplicate/Delayed Callbacks:** `PENDING_VERIFICATION` ignores/rejects out-of-band callbacks; `events/subscribe` only accepts the HTTP response to its own active challenge request.

---

## 6. Dispatcher and Concurrency Contract

Auditing `implementation/broker/src/webhook.js:511-526` confirms `start(intervalMs = 500)` currently has **no** cycle or per-subscription lock while `DEFAULT_REQUEST_TIMEOUT_MS = 5000 ms` (`webhook.js:10`). **The following 7 guarantees are explicitly separated:**
1. **Event Sequence Continuity (Broker — Implemented in `store.js:1605-1635`):** `recordSubscriptionDelivery` enforces `seq === lastDeliveredSeq + 1`; W1 never skips an unconfirmed event.
2. **Dispatch-Cycle Serialization (EF-5.1 Required):** `cycleRunning` boolean in `webhook.js` skips overlapping `setInterval` ticks until the active `dispatchOnce()` resolves.
3. **Per-Subscription In-Flight Exclusion (EF-5.1 Required):** `inFlightSubIds` `Set` ensures at most one `postEvent()` is in flight per `subscriptionId`, while allowing independent subscriptions (`sub-A`, `sub-B`) to dispatch concurrently.
4. **Transport Delivery Ordering (Not Guaranteed):** HTTP/TCP over the internet does not guarantee packet/request arrival order across retries.
5. **Receiver Processing Ordering (Receiver Responsibility):** ChatGPT/receiver orders/reconciles via `cursor` (`String(evt.seq)`).
6. **Receiver Idempotency (Receiver Responsibility):** Receiver deduplicates retries/post-timeout replays via stable `webhook-id` (`evt.eventId`).
7. **Durable Delivery Cursor Advancement (Broker — Implemented in `store.js:1627-1628`):** `lastDeliveredSeq` persists atomically to `subscriptions.json` only after valid HTTP `2xx`.

---

## 7. Process / State-Directory Ownership Contract

- **Why `server.listen()` Alone Is Insufficient (`broker.js:331`):** `server.listen(port, '127.0.0.1')` only binds TCP port `5761`. Two Broker processes started with different `BROKER_PORT` values (`5761` vs `5762`), or a standalone `createStore(stateDir)` script, would both succeed in `server.listen()` and **corrupt `tasks.json`, `consumers.json`, and `subscriptions.json`** via unsynchronized `.tmp` renames and duplicate webhook dispatches!
- **Required `EF-5.1` Ownership Contract (`.broker.lock`):**
  1. `createStore(stateDir)` acquires `<stateDir>/.broker.lock` atomically using `fs.openSync(lockPath, 'wx')`, writing `{ pid: process.pid, port, startedAt }`.
  2. If `EEXIST`: read `.broker.lock`, probe `process.kill(pid, 0)`. If alive (`EPERM` or success), **fail closed immediately** (`throw new Error('STATE_DIR_LOCKED_BY_ACTIVE_PROCESS')`). If `ESRCH` (dead process / stale lock from crash), unlink stale `.broker.lock` and retry `wx` creation once (fail closed if race recurs).
  3. Release `.broker.lock` cleanly on `broker.close()`.
  4. Multi-process sharing of one `stateDir` is **explicitly prohibited**.

---

## 8. TTL, Refresh, Replay, and Unsubscribe Contract

| Edge Case | Required Broker Behavior |
| --- | --- |
| **Refresh auth & idempotency** | Authenticated principal must match `identityTuple.principal`; in-place `refreshSubscription()` updates `refreshBefore` (`now + grantedTtlMs * 0.8`) without incrementing `lastSubscriptionSeq` or creating a duplicate record. |
| **Refresh failure / expired / tombstoned** | If `ACTIVE`/`OFFLINE`: update in place. If `VERIFICATION_FAILED` or tombstoned (`EXPIRED`/`INACTIVE`): create new `sub-<newRegSeq>-<16hex>`. If `unpinTransactions` active: `409 UNPIN_RECOVERY_IN_PROGRESS`. |
| **Secret rotation on refresh** | If `whsec_` changes, verify new secret via `{type:"verification",challenge}` before replacing `secret` (or retain `previousSecret` overlap during active retry). |
| **Replay `cursor` validation** | Must be integer `seq` (`>= 0`). `< oldestAvailableSeq - 1` -> `baselineSeq = lastCommittedSeq, truncated = true` (`DEC-07`); `> lastCommittedSeq` or non-integer -> fail closed (`INVALID_CURSOR`). |
| **Pending deliveries after `events/unsubscribe`** | Immediately halted (`deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`); no further POSTs; repeated unsubscribe returns `{}` idempotently; Owner `/unpin` remains mandatory. |
| **Interrupted refresh / unsubscribe** | Atomic `persistSubscriptions()` `.tmp` rename ensures pre-crash or post-crash state is always valid (`loadAndRecover()` unlinks orphan `.subscriptions.*.tmp`). |

---

## 9. Quota and Retention Analysis

### 9.1 Authoritative Limits (`implementation/broker/src/store.js:31-38`)
- `MAX_TASKS = 50` `[MEASURED]` (`store.js:31`)
- `MAX_TASK_BYTES = 8,192 B` `[MEASURED]` (`store.js:32`)
- `MAX_EVENT_PAYLOAD_BYTES = 512 B` `[MEASURED]` (`store.js:33`)
- `MAX_EVENTS = 500` `[MEASURED]` (`store.js:34`)
- `MAX_EVENT_FOUNDATION_BYTES = 524,288 B` (`512 KB`) `[MEASURED]` (`store.js:35`)
- `MAX_STATE_BYTES = 1,048,576 B` (`1 MB`) `[MEASURED]` (`store.js:38`)

### 9.2 Reproducible Size Measurements & Capacity Bounds
Measured via `Buffer.byteLength(JSON.stringify(obj, null, 2))` on `store.js:433-448, 1487-1505` schemas:
- Minimum `non_task` event (`payload: {}`): **`321 B`** `[MEASURED]`
- Maximum `task` event (`509 B` JSON payload + `attentionRel` + `correlationId`): **`967 B`** `[MEASURED]`
- Subscription record (`identityTuple`, `whsec_`, `verificationDeadlineAt`, `refreshBefore`, `retryCount`): **`861 B`** `[MEASURED]`
- **500-event capacity:** `500 * 321 B = 160,500 B` (`156.7 KB`) min to `500 * 967 B = 483,500 B` (`472.2 KB`) max `[CALCULATED]`, fitting within `524,288 B` (`512 KB`) alongside `10` subscriptions (`10 * 861 B = 8,610 B` `[CALCULATED]`).
- **Enforcement & Partial Commit Safety:** `persist()`, `persistConsumers()`, and `persistSubscriptions()` (`store.js:242-304`) check `512 KB` and `1 MB` (`.tmp` peak) **before** `fs.writeFileSync` + `fs.renameSync`. Single-file writes never partially commit; `429` fails closed without dropping pinned events. `transitionSubscription(..., 'EXPIRATION_PENDING')` (`store.js:1563-1586`) writes `tasks.json` then `subscriptions.json` (idempotent via `hasOpenAtt` on retry); `unpinSubscription()` recovers via 3-commit journal (`EF-4.2`).

---

## 10. Revalidated 11-Invariant Matrix

| ID | Exact Invariant | Current Evidence (`file:line`) | EF-5.1 Design Requirement & Required Test | Status |
| --- | --- | --- | --- | --- |
| `INV-01` | W1 `lastDeliveredSeq` advances only on HTTP `2xx` for `lastDeliveredSeq + 1` | `store.js:1605-1635`, `webhook.js:482-484` | Unfiltered `broker.event` + `inFlightSubIds` lock. **Test:** overlapping ticks, delayed `2xx`, non-`2xx` never advance `lastDeliveredSeq`. | `PASS` |
| `INV-02` | Owner Attention pinning & atomic pruning | `store.js:312-315, 356-380` | `events/unsubscribe` & `VERIFICATION_FAILED` never resolve `ownerAttention`. **Test:** unsubscribe leaves open task/sub attention unresolved. | `PASS` |
| `INV-03` | Owner-authorized `/unpin` | `broker.js:226-237`, `store.js:1928-1990` | Unsubscribe halts delivery; `/unpin` required for tombstone. **Test:** Worker/Pet `403`, Owner `200`. | `PASS` |
| `INV-04` | Immutable `sub-<regSeq>-<16hex>` IDs | `store.js:1472-1484` | `mcpSubscriptionId` separate; failed/tombstoned internal IDs never reused. **Test:** re-sub after `VERIFICATION_FAILED`/tombstone gets new `regSeq`. | `PASS` |
| `INV-05` | Unpin journal (`utx-`) & crash recovery | `store.js:1679-1926` | `PENDING_VERIFICATION` recovery leaves `unpinTransactions` untouched. **Test:** restart with both active `tx` & pending verification. | `PASS` |
| `INV-06` | Reserved Pull consumer IDs (`pet`, `orch`, `owner`) | `store.js:19, 1442-1444` | Unchanged; adapter rejects reserved IDs (`400`). **Test:** existing `EF-4.4.1` + adapter negative test. | `PASS` |
| `INV-07` | Pet remains read-only | `broker.js:141-295` | Pet RBAC unchanged. **Test:** `EF-1` regression. | `PASS` |
| `INV-08` | Worker maps to `orch` | `broker.js:11-15, 250-254` | `ROLE_TO_CONSUMER_ID` unchanged. **Test:** `EF-3.4` regression. | `PASS` |
| `INV-09` | SSRF checks actual connected `socket.remoteAddress` | `webhook.js:343-372` | Applies to challenge POST & `broker.event` POST. **Test:** socket-mismatch blocks challenge before sending bytes. | `PASS` |
| `INV-10` | Missing/corrupt authoritative state fails closed | `store.js:541-615, 670-776` | `loadSubscriptions()` validates `verificationDeadlineAt`, `identityTuple`, `.broker.lock`. **Test:** corrupt field fails closed. | `PASS` |
| `INV-11` | Existing 6 stdio MCP tool names & schemas unchanged | `broker-mcp.js:7-93` | `broker-mcp.js` untouched. **Test:** `P1-04` regression. | `PASS` |

---

## 11. EF-5.1 Implementation Contract

- **Data Structures (`subscriptions.json`):** Add `mcpSubscriptionId`, `identityTuple`, `verificationDeadlineAt`, `verifiedAt`, `refreshBefore`, `unsubscribedAt`; add `PENDING_VERIFICATION` and `VERIFICATION_FAILED` to `SUBSCRIPTION_STATES`; add `PENDING_VERIFICATION` to `ENTITLED_STATES`.
- **Ownership Lock:** `<stateDir>/.broker.lock` (`wx`) in `createStore()` with stale-PID (`ESRCH`) cleanup.
- **Verification & Dispatch:** `verifySubscriptionCallback()` sends signed `{type:"verification",challenge}`, verifies `timingSafeEqual(echo, challenge)`, transitions `PENDING_VERIFICATION -> ACTIVE` or `VERIFICATION_FAILED` (`-32015 CallbackEndpointError`). `webhook.js` adds `cycleRunning` + `inFlightSubIds`, `X-MCP-Subscription-Id`, and `broker.event` formatter.
- **Observability:** Structured `broker.log` entries (`subscription_verification_started|passed|failed`, `subscription_refreshed`, `subscription_unsubscribed`, `state_dir_lock_acquired|rejected`) with zero `whsec_`/token/challenge persistence.

---

## 12. EF-5.1 Implementation Dependency Order

1. **`U1`:** `.broker.lock` exclusive `stateDir` lock + stale-PID recovery (`store.js`).
2. **`U2`:** `SUBSCRIPTION_STATES` (`PENDING_VERIFICATION`, `VERIFICATION_FAILED`), `identityTuple` collision guard, `loadSubscriptions()` validation (`store.js`).
3. **`U3`:** Startup `PENDING_VERIFICATION` lease recovery (re-verify unexpired / expire to `VERIFICATION_FAILED`) (`store.js`).
4. **`U4`:** `refreshSubscription()`, `unsubscribeSubscription()` (`'mcp_unsubscribed'`), `ttlMs`/`refreshBefore`/`truncated` (`store.js`).
5. **`U5`:** `webhook.js` single-flight locks (`cycleRunning`, `inFlightSubIds`), `X-MCP-Subscription-Id`, `broker.event` formatter.
6. **`U6`:** Callback verification challenge (`{type:"verification",challenge}`, `timingSafeEqual`, `-32015` mapping) (`webhook.js`, `store.js`).
7. **`U7`:** `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in wiring (`broker.js`).
8. **`U8`:** Comprehensive `EF-5.1` local mock test suite (`phase1.test.js`) + full `P1-01`–`EF-4.4.1` regression.
9. **`U9`:** Mirror sync & SHA-256 verification.

---

## 13. External Capability Dependency Register

| ID | Dependency | Known | Unknown | Evidence to Resolve | Blocks EF-5.1? | Blocks Real Integration? |
| --- | --- | --- | --- | --- | --- | --- |
| `EXT-01` | ChatGPT Work-chat MCP Events (`2026-07-28`) | Documented on `developers.openai.com/plugins/build/mcp-events` | Whether Owner's workspace has Work-chat MCP Events enabled | Owner confirmation in ChatGPT Web workspace | **No** (local mock only) | **Yes** |
| `EXT-02` | Secure MCP Tunnel (`tunnel-client`) | Documented on `github.com/openai/tunnel-client` | Whether Owner's org has Tunnels enabled & `tunnel_id` provisioned | `tunnel-client` connection test by Owner | **No** | **Yes** |
| `EXT-03` | Live Callback Verification & Refresh | Challenge & `refreshBefore` schemas documented | Live behavior if `events/subscribe` drops before startup re-verify; `whsec_` rotation | Controlled `EF-5.3` test | **No** | **Yes** |
| `EXT-04` | Platform API Key (`CONTROL_PLANE_API_KEY`) & Billing | Tunnels Read + Use required for `tunnel-client` | Exact org billing treatment for Work-chat MCP Events | Owner billing console check | **No** | **Yes** |

---

## 14. Required EF-5.1 Test Matrix

1. `.broker.lock` blocks second process on different port sharing `stateDir`; recovers stale dead PID.
2. `PENDING_VERIFICATION` pins `baselineSeq`; events committed during verification deliver from `baselineSeq + 1` after `ACTIVE`.
3. Crash during `PENDING_VERIFICATION` (unexpired -> re-verify; expired -> `VERIFICATION_FAILED` releasing pin).
4. Verification failure (`bad_status`, `challenge_failed`, `timeout`, SSRF socket mismatch) -> `VERIFICATION_FAILED` + `-32015`.
5. Overlapping `dispatchOnce()` cycles & concurrent subscriptions: `inFlightSubIds` prevents duplicate POSTs for same `sub` while dispatching independent `sub`s concurrently.
6. `events/subscribe` refresh preserves `mcpSubscriptionId` & `lastDeliveredSeq`; `identityTuple` collision fails closed.
7. `events/unsubscribe` halts delivery immediately (`'mcp_unsubscribed'`), returns `{}` idempotently, preserves `ownerAttention` & `/unpin`.
8. `broker.event` payload + `X-MCP-Subscription-Id` + HMAC-SHA256 verified by local mock receiver; full `P1-01`–`EF-4.4.1` regression passes.

---

## 15. Acceptance Evidence Matrix

*(Documentation-only task: runtime tests were not executed; all evidence is from read-only source inspection, git checks, and authoritative docs.)*

| ID | Criterion | Verification Evidence | Result |
| --- | --- | --- | --- |
| `AC-01` | Correct baseline & repository scope | `git rev-parse HEAD` = `0c2299cf32871c9ad14f06e01a7aee859b12532e`, `merge-base --is-ancestor` = `0`, clean tree | `PASS` |
| `AC-02` | Subscription lifecycle complete | Section 5.1 state-transition table (9 transitions with preconditions, durable writes, retry, failure, recovery) | `PASS` |
| `AC-03` | Crash/recovery cases explicit | Section 5.2 + `v1.4` Section 6.2 (8-case verification crash matrix + durable `VERIFICATION_FAILED`) | `PASS` |
| `AC-04` | Dispatcher concurrency guarantees precise | `webhook.js:511-526`, `store.js:1605-1635`, Section 6 (7 distinct guarantees + `inFlightSubIds`/`cycleRunning`) | `PASS` |
| `AC-05` | State-directory ownership analyzed | `broker.js:331` (`server.listen` port-only) vs Section 7 (`.broker.lock` `wx` exclusive ownership) | `PASS` |
| `AC-06` | TTL, refresh, replay & unsubscribe coherent | Section 8 edge-case matrix + `v1.4` Section 7.1 | `PASS` |
| `AC-07` | Quota & retention claims evidence-labeled | `store.js:31-38`, Section 9 (`[MEASURED]` `321 B`/`967 B`/`861 B` via `node -e`, `[CALCULATED]` bounds) | `PASS` |
| `AC-08` | All 11 invariants independently traceable | Section 10 (`INV-01`–`INV-11` with `file:line` + required `EF-5.1` tests) | `PASS` |
| `AC-09` | EF-5.1 implementation contract complete | Sections 11, 12 (`U1`–`U9`), and 14 (test matrix) | `PASS` |
| `AC-10` | External platform dependencies honestly represented | Section 13 (`EXT-01`–`EXT-04` with `EXTERNAL DEPENDENCY` / `NOT VERIFIED` status) | `PASS` |
| `AC-11` | No implementation or unauthorized changes | `git diff --name-only` verified pre-commit (report only) | `PASS` |
| `AC-12` | Report internally consistent & auditable | Cross-checked Decision Register, Invariants, and EF-5.1 Units | `PASS` |

---

## 16. Final Recommendation

**Recommendation:** `READY WITH CONDITIONS`

The `EF-5.1` technical contract (`U1`–`U9`) is internally consistent, preserves all 11 invariants, and is ready for independent review and local-mock implementation **once Owner decisions `DEC-07`, `DEC-08`, `DEC-09` and explicit `EF-5.1` authorization are granted**. Real-world ChatGPT Web integration (`EF-5.3`) remains additionally gated on external dependencies `EXT-01`–`EXT-04`.
