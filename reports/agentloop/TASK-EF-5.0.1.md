# TASK-EF-5.0.1 — MCP Events Integration Contract Gap Analysis

- **Version:** `1.3` (Finalized per `TASK-EF-5.0.1.3`)
- **Date:** `2026-12-06`
- **Baseline Commit:** `07be33c` (`main`)
- **Mode:** Documentation-Only Contract Finalization (no source, config, tests, or runtime state modified)
- **Verdict:** `READY WITH CONDITIONS` (Technical contract complete for Owner review; **EF-5.1 is NOT authorized for implementation until Section 11 Owner approvals and workspace eligibility are confirmed**)

## Revision History

| Version | Date | Task | Summary of Changes |
| --- | --- | --- | --- |
| `1.0` | `2026-12-05` | `TASK-EF-5.0.1` | Initial MCP Events integration contract gap analysis. |
| `1.1` | `2026-12-06` | `TASK-EF-5.0.1.1` | Added deterministic external identity mapping, callback verification challenge, `events/unsubscribe`, and `cursor` analysis. |
| `1.2` | `2026-12-06` | `TASK-EF-5.0.1.2` | Removed `lastScannedSeq` pruning proposal; finalized `ttlMs`/`refreshBefore`/`truncated`/`-32015`; separated `events/unsubscribe` from `72h`/`OFFLINE`. |
| `1.3` | `2026-12-06` | `TASK-EF-5.0.1.3` | Defined **Single-Stream `broker.event` mapping** across all 15 Broker `eventType`s; added **W1 sequential delivery proof**; resolved **Callback Verification & Activation Boundary** (`PENDING_VERIFICATION` pinned at `baselineSeq` with bounded timeout + startup purge); added **Event Volume & Quota Analysis**; updated exact OpenAI URLs (`developers.openai.com/plugins/build/mcp-events`, `help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`). |

---

## 1. Executive Summary

This contract defines the single-stream integration between the Broker Event Foundation (`implementation/broker/` at `e5a4a7d`) and **OpenAI MCP Events (`2026-07-28`) + Secure MCP Tunnel**, preserving all 11 approved Broker invariants.

Revision `1.3` resolves the remaining architectural gaps:
1. **Single-Stream `broker.event` Catalog:** Exposes one unfiltered MCP event (`name: "broker.event"`) carrying all 15 Broker `eventType` variants inside `data`, with `eventId: evt.eventId`, `timestamp: evt.timestamp`, and `cursor: String(evt.seq)`.
2. **W1 Sequential Delivery Proof:** Every committed event is delivered sequentially (`seq = lastDeliveredSeq + 1`), and `lastDeliveredSeq` advances **only** after valid HTTP `2xx`.
3. **Zero-Gap Activation Boundary:** `PENDING_VERIFICATION` persists `baselineSeq` and enters `ENTITLED_STATES` *before* sending the `{ type: "verification", challenge }` POST, while remaining excluded from `getDeliverableSubscriptions()` until verification succeeds—preventing event loss during verification while bounded timeouts and startup purge prevent orphaned retention pins.

---

## 2. Authoritative References (Accessed `2026-12-06`)

