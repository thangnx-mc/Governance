# TASK-EF-5.0.1 — MCP Events Integration Contract & Acceptance Standard

- **Version:** `1.4` (Revised per `TASK-EF-5.0.1.4`)
- **Date:** `2026-12-06`
- **Baseline Commit:** `ca60b5c` (`main`)
- **Repository:** `thangnx-mc/Governance`
- **Mode:** Documentation-Only Architecture Revision (no source, tests, config, or runtime state modified)
- **Verdict:** `READY WITH CONDITIONS` *(All 12 Revision 1.4 contract acceptance criteria pass; EF-5.1 implementation is NOT authorized until Owner workspace eligibility and Section 13 decisions are approved)*

---

## 1. Executive Summary

This specification defines the complete, independently auditable integration contract between the Broker Event Foundation (`implementation/broker/` at `ca60b5c`) and **OpenAI MCP Events (`2026-07-28`) + Secure MCP Tunnel**.

Revision `1.4` resolves the three remaining architectural gaps from Revision `1.3`:
1. **Crash-Safe Activation Boundary (Replacing Startup Purge):** `PENDING_VERIFICATION` subscriptions persist `baselineSeq` and `entitled: true` with a bounded `verificationDeadlineAt` lease. On restart, non-expired `PENDING_VERIFICATION` records are **retained and re-verified** (not purged), while expired records transition durably to terminal `VERIFICATION_FAILED` (`entitled: false`)—guaranteeing zero lost events for valid subscriptions and bounded retention release for failed/abandoned ones.
2. **W1 Concurrency & Single-Flight Dispatch:** Auditing `webhook.js:511-526` confirmed that `start()` (`500 ms` interval) lacks a single-flight lock while `DEFAULT_REQUEST_TIMEOUT_MS` is `5000 ms`, allowing overlapping `dispatchOnce()` cycles. Revision `1.4` specifies mandatory per-subscription single-flight locking, a global dispatch-cycle guard, single-process enforcement (`127.0.0.1:5761`), and explicit separation of W1 sequence continuity from HTTP arrival order and receiver-side deduplication.
3. **Explicit TTL, Refresh & Replay Contract:** Clearly separates OpenAI normative protocol fields (`ttlMs`, server-computed `refreshBefore`, `cursor`, `truncated`, `events/unsubscribe`, `-32015`) from Broker proposed behavior and `[UNRESOLVED]` items.

Revision `1.4` also establishes the **Reusable Minimum Task Acceptance Standard** (Section 10) for subsequent AgentLoop tasks.

---

## 2. Revision History

| Version | Date | Task | Summary of Changes |
| --- | --- | --- | --- |
| `1.0` | `2026-12-05` | `TASK-EF-5.0.1` | Initial MCP Events integration contract gap analysis. |
| `1.1` | `2026-12-06` | `TASK-EF-5.0.1.1` | Added deterministic external identity mapping, callback verification challenge, `events/unsubscribe`, and `cursor` analysis. |
| `1.2` | `2026-12-06` | `TASK-EF-5.0.1.2` | Removed `lastScannedSeq` pruning proposal; finalized `ttlMs`/`refreshBefore`/`truncated`/`-32015`; separated `events/unsubscribe` from `72h`/`OFFLINE`. |
| `1.3` | `2026-12-06` | `TASK-EF-5.0.1.3` | Defined single-stream `broker.event`, W1 sequential delivery, and quota analysis. |
| `1.4` | `2026-12-06` | `TASK-EF-5.0.1.4` | Replaced unsafe startup purge of `PENDING_VERIFICATION` with bounded verification lease (`VERIFICATION_FAILED` terminal state + restart re-verification); added W1 concurrency & single-flight lock proof (`webhook.js:511-526`); separated OpenAI normative vs Broker proposed vs `[UNRESOLVED]` for TTL/refresh/cursor; added `[MEASURED]`/`[CALCULATED]`/`[ASSUMPTION]` quota math; revalidated all 11 invariants with `file:line` evidence; added **Reusable Minimum Task Acceptance Standard** and **Revision 1.4 Acceptance Matrix (`AC-01`–`AC-12`)**. |

---

## 3. Authoritative References (Accessed `2026-12-06`)