| Source Title | Exact URL | Access Date | Claims Supported & Normative vs Recommendation |
| --- | --- | --- | --- |
| **OpenAI Developer Docs — MCP Events** | `https://developers.openai.com/plugins/build/mcp-events` | `2026-12-06` | **Normative:** MCP `2026-07-28` (`capabilities: { events: {} }`), `events/list`, `events/subscribe` (`ttlMs`, `refreshBefore`, `truncated`, `cursor`, `whsec_`), `events/unsubscribe` -> `{}`, occurrence payload `{ eventId, name, timestamp, data, cursor }`, deterministic ID, `{ type: "verification", challenge }` + `-32015 CallbackEndpointError`, `X-MCP-Subscription-Id`, Standard Webhooks HMAC-SHA256, webhook-only delivery. |
| **OpenAI Help Center — Connecting custom MCP servers in ChatGPT** | `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt` | `2026-12-06` | **Normative/Product:** Custom MCP servers via HTTPS URL or Secure MCP Tunnel (`Tunnel` option); Business/Enterprise/Edu full MCP support vs Pro read/fetch restrictions. |
| **OpenAI `tunnel-client` Repository & Docs** | `https://github.com/openai/tunnel-client` (`docs/end-user-guide.md`, `docs/architecture.md`) | `2026-12-06` | **Normative/Architecture:** Outbound-only HTTPS `443` `tunnel-client` polling `/v1/mcp/{tunnel_id}`; `CONTROL_PLANE_API_KEY` (Tunnels Read + Use) vs `OPENAI_ADMIN_KEY` (Tunnels Read + Manage); private/workspace use only. |
| **Model Context Protocol Specification** | `https://modelcontextprotocol.io/specification` | `2026-12-06` | **Normative:** Streamable HTTP (`POST /mcp`), client-dictated turns, opaque `cursor`/`nextCursor` list pagination. |

*Limitation:* Account-specific ChatGPT workspace eligibility for Work-chat MCP Events (`2026-07-28`) and Secure MCP Tunnel remains `[UNRESOLVED]` until confirmed by the Owner.

---

## 3. Section A — Single-Stream `broker.event` Mapping

### 3.1 Supported Broker Event Types (`implementation/broker/src/store.js`)
Broker emits **15** concrete `eventType` values across two `eventKind` variants:
- `eventKind: "task"` (11): `task.created`, `task.approved`, `task.started`, `task.completed`, `task.failed`, `task.aborted`, `task.interrupted`, `task.cancel_requested`, `task.cancel_acked`, `task.cancelled`, `task.failure_acknowledged`.
- `eventKind: "non_task"` (4): `broker.paused`, `broker.resumed`, `subscription.expiration_pending`, `subscription.unpinned`.

### 3.2 `events/list` Catalog Entry & `events/subscribe` Arguments
- **`events/list` entry:** Single unfiltered event definition:
  - `name`: `"broker.event"`
  - `description`: `"Ordered stream of committed Broker task, attention, and subscription lifecycle events."`
  - `inputSchema`: `{ "type": "object", "properties": {}, "additionalProperties": false }` (zero filtering arguments).
  - `payloadSchema`: JSON Schema describing `{ schemaVersion, seq, eventKind, eventType, taskId, executionGen, objectId, attentionRel, correlationId, severity, requiresOwnerAction, payload }`.
- **`events/subscribe` arguments:** `{ name: "broker.event", arguments: {}, delivery: { mode: "webhook", url, secret }, ttlMs, cursor }`.

### 3.3 Exact Occurrence Payload & Headers
When `seq = lastDeliveredSeq + 1` is dispatched:
- **Headers:** `webhook-id: evt.eventId`, `webhook-timestamp: <unix_sec>`, `webhook-signature: v1,<base64_hmac_sha256>`, `X-MCP-Subscription-Id: <mcpSubscriptionId>`.
- **Body (matches `https://developers.openai.com/plugins/build/mcp-events` shape):**
  ```json
  {
    "eventId": "evt-42-a1b2c3d4",
    "name": "broker.event",
    "timestamp": "2026-12-06T08:00:00.000Z",
    "data": {
      "schemaVersion": 1,
      "seq": 42,
      "eventKind": "task",
      "eventType": "task.interrupted",
      "taskId": "tsk-...",
      "executionGen": 1,
      "objectId": null,
      "attentionRel": { "role": "opening", "attentionId": "att-..." },
      "correlationId": null,
      "severity": "warning",
      "requiresOwnerAction": true,
      "payload": { "state": "INTERRUPTED" }
    },
    "cursor": "42"
  }
  ```
- **Protocol Compliance:** One `broker.event` schema cleanly represents all 15 Broker variants inside `data`, preserves `evt.eventId` for deduplication, provides `cursor: String(evt.seq)`, uses Standard Webhooks HMAC-SHA256 + `X-MCP-Subscription-Id`, and stays well under OpenAI's `256 KiB` limit.