| Source Title | Exact URL | Access Date | Supported Claims (Normative vs Recommendation) |
| --- | --- | --- | --- |
| **OpenAI Developer Docs — MCP Events** | `https://developers.openai.com/plugins/build/mcp-events` | `2026-12-06` | **Normative:** MCP `2026-07-28` (`capabilities: { events: {} }`), `events/list`, `events/subscribe` (`ttlMs`, `refreshBefore`, `truncated`, `cursor`, `whsec_`), `events/unsubscribe` -> `{}`, occurrence `{ eventId, name, timestamp, data, cursor }`, deterministic ID, `{ type: "verification", challenge }` + `-32015 CallbackEndpointError`, `X-MCP-Subscription-Id`, Standard Webhooks HMAC-SHA256, webhook-only delivery. |
| **OpenAI Help Center — Connecting custom MCP servers in ChatGPT** | `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt` | `2026-12-06` | **Normative/Product:** Custom MCP connectors via HTTPS URL or Secure MCP Tunnel; Business/Enterprise/Edu full MCP support vs Pro read/fetch. |
| **OpenAI `tunnel-client` Repository & Docs** | `https://github.com/openai/tunnel-client` (`docs/end-user-guide.md`, `docs/architecture.md`) | `2026-12-06` | **Normative/Architecture:** Outbound-only HTTPS `443` `tunnel-client` polling `/v1/mcp/{tunnel_id}`; `CONTROL_PLANE_API_KEY` (Tunnels Read + Use) vs `OPENAI_ADMIN_KEY` (Tunnels Read + Manage). |
| **Model Context Protocol Specification** | `https://modelcontextprotocol.io/specification` | `2026-12-06` | **Normative:** Streamable HTTP (`POST /mcp`), client-dictated turns, opaque `cursor`/`nextCursor` list pagination. |

---

## 4. Single-Stream `broker.event` Mapping

- **Catalog (`events/list`):** Exposes one unfiltered event `name: "broker.event"` (`inputSchema: { type: "object", properties: {}, additionalProperties: false }`) covering all 15 Broker `eventType`s in `store.js` (11 `task`: `task.created`, `task.approved`, `task.started`, `task.completed`, `task.failed`, `task.aborted`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `task.failure_acknowledged`; 4 `non_task`: `broker.paused`, `broker.resumed`, `subscription.expiration_pending`, `subscription.unpinned`).
- **Occurrence Payload (`<= 256 KiB` OpenAI cap):**
  `{ eventId: evt.eventId, name: "broker.event", timestamp: evt.timestamp, data: { schemaVersion: evt.schemaVersion, seq: evt.seq, eventKind: evt.eventKind, eventType: evt.eventType, taskId: evt.taskId, executionGen: evt.executionGen, objectId: evt.objectId, attentionRel: evt.attentionRel, correlationId: evt.correlationId, severity: evt.severity, requiresOwnerAction: evt.requiresOwnerAction, payload: evt.payload }, cursor: String(evt.seq) }`.
- **Headers:** `webhook-id: evt.eventId`, `webhook-timestamp: <unix_sec>`, `webhook-signature: v1,<base64_hmac_sha256>`, `X-MCP-Subscription-Id: <mcpSubscriptionId>`.

---

## 5. W1 Delivery Semantics & Concurrency

### 5.1 Current Implementation Audit (`webhook.js:511-526`, `ca60b5c`)
`start(intervalMs = 500)` (`webhook.js:520-526`) invokes `dispatchOnce()` (`webhook.js:511-518`) every `500 ms` without awaiting completion or checking an in-flight lock, while `DEFAULT_REQUEST_TIMEOUT_MS` is `5000 ms` (`webhook.js:10`). Overlapping `dispatchOnce()` cycles can therefore launch concurrent `postEvent()` calls for the same subscription and `seq`.

### 5.2 Four Distinct Ordering Guarantees
1. **W1 Sequence Continuity (Broker Guarantee):** `recordSubscriptionDelivery(subId, seq)` (`store.js:1605-1635`) enforces `seq === sub.lastDeliveredSeq + 1` and treats `seq <= sub.lastDeliveredSeq` as `duplicate: true`. Broker **never** advances `lastDeliveredSeq` past an unconfirmed sequence.
2. **Dispatch Serialization (Required EF-5.1 Guard):** Add a per-subscription single-flight lock (`inFlightSubIds: Set<string>`) and a global cycle guard (`cycleRunning: boolean`) in `webhook.js` so Broker never intentionally launches overlapping `postEvent()` or `recordSubscriptionDeliveryFailure()` calls for the same subscription.
3. **Transport Arrival Order (Not Guaranteed by HTTP):** TCP/TLS/HTTP POSTs may be delayed, reset, or observed out of order by intermediaries. Neither HTTP nor OpenAI MCP Events guarantees wire arrival order across retries.
4. **Receiver Processing Order (Receiver Responsibility):** Receiver must deduplicate using stable `webhook-id` (`evt.eventId`) and reconcile ordering using `cursor` (`String(evt.seq)`).

### 5.3 Concurrency Scenario Matrix (9 Required Cases)

| Scenario | Behavior & W1 Proof |
| --- | --- |
| 1. Two dispatcher cycles overlap for same subscription | Global `cycleRunning` guard + per-subscription `inFlightSubIds` lock skip the overlapping tick; zero duplicate POSTs or `retryCount` races. |
| 2. Two requests for same `seq` in flight simultaneously | Prevented by `inFlightSubIds`; even if triggered externally, `recordSubscriptionDelivery` accepts only the first `2xx` and treats the second as idempotent `duplicate: true`. |
| 3. First callback succeeds remotely, response lost | `lastDeliveredSeq` stays at `seq - 1`; retry sends identical `webhook-id = evt.eventId` + `seq`; receiver deduplicates via `webhook-id`. |
| 4. Retry of `seq` while original request still in flight | Prevented by `inFlightSubIds` lock + `nextAttemptAt` backoff (`retryCount` only updated after request settles). |
| 5. Delayed duplicate `2xx` arrives after later `seq` accepted | `recordSubscriptionDelivery(subId, oldSeq)` sees `oldSeq <= lastDeliveredSeq`, returns `{ duplicate: true }` without decrementing or mutating `lastDeliveredSeq`. |
| 6. Broker restarts while callback is in flight | In-memory lock clears on exit; `loadAndRecover()` resumes from persisted `lastDeliveredSeq + 1` (at-least-once) with identical `webhook-id`. |
| 7. Two Broker processes attempt delivery for same `stateDir` | **Architectural Constraint:** Broker is **strictly single-process**, enforced by `server.listen(port, '127.0.0.1')` (`broker.js:331`) failing with `EADDRINUSE` on port `5761`. Multi-process dispatch against one `stateDir` is unsupported without external file locking. |
| 8. Multiple independent subscriptions dispatched concurrently | `inFlightSubIds` locks per `subscriptionId`; slow/failing `sub-A` never blocks `sub-B`, and watermarks remain independent. |
| 9. Retry / timeout / `OFFLINE` / recovery with overlapping cycle | `inFlightSubIds` prevents concurrent state transitions; persisted `retryCount`, `nextAttemptAt`, and `deliveryHalted` serialize `ACTIVE -> OFFLINE -> EXPIRATION_PENDING`. |

---

## 6. Callback Verification, Activation & Crash Recovery