---

## 4. Section B — W1 Sequential Delivery Proof

- **Invariant:** `lastDeliveredSeq` advances **only** after HTTP `2xx` for `seq = lastDeliveredSeq + 1`. No scan cursor exists.
- **Verification across all cases:**
  - *Multiple event types:* All 15 `eventType`s map to `broker.event` in contiguous `seq` order; none are skipped.
  - *Multiple subscriptions:* Each `sub-<regSeq>-<16hex>` maintains independent `lastDeliveredSeq`, `retryCount`, `nextAttemptAt`, and `deliveryHalted` in `subscriptions.json`.
  - *Retry / timeout / non-2xx:* `429`/`5xx`/timeout retain `lastDeliveredSeq` unchanged and retry the exact same `seq` with identical `webhook-id = evt.eventId` (`MAX_RETRIES = 8` -> `OFFLINE` bounded probes -> `72h` `EXPIRATION_PENDING`). `413` and permanent `4xx` halt delivery in `OFFLINE` without advancing `lastDeliveredSeq`.
  - *Duplicate delivery:* Receiver deduplicates via `webhook-id`; `recordSubscriptionDelivery(subId, seq)` treats `seq <= lastDeliveredSeq` as idempotent no-op.
  - *Process restart:* `loadAndRecover()` validates `subscriptions.json` and resumes from `lastDeliveredSeq + 1`.
  - *Retention & quota:* `getMinEntitledWatermark()` takes `min` across entitled `consumers.json` (`lastAckedSeq`) and entitled `subscriptions.json` (`lastDeliveredSeq`); prefix pruning stops at `minEntitled` and fails closed (`429`) on quota exhaustion without dropping pinned events.

---

## 5. Section C — Callback Verification & Activation Boundary

To guarantee **zero lost events** between `events/subscribe` and activation without allowing unverified subscriptions to pin `tasks.json` indefinitely:

1. **`baselineSeq` Creation & Entitlement Point:** On `events/subscribe` (after validating `url`, `whsec_`, `identityTuple` collision, and `409 UNPIN_RECOVERY_IN_PROGRESS`), persist the record in `subscriptions.json` with `state: 'PENDING_VERIFICATION'`, `entitled: true`, `baselineSeq = targetBaseline` (from `cursor` or `lastCommittedSeq`), `lastDeliveredSeq = targetBaseline`, and `verificationExpiresAt = now + VERIFICATION_TIMEOUT_MS` (e.g., `15,000 ms`).
2. **Delivery Exclusion:** `getDeliverableSubscriptions()` excludes `PENDING_VERIFICATION`, so **no application events** are sent before verification succeeds.
3. **Events Committed While Pending:** Pinned by `PENDING_VERIFICATION` (`entitled: true` at `baselineSeq`); pruning cannot remove `seq > baselineSeq`. Once verification succeeds (`PENDING_VERIFICATION -> ACTIVE`), delivery starts sequentially at `baselineSeq + 1`—**zero events lost**.
4. **Slow / Failed / Timed-Out Verification:** Verification POST (`{ "type": "verification", "challenge": "<random>" }`) is bounded by `VERIFICATION_TIMEOUT_MS`. On timeout, non-`2xx`, SSRF/redirect block, or constant-time `timingSafeEqual` challenge mismatch, **immediately remove** the unactivated `PENDING_VERIFICATION` record (releasing the retention pin immediately) and return JSON-RPC **`-32015` (`CallbackEndpointError`)** with `data: { reason: "challenge_failed" | "timeout" | "bad_status" }`.
5. **Process Restart During Verification:** `loadAndRecover()` purges any unactivated `PENDING_VERIFICATION` records on startup before `server.listen()` (since the synchronous `events/subscribe` RPC was aborted by the crash), preventing orphaned pins or `429` quota lockups.
6. **Replay Cursor & `truncated`:**
   - If `params.cursor` is omitted: `targetBaseline = lastCommittedSeq`, `truncated = false`.
   - If `params.cursor` is in `[oldestAvailableSeq - 1, lastCommittedSeq]`: `targetBaseline = cursorSeq`, `truncated = false` (pinned during verification).
   - If `params.cursor < oldestAvailableSeq - 1`: `targetBaseline = lastCommittedSeq`, `truncated = true` (ChatGPT reconciles via read-only tools).
   - If `params.cursor > lastCommittedSeq` or invalid format: fail closed (`INVALID_CURSOR`) before persisting.