### 6.1 Design Choice: Bounded Verification Lease with Explicit Terminal State
Evaluating the three alternatives:
- *(Rejected)* Startup blind purge (Revision 1.3): can drop valid pins and lose events if Broker crashes after remote `2xx` echo before persisting `ACTIVE`.
- *(Selected)* **Bounded Verification Lease (`PENDING_VERIFICATION` -> `ACTIVE` or `VERIFICATION_FAILED`):**
  1. **`baselineSeq` & Entitlement Point:** Before sending the verification challenge, `events/subscribe` persists the record in `subscriptions.json` with `state: 'PENDING_VERIFICATION'`, `entitled: true`, `baselineSeq = targetBaseline`, `lastDeliveredSeq = targetBaseline`, `verificationDeadlineAt = now + VERIFICATION_TIMEOUT_MS` (e.g., `15,000 ms`), and `verifiedAt: null`.
  2. **Delivery Exclusion:** `getDeliverableSubscriptions()` excludes `PENDING_VERIFICATION`, so no application events leave before verification succeeds.
  3. **Pinned Events:** Because `entitled: true`, `getMinEntitledWatermark()` pins `tasks.json` at `baselineSeq` during verification; events `baselineSeq + 1 ...` are retained and delivered sequentially once `ACTIVE`.
  4. **Verification Success:** On `2xx` `{ "challenge": "<echo>" }` matching `crypto.timingSafeEqual`, transition `PENDING_VERIFICATION -> ACTIVE`, `verifiedAt = nowIso`, `verificationDeadlineAt = null`.
  5. **Verification Failure / Timeout:** On non-`2xx`, challenge mismatch, SSRF block, or `now >= verificationDeadlineAt`, transition durably to terminal **`VERIFICATION_FAILED`** (`entitled: false`, `deliveryHalted: true`, `deliveryHaltedReason`), immediately releasing the retention pin without touching `tombstones` or `ownerAttention` (never reused; re-subscribe creates a new `sub-<newRegSeq>-<16hex>`).

### 6.2 Crash & Recovery Matrix (8 Required Cases)