---

## 6. Section D — Exact Event Contract & Five Distinct Cursors

- **Catalog Pagination (`events/list` `cursor`/`nextCursor`):** Opaque pagination token for static event catalog (`modelcontextprotocol.io`). Unrelated to `seq`.
- **Event Delivery `cursor`:** `String(evt.seq)` inside `broker.event` webhook body (`developers.openai.com/plugins/build/mcp-events`).
- **Subscribe Replay `cursor`:** Optional client resume token in `events/subscribe`; parsed strictly as integer `seq` (fail closed if invalid/future; `truncated: true` if `< oldestAvailableSeq - 1`).
- **Broker `seq`:** Authoritative monotonic integer (`>= 1`) in `tasks.json`.
- **Broker W1 `lastDeliveredSeq`:** Highest contiguous `seq` confirmed by HTTP `2xx` in `subscriptions.json`.
- **Unresolved Details (`[UNRESOLVED]`):** Exact `ttlMs` upper bound enforced by ChatGPT client and whether `events/subscribe` accepts `previousSecret` overlap during rotation on OpenAI's receiver side.

---

## 7. Section E — Lifecycle, Governance & Identity Isolation

- **Explicit `events/unsubscribe`:** Sets `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `unsubscribedAt = nowIso` and returns `{}` idempotently—stopping outbound delivery immediately without misclassifying as `OFFLINE`/`72h` failure, without resolving `ownerAttention`, and without bypassing Owner `/unpin`.
- **Dual-Key Identity & Collision Guard:** Deterministic `mcpSubscriptionId` (`mcpsub-<16hex>` from `(principal, canonicalUrl, "broker.event", "{}")`) is stored alongside full `identityTuple` and mapped to immutable internal `sub-<regSeq>-<16hex>`. Digest match with differing `identityTuple` fails closed (`409 SUBSCRIPTION_IDENTITY_COLLISION`). Re-subscription after Owner `/unpin` creates a brand-new `sub-<newRegSeq>-<16hex>`.
- **Preserved Invariants (All 11 Verified Unchanged):** (1) W1 `lastDeliveredSeq` HTTP `2xx`-only; (2) Owner Attention pinning & atomic pruning; (3) Owner-authorized `/unpin`; (4) Immutable `sub-<regSeq>-<16hex>`; (5) 3-commit unpin journal (`utx-<16hex>`) & crash recovery; (6) Reserved Pull consumer IDs (`pet`, `orch`, `owner`); (7) Pet read-only permissions; (8) Worker-to-`orch` mapping; (9) SSRF validation of connected `socket.remoteAddress`; (10) Fail-closed missing/corrupt state handling; (11) Existing 6 stdio MCP tool names & schemas in `broker-mcp.js`.

---

## 8. Section F — Event Volume & Quota Analysis

- **Hard Limits (`store.js:32-37`):** `MAX_EVENTS = 500`, `MAX_EVENT_PAYLOAD_BYTES = 512 B`, `MAX_EVENT_FOUNDATION_BYTES = 512 KB` (`524,288 B`), `MAX_STATE_BYTES = 1 MB` (`1,048,576 B`).
- **Volume Characteristics:** A standard 4-step task lifecycle (`created -> approved -> started -> completed`) emits `4` events (`~1.6–2.4 KB` in `tasks.json`, `[ASSUMPTION]` based on ~400–600 B/event envelope). Every `broker.event` webhook is well below OpenAI's `256 KiB` cap.
- **Quota & Retry Pressure:** Under slow/unavailable callbacks (`MAX_RETRIES = 8`, `OFFLINE` up to `72h`), `PENDING_VERIFICATION` windows, or multiple simultaneous subscriptions, `getMinEntitledWatermark()` pins `tasks.json` at the lowest `lastDeliveredSeq`; if `512 KB` or `1 MB` is reached, Broker **fails closed with HTTP `429`** (never dropping pinned events).
- **Operational Safeguards (Preserving W1):** Enforce `VERIFICATION_TIMEOUT_MS` + startup purge for `PENDING_VERIFICATION`, cap max concurrent active subscriptions (e.g., `MAX_ACTIVE_SUBSCRIPTIONS = 10`), keep payloads `<= 512 B`, and require Owner `/unpin` on `EXPIRATION_PENDING` subscriptions.

---

## 9. Updated `EF-5.1`–`EF-5.3` Implementation Breakdown

| Task | Scope | Dependencies | Modules | Tests & Acceptance | Owner Gate |
| --- | --- | --- | --- | --- | --- |
| **`EF-5.1`** | Broker contract: `mcpSubscriptionId` + `identityTuple` collision check, `PENDING_VERIFICATION` + `{type:"verification",challenge}` + `-32015`, `refreshSubscription()`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `X-MCP-Subscription-Id`, `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in, `broker.event` formatter | `EF-4.4.1` + **Gate 1** | `store.js`, `webhook.js`, `broker.js`, `phase1.test.js` | Local mock tests only (challenge pass/fail/`-32015`, `PENDING_VERIFICATION` pin + startup purge, `truncated`, refresh, unsubscribe halt, collision fail-closed, full P1/EF regression) | **Gate 1:** Owner confirms eligibility & Section 10 decisions |
| **`EF-5.2`** | Standalone HTTP MCP `2026-07-28` Adapter (`broker.event` catalog, `events/list`, `events/subscribe`, `events/unsubscribe`, read-only tools); `broker-mcp.js` untouched | `EF-5.1` | New `src/mcp-http.js` + mock tests | Local mock MCP `2026-07-28` client E2E; `broker-mcp.js` 6 stdio tools unchanged | **Gate 2:** Owner approves adapter auth |
| **`EF-5.3`** | Secure MCP Tunnel (`tunnel-client`) & controlled ChatGPT Work-chat E2E | `EF-5.2` + Owner Tunnel | Runbook/docs only | Real Work chat subscribes, verifies challenge, receives `broker.event`, continues turn, unsubscribes/unpins | **Gate 3:** Owner provisions `tunnel_id` & `CONTROL_PLANE_API_KEY` |

---

## 10. Verdict & Decisions Requiring Owner Approval

**Verdict:** `READY WITH CONDITIONS` — Technical contract is complete and W1-sound for `EF-5.1` planning; **`EF-5.1` implementation is NOT authorized** until the Owner approves:
1. **Workspace Eligibility:** Confirm ChatGPT Business/Enterprise/Edu **Developer Mode**, **Secure MCP Tunnel**, and **Work-chat MCP Events (`2026-07-28`)** availability.
2. **Single-Stream `broker.event`:** Approve exposing one unfiltered `broker.event` stream carrying all 15 Broker `eventType`s in `data`.
3. **Activation Boundary (`PENDING_VERIFICATION`):** Approve persisting `PENDING_VERIFICATION` (`entitled: true` at `baselineSeq`, excluded from `getDeliverableSubscriptions()`) with `VERIFICATION_TIMEOUT_MS` + startup purge.
4. **Dual-Key Identity & Unsubscribe:** Approve `mcpSubscriptionId` + `identityTuple` collision guard and `events/unsubscribe` halting delivery (`'mcp_unsubscribed'`) while requiring Owner `/unpin` to tombstone.
5. **Explicit Authorization:** Authorize `EF-5.1` as a separate task.