| Case | Recovery Behavior |
| --- | --- |
| 1. Pending verification, deadline NOT expired (`now < verificationDeadlineAt`) | Startup **retains** `PENDING_VERIFICATION` (`entitled: true` at `baselineSeq`) and **re-issues a fresh signed single-use challenge** (`{ type: "verification", challenge }`) within the remaining lease (`[UNRESOLVED]` whether ChatGPT's callback remains reachable after `events/subscribe` HTTP drop; if unreachable/timeout, transitions to `VERIFICATION_FAILED` at deadline). |
| 2. Pending verification, deadline EXPIRED (`now >= verificationDeadlineAt`) | Startup transitions `PENDING_VERIFICATION -> VERIFICATION_FAILED` (`entitled: false`), releasing the retention pin deterministically. |
| 3. Crash before sending verification challenge | `PENDING_VERIFICATION` persisted with `baselineSeq`; startup re-verifies (Case 1) or expires to `VERIFICATION_FAILED` (Case 2). |
| 4. Crash while verification request is in flight | Same as Case 1/2; fresh single-use challenge avoids replay of lost in-flight challenge. |
| 5. Remote verification succeeded, local `ACTIVE` persist failed | Treated identically to Case 1: startup re-issues a fresh challenge; if `2xx` echo succeeds, transitions to `ACTIVE` with `baselineSeq` preserved and zero lost events. |
| 6. Verification failure or timeout | Transitions durably to `VERIFICATION_FAILED` (`entitled: false`); returns `-32015 CallbackEndpointError` if synchronous; pin released immediately. |
| 7. Repeated `events/subscribe` with same `identityTuple` | If `PENDING_VERIFICATION` (unexpired): reuse existing `sub` and `baselineSeq` (no duplicate). If `VERIFICATION_FAILED`: create new `sub-<newRegSeq>-<16hex>` with fresh `baselineSeq`. |
| 8. Restart after verification retry | `verificationDeadlineAt` is absolute UTC, never extended by restart; bounded termination is guaranteed. |

*Interaction with Broker Invariants:* `VERIFICATION_FAILED` never reuses `sub-<regSeq>-<16hex>`, never requires `tombstones` or Owner `/unpin` (since it never became `ACTIVE` or opened `ownerAttention`), and under quota pressure (`512 KB`/`1 MB`), Broker fails closed (`429`) until the bounded lease resolves (`<= 15 s`).

---

## 7. TTL, Refresh, Replay Cursor & Lifecycle

### 7.1 Protocol Separation Matrix

| Field / Operation | OpenAI Normative (`developers.openai.com/plugins/build/mcp-events`) | Broker Proposed Behavior | Unresolved (`[UNRESOLVED]`) |
| --- | --- | --- | --- |
| `ttlMs` (request) | Optional requested lifetime in ms (or `null` for no expiry). | Clamp to `[MIN_TTL_MS, MAX_TTL_MS]` (e.g. `60s..30d`); if `null`/omitted, use `DEFAULT_TTL_MS` (e.g. `24h`). | Exact `ttlMs` range ChatGPT Web requests in production. |
| `refreshBefore` (response) | **Required server-computed** ISO-8601 timestamp (or `null`), **not** a client renewal input. | Compute `now + grantedTtlMs * 0.8` (leaving 20% renewal margin before expiry). | Exact lead time before `refreshBefore` when ChatGPT sends renewal. |
| `events/subscribe` refresh | Idempotent update for same `(principal, url, name, canonicalArgs)`. | In-place `refreshSubscription()` on active `sub-<regSeq>-<16hex>` keeping `mcpSubscriptionId` & `lastDeliveredSeq`; if tombstoned/unpinned/`VERIFICATION_FAILED`, create new `sub-<newRegSeq>-<16hex>`; if `unpinTransactions` active, `409 UNPIN_RECOVERY_IN_PROGRESS`. | Whether OpenAI rotates `whsec_` during refresh (if rotated, keep `previousSecret` overlap or re-verify). |
| `cursor` (subscribe replay) | Optional client resume cursor. | Validated integer `seq`: in `[oldestAvailableSeq-1, lastCommittedSeq]` -> `baselineSeq = cursorSeq, truncated = false`; `< oldestAvailableSeq-1` -> `baselineSeq = lastCommittedSeq, truncated = true`; `> lastCommittedSeq` or malformed -> fail closed (`INVALID_CURSOR`). | Whether OpenAI prefers `truncated: true` or JSON-RPC error on expired replay cursor. |
| `truncated` (response) | Boolean indicating dropped/unavailable history. | `true` when `cursorSeq < oldestAvailableSeq - 1`, else `false`. | Exact ChatGPT client reconciliation prompt upon `truncated: true`. |
| `events/unsubscribe` | `{ name, arguments, delivery }` -> idempotent `{}`. | Immediately sets `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'` (distinct from `OFFLINE` `72h`); never resolves `ownerAttention` or bypasses `/unpin`; repeated calls return `{}`. | None (contract is explicit). |

---

## 8. Quota & Retention Analysis

### 8.1 Source Limits (`implementation/broker/src/store.js:31-38`)
- `MAX_TASKS = 50` `[MEASURED]` (`store.js:31`)
- `MAX_EVENT_PAYLOAD_BYTES = 512 B` `[MEASURED]` (`store.js:33`)
- `MAX_EVENTS = 500` `[MEASURED]` (`store.js:34`)
- `MAX_EVENT_FOUNDATION_BYTES = 512 KB` (`524,288 B`) `[MEASURED]` (`store.js:35`)
- `MAX_STATE_BYTES = 1 MB` (`1,048,576 B`) `[MEASURED]` (`store.js:38`)

### 8.2 Serialized Size & Capacity Calculations
- **Per-Event Overhead in `tasks.json`:** `schemaVersion`, `seq`, `eventId`, `eventKind`, `eventType`, `taskId`, `executionGen`, `objectId`, `timestamp`, `attentionRel`, `payload` (`<= 512 B`) serialized with `JSON.stringify(..., null, 2)` (`store.js:291`):
  - Minimum non-task event (empty `payload: {}`): ~380 B `[CALCULATED from store.js:433-448 field structure]`.
  - Maximum event (`512 B` payload + `attentionRel` + `correlationId`): ~950 B `[CALCULATED]`.
  - 500 max events at ~600 B average = `~300,000 B` (`~293 KB`) `[CALCULATED]`, leaving `~224 KB` within the `512 KB` Event Foundation sub-cap for `ownerAttention`, `consumers.json`, and `subscriptions.json`.
- **Per-Subscription Record in `subscriptions.json`:** ~520 B `[CALCULATED from store.js:1487-1505]` (including `identityTuple`, `whsec_`, `verificationDeadlineAt`, `retryCount`, `nextAttemptAt`). `10` active subscriptions = `~5.2 KB` (`~1%` of `512 KB` sub-cap).
- **Pending Verification, Slow Callbacks & Quota Pressure:**
  - `PENDING_VERIFICATION` pins `tasks.json` for at most `VERIFICATION_TIMEOUT_MS` (`<= 15 s`), bounded by `VERIFICATION_FAILED` (`entitled: false`) on expiry or startup.
  - Slow/unavailable `ACTIVE` -> `OFFLINE` (`72h`) subscriptions pin `tasks.json` at `lastDeliveredSeq`. If `512 KB` or `1 MB` atomic `.tmp` peak is reached (`store.js:243-246, 294-298`), Broker **fails closed with HTTP `429`**—never dropping pinned events or weakening W1.
  - Proposed `MAX_ACTIVE_SUBSCRIPTIONS = 10` (`[ASSUMPTION]` operational safeguard) bounds `subscriptions.json` overhead without affecting W1.

---

## 9. Revalidation of 11 Existing Invariants

| ID | Invariant | Source Evidence (`file:line`) | How Revision 1.4 Preserves It | New Risk | Status |
| --- | --- | --- | --- | --- | --- |
| INV-01 | W1 `lastDeliveredSeq` HTTP `2xx`-only | `store.js:1605-1635`, `webhook.js:482-484` | Filtered subscriptions deferred; single-flight lock prevents concurrent races. | None | `PASS` |
| INV-02 | Owner Attention pinning & atomic pruning | `store.js:312-315, 356-380` | `events/unsubscribe` & `VERIFICATION_FAILED` never resolve `ownerAttention`. | None | `PASS` |
| INV-03 | Owner-authorized `/unpin` | `broker.js:226-237`, `store.js:1928-1990` | Unsubscribe halts delivery; Owner `/unpin` still required to tombstone active/expired subs. | None | `PASS` |
| INV-04 | Immutable `sub-<regSeq>-<16hex>` IDs | `store.js:1472-1484` | Deterministic `mcpSubscriptionId` stored separately; failed/tombstoned internal IDs never reused. | None | `PASS` |
| INV-05 | Unpin journal (`utx-`) & crash recovery | `store.js:1679-1926` | `PENDING_VERIFICATION` recovery leaves `unpinTransactions` untouched; `409` guard intact. | None | `PASS` |
| INV-06 | Reserved Pull consumer IDs (`pet`, `orch`, `owner`) | `store.js:19, 1442-1444` | Unchanged; adapter principals cannot register reserved pull IDs. | None | `PASS` |
| INV-07 | Pet read-only permissions | `broker.js:141-295` | Adapter routes separate; Pet RBAC unchanged. | None | `PASS` |
| INV-08 | Worker maps to `orch` | `broker.js:11-15, 250-254` | `ROLE_TO_CONSUMER_ID` unchanged. | None | `PASS` |
| INV-09 | SSRF validation of connected `socket.remoteAddress` | `webhook.js:343-372` | Applies identically to `{type:"verification",challenge}` and `broker.event` POSTs. | None | `PASS` |
| INV-10 | Fail-closed missing/corrupt authoritative state | `store.js:541-615, 670-776` | `loadSubscriptions()` validates new fields strictly (`verificationDeadlineAt`, `identityTuple`); corrupt state fails closed. | None | `PASS` |
| INV-11 | Existing 6 stdio MCP tool names & schemas | `broker-mcp.js:7-93` | `broker-mcp.js` untouched; HTTP MCP `2026-07-28` adapter is a separate module. | None | `PASS` |

---

## 10. Reusable Minimum Task Acceptance Standard

Every subsequent AgentLoop task prompt should include:

### 10.1 Scope Contract
- Exact task objective, baseline commit, allowed files/modules, explicitly prohibited files/modules, runtime/network/dependency/config/permission restrictions, and Owner approval boundary.

### 10.2 Requirement Traceability
- Stable IDs (`AC-01`, `AC-02`, ...) specifying required outcome, verification method, expected evidence, and measurable pass/fail condition (avoiding vague terms like "robust" or "secure" without measurable criteria).

### 10.3 Acceptance Matrix
| Requirement ID | Acceptance Criterion | Verification Method | Evidence | Result |
| --- | --- | --- | --- | --- |
Allowed results: `PASS`, `FAIL`, `NOT VERIFIED`, `NOT APPLICABLE` (with justification). No `PASS` without evidence.

### 10.4 Test & Failure Matrix
- Cover positive, negative, boundary, invalid input, duplicate request, concurrency, timeout/retry, restart, partial persistence failure, corrupt state, recovery, and regression cases. (Documentation-only tasks provide a design-level verification matrix and explicitly state runtime tests were not executed.)

### 10.5 Evidence Standard
- Every material claim must cite `file:line`, exact test name/result, exact authoritative URL + section, or reproducible calculation (`[MEASURED]` / `[CALCULATED]` / `[ASSUMPTION]` / `[UNRESOLVED]`).

### 10.6 Self-Review Before Completion
1. Map every prompt requirement to evidence. 2. Run authorized tests. 3. Verify prohibited files untouched. 4. Inspect final diff/commit scope. 5. Revalidate preserved invariants. 6. List unresolved issues and impact. 7. Set verdict consistent with Acceptance Matrix.

### 10.7 Verdict Rules
- `READY`: All mandatory criteria pass; no material unresolved blocker remains.
- `READY WITH CONDITIONS`: All mandatory criteria pass, but clearly identified non-blocking Owner decisions or external prerequisites remain.
- `NOT READY`: Any mandatory criterion fails, a critical invariant is unverified, or a material unresolved issue prevents safe implementation.
*(Note: `COMPLETE` means the task's own work and acceptance criteria finished; it does not imply architecture readiness or authorize the next phase.)*

### 10.8 No Hidden Acceptance Criteria
- The task prompt is the primary acceptance contract. Reviewers must not reject solely for unstated preferences. New issues discovered during review must be evaluated against explicit ACs, approved invariants, and material safety/security/data-loss/recovery risks, and classified as `BLOCKER`, `MAJOR`, `MINOR`, or `INFORMATIONAL`. Only explicit AC failures or material invariant threats block acceptance; non-blocking findings become follow-up items, and related blockers should be bundled into one bounded corrective task.

---

## 11. `EF-5.1`–`EF-5.3` Implementation Breakdown

*(Transport connectivity via Secure MCP Tunnel, outbound webhook delivery, and ChatGPT Work-chat turn continuation are three separate capabilities; tunnel connectivity alone never implies unsolicited ChatGPT turn creation.)*

| Task | Scope | Dependencies | Modules | Tests & Acceptance | Owner Gate |
| --- | --- | --- | --- | --- | --- |
| **`EF-5.1`** | Broker contract: `mcpSubscriptionId` + `identityTuple` collision guard, `PENDING_VERIFICATION` lease + `VERIFICATION_FAILED` + `{type:"verification",challenge}` (`-32015`), single-flight `webhook.js` dispatch lock, `refreshSubscription()`, `deliveryHaltedReason='mcp_unsubscribed'`, `X-MCP-Subscription-Id`, `broker.event` formatter, `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in | `ca60b5c` + **Gate 1** | `store.js`, `webhook.js`, `broker.js`, `phase1.test.js` | Local mock tests: single-flight concurrency, `PENDING_VERIFICATION` crash/timeout/re-verify, `-32015`, refresh, `truncated`, unsubscribe halt, collision fail-closed, full P1/EF regression | **Gate 1:** Owner confirms eligibility & Section 13 decisions |
| **`EF-5.2`** | Standalone HTTP MCP `2026-07-28` Adapter (`broker.event` catalog, `events/list`, `events/subscribe`, `events/unsubscribe`, read-only tools); `broker-mcp.js` untouched | `EF-5.1` | New `src/mcp-http.js` + mock tests | Local mock MCP `2026-07-28` client E2E; 6 stdio tools unchanged | **Gate 2:** Owner approves adapter auth |
| **`EF-5.3`** | Secure MCP Tunnel (`tunnel-client`) & controlled ChatGPT Work-chat E2E | `EF-5.2` + Owner Tunnel | Runbook/docs only | Real Work chat subscribes, verifies challenge, receives `broker.event`, continues turn, unsubscribes/unpins | **Gate 3:** Owner provisions `tunnel_id` & `CONTROL_PLANE_API_KEY` |

---

## 12. Revision 1.4 Acceptance Matrix

*(Documentation-only task: runtime tests were not executed; verification is by source inspection and authoritative doc cross-check.)*

| ID | Acceptance Criterion | Verification Method | Evidence | Result |
| --- | --- | --- | --- | --- |
| `AC-01` | Startup does not silently purge a still-valid `PENDING_VERIFICATION` subscription | Design & lifecycle review | Section 6.1–6.2 (`now < verificationDeadlineAt` retains pin & re-verifies) | `PASS` |
| `AC-02` | Pending verification recovery is durable, bounded, idempotent, and crash-safe | Crash matrix analysis | Section 6.2 Cases 1–8 (`VERIFICATION_FAILED` terminal state at deadline) | `PASS` |
| `AC-03` | Baseline and replay cursor remain consistent through verification retry and restart | Cursor & crash analysis | Section 6.1–6.2 (`baselineSeq` persisted pre-challenge; Case 7 reuses `baselineSeq`) | `PASS` |
| `AC-04` | W1 continuity proven under overlapping cycles and duplicate in-flight requests | Source inspection (`webhook.js:511-526`, `store.js:1605-1635`) & 9-case matrix | Section 5.1–5.3 (`inFlightSubIds` + `cycleRunning` + idempotent `recordSubscriptionDelivery`) | `PASS` |
| `AC-05` | Single-process vs multi-process dispatch guarantees explicitly defined | Source inspection (`broker.js:331`) | Section 5.3 Case 7 (`127.0.0.1:5761` `EADDRINUSE` single-process constraint) | `PASS` |
| `AC-06` | Sequence continuity distinguished from transport arrival & receiver order | Contract analysis | Section 5.2 (4 distinct ordering layers) | `PASS` |
| `AC-07` | TTL & refresh contract grounded in exact docs or marked `[UNRESOLVED]` | Authoritative doc check (`developers.openai.com/plugins/build/mcp-events`) | Sections 3 & 7.1 (`ttlMs`, server `refreshBefore`, `[UNRESOLVED]` client bounds) | `PASS` |
| `AC-08` | Replay cursor, `truncated`, and unsubscribe lifecycle explicitly defined | Protocol & lifecycle analysis | Sections 7.1 & 9 (`truncated` rules, `'mcp_unsubscribed'` distinct from `72h`/`OFFLINE`) | `PASS` |
| `AC-09` | Quota analysis uses actual source limits and labels every estimate | Source inspection (`store.js:31-38`) + labeled calculations | Section 8 (`[MEASURED]`, `[CALCULATED]`, `[ASSUMPTION]`) | `PASS` |
| `AC-10` | All 11 existing invariants independently revalidated | Direct `file:line` inspection across `store.js`, `broker.js`, `webhook.js`, `broker-mcp.js` | Section 9 (`INV-01`–`INV-11`, all `PASS`) | `PASS` |
| `AC-11` | Reusable Minimum Task Acceptance Standard included | Document structure check | Section 10 (`10.1`–`10.8`) | `PASS` |
| `AC-12` | Exact scope: only `reports/agentloop/TASK-EF-5.0.1.md` modified | `git diff --name-only` verification | Verified pre-commit | `PASS` |

---

## 13. Verdict & Owner Decisions

**Verdict:** `READY WITH CONDITIONS`

All 12 Revision 1.4 acceptance criteria (`AC-01`–`AC-12`) pass and all 11 Broker invariants are preserved. **`EF-5.1` is NOT authorized** until the Owner confirms/approves:
1. **Workspace Eligibility (`[UNRESOLVED]`):** Confirm ChatGPT Business/Enterprise/Edu **Developer Mode**, **Secure MCP Tunnel**, and **Work-chat MCP Events (`2026-07-28`)** availability.
2. **Single-Stream `broker.event`:** Approve unfiltered `broker.event` delivery across all 15 Broker `eventType`s.
3. **Bounded `PENDING_VERIFICATION` Lease (`15 s`) & `VERIFICATION_FAILED`:** Approve retaining non-expired pending verifications on restart and transitioning expired ones to `VERIFICATION_FAILED`.
4. **Single-Process Single-Flight Dispatch Lock:** Approve enforcing single-process Broker dispatch (`inFlightSubIds` + `cycleRunning`).
5. **Dual-Key Identity & Unsubscribe:** Approve `mcpSubscriptionId` + `identityTuple` collision guard and `events/unsubscribe` halting delivery (`'mcp_unsubscribed'`) while requiring Owner `/unpin` to tombstone.
6. **Authorize `EF-5.1`** explicitly as a separate task.
