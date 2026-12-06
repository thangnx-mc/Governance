# TASK-EF-5.0.1 — MCP Events Integration Contract Gap Analysis

- **Version:** `1.1` (Revised per `TASK-EF-5.0.1.1`)
- **Date:** `2026-12-06`
- **Baseline Commit:** `e5a4a7d` (`main`)
- **Mode:** Documentation-Only Technical Contract & Gap Analysis (no source, config, tests, or runtime state modified)
- **Verdict:** `READY WITH CONDITIONS` (for Owner review/approval; **EF-5.1 is NOT authorized for implementation until Section 11 decisions and workspace eligibility are confirmed**)

## Revision History

| Version | Date | Task | Corrected Sections & Summary |
| --- | --- | --- | --- |
| `1.0` | `2026-12-05` | `TASK-EF-5.0.1` | Initial MCP Events integration contract gap analysis. |
| `1.1` | `2026-12-06` | `TASK-EF-5.0.1.1` | Corrected **Subscription Identity & Deterministic Refresh** (`mcpSubscriptionId` vs immutable Broker `sub-<regSeq>-<16hex>`); documented **Callback Verification Challenge** (`{ type: "verification", challenge }` + constant-time compare + activation gate); corrected **`events/unsubscribe`** idempotent contract preserving Owner Attention & `/unpin`; replaced invalid `lastDeliveredSeq` skip proposal with **`lastScannedSeq` + `pendingDeliverySeq`** preserving W1; clarified **MCP `cursor`/`nextCursor` vs replay vs `seq`**; updated **authoritative OpenAI references** (`2026-12-06`). |

---

## 1. Corrected Executive Summary

This revised contract defines the exact requirements for integrating Broker's Event Foundation (`e5a4a7d`: `store.js`, `webhook.js`, `broker.js`, `broker-mcp.js`) with **OpenAI MCP Events** (`2026-07-28`) and **Secure MCP Tunnel**.

Independent review of Revision `1.0` identified three critical contract corrections now resolved in Revision `1.1`:
1. **Deterministic MCP Identity vs Immutable Broker Incarnations:** OpenAI expects `events/subscribe` to be idempotent and return a **deterministic** subscription ID derived from `(principal, callbackUrl, eventName, canonicalArguments)`. Broker's random `sub-<regSeq>-<16hex>` cannot directly serve as that deterministic ID across unpin/re-subscribe cycles; therefore, the contract introduces a deterministic `mcpSubscriptionId` mapped cleanly to Broker's immutable `sub-<regSeq>-<16hex>`.
2. **Callback Verification Challenge Gate:** Before sending application events to `callbackUrl`, Broker/Adapter must execute OpenAI's signed single-use `{ type: "verification", challenge }` POST handshake, verify the echoed `challenge` in constant time, and gate activation on verification success.
3. **Preserving W1 `lastDeliveredSeq` Under Event Filtering:** Filtered-out events must **never** advance `lastDeliveredSeq` without an HTTP `2xx` response. Instead, a separate `lastScannedSeq` + `pendingDeliverySeq` design advances scan position past non-matching events while keeping W1 `lastDeliveredSeq` strictly an HTTP `2xx` transport watermark.

**Readiness Statement:** `EF-5.1` is **not** ready for immediate implementation until the Owner (a) verifies ChatGPT workspace eligibility for Work-chat MCP Events and Secure MCP Tunnel, and (b) approves the contract decisions in Section 11.

---

## 2. Authoritative OpenAI Documentation & Inspected Files (Accessed `2026-12-06`)

### Authoritative External References
| Source | URL / Reference | Access Date | Documented Behavior Supporting Claims |
| --- | --- | --- | --- |
| OpenAI Help Center — *Connectors in ChatGPT* | `https://help.openai.com/en/articles/11487775-connectors-in-chatgpt` | `2026-12-06` | Custom MCP connectors / Developer Mode on Business, Enterprise, and Edu workspaces over HTTPS/SSE/Streamable HTTP or Secure MCP Tunnel. |
| OpenAI Developer Docs — *MCP Events (Apps SDK / Plugins)* | `https://developers.openai.com` (MCP Events / Plugins guide; exact subpage path not surfaced by search redirect) | `2026-12-06` | MCP `2026-07-28` (`capabilities: { events: {} }`); `events/list` (`cursor`/`nextCursor`); idempotent `events/subscribe` with deterministic subscription ID (`principal`, `callbackUrl`, `name`, canonical `arguments`), `refreshBefore`, `whsec_` secret; signed `{ type: "verification", challenge }` POST + constant-time echo check; `events/unsubscribe` (`name`, `arguments`, `delivery` -> `{}`); webhook-only delivery (`<= 256 KiB`, 1 event/POST, Standard Webhooks HMAC-SHA256 + `X-MCP-Subscription-Id`). |
| OpenAI `tunnel-client` Repository & Docs | `https://github.com/openai/tunnel-client` (`docs/end-user-guide.md`, `docs/architecture.md`) | `2026-12-06` | Outbound-only HTTPS `443` `tunnel-client` polling `/v1/mcp/{tunnel_id}`; `CONTROL_PLANE_API_KEY` (Tunnels Read + Use) vs `OPENAI_ADMIN_KEY` (Tunnels Read + Manage); private testing only (not public plugin directory). |
| Model Context Protocol Specification | `https://modelcontextprotocol.io` | `2026-12-06` | Streamable HTTP client-dictated turns; servers cannot initiate unsolicited client turns without an active client subscription. |

### Inspected Local Files (Read-Only, `e5a4a7d`)
- `implementation/broker/src/broker.js` (`startBroker`, loopback `127.0.0.1:5761`, RBAC, `/subscriptions*`, `autoDispatchWebhooks`).
- `implementation/broker/src/store.js` (`registerSubscription`, `RESERVED_PULL_CONSUMER_IDS`, `recordSubscriptionDelivery`, `transitionSubscription`, `unpinSubscription`, `getMinEntitledWatermark`).
- `implementation/broker/src/webhook.js` (`createWebhookDispatcher`, `signWebhookPayload`, `postEvent`, `dispatchSubscription`, IPv4/IPv6 SSRF guard).
- `implementation/broker/src/broker-mcp.js` (`PROTOCOL_VERSION = '2025-06-18'`, 6 fixed stdio tools).

---

## 3. Subscription Identity and Refresh Contract

### Reconciling OpenAI Deterministic IDs with Broker Immutable Incarnations
- **`[FACT]` OpenAI Requirement (`developers.openai.com`):** `events/subscribe` must be idempotent and derive a **deterministic** subscription ID from `(authenticatedPrincipal, callbackUrl, eventName, canonicalJson(arguments))`, returning `{ subscriptionId, refreshBefore }`. Every subsequent webhook POST must carry that ID in `X-MCP-Subscription-Id`.
- **`[FACT]` Broker Invariant (`store.js`, `TASK-08.22.md` v2.0):** Broker's internal `subscriptionId` (`sub-<regSeq>-<16hex>`) is monotonic + random and **must never be reused** across unpinning/tombstoning.
- **Concrete Reconciliation Proposal:**
  1. **Two-Key Binding in `subscriptions.json`:**
     - `subscriptionId` (`sub-<regSeq>-<16hex>`): Immutable internal Broker incarnation key (used in `tombstones`, `unpinTransactions`, `ownerAttention.objectId`, and `subscription.*` events).
     - `mcpSubscriptionId` (`mcpsub-<16hex>`): Deterministic external MCP Events ID computed by the adapter/store as `SHA-256(principal + '\0' + callbackUrl + '\0' + eventName + '\0' + canonicalJson(arguments)).slice(0, 16)`. Returned to ChatGPT in `events/subscribe` and sent in `X-MCP-Subscription-Id` by `webhook.js`.
  2. **Idempotent `events/subscribe` & `refreshBefore` Renewal Lifecycle:**
     - **Active match (`mcpSubscriptionId` matches an `ACTIVE` / `OFFLINE` / `PENDING_VERIFICATION` Broker record):** Call `refreshSubscription(subId, { refreshBefore, secret })` **in place** on the existing `sub-<regSeq>-<16hex>` (without creating a duplicate record or `409 ACTIVE_SUBSCRIPTION_EXISTS`), returning the **same** `mcpSubscriptionId` and updated `refreshBefore`.
     - **Unpin in progress (`unpinTransactions` active for that `consumerId`):** Fail closed with `409 UNPIN_RECOVERY_IN_PROGRESS`.
     - **Prior incarnation tombstoned (`EXPIRED`/`INACTIVE`), fresh `events/subscribe` arrives:** Create a **new** internal `sub-<newRegSeq>-<16hex>` bound to the deterministic `mcpSubscriptionId`, leaving the prior incarnation's tombstone untouched. (Only one non-tombstoned incarnation per `mcpSubscriptionId` may exist at any time.)

---

## 4. Callback Verification Sequence

Per OpenAI MCP Events (`developers.openai.com`), the server **must** verify `callbackUrl` before activating event delivery:

```mermaid
sequenceDiagram
    participant C as ChatGPT (events/subscribe)
    participant A as HTTP MCP Adapter (127.0.0.1)
    participant B as Broker (store.js + webhook.js)
    participant CB as OpenAI callbackUrl (HTTPS 443)

    C->>A: events/subscribe (name, arguments, delivery{url, secret})
    A->>B: Create/Refresh sub (state=PENDING_VERIFICATION, not delivering)
    A->>B: Trigger callback verification
    B->>CB: POST callbackUrl (webhook-id, webhook-timestamp, webhook-signature, X-MCP-Subscription-Id)<br/>{"type":"verification","challenge":"<random>"}
    CB-->>B: 2xx {"challenge":"<random>"}
    B->>B: crypto.timingSafeEqual(echoed, expected)
    alt Verification Succeeds
        B->>B: Activate sub (state=ACTIVE, verifiedAt=now, cache bounded TTL)
        B-->>A: Active (mcpSubscriptionId, refreshBefore)
        A-->>C: 200 {subscriptionId: mcpSubscriptionId, refreshBefore}
    else Verification Fails (mismatch / non-2xx / timeout / SSRF)
        B->>B: Do NOT activate delivery (reject / fail closed)
        A-->>C: JSON-RPC Error (callback verification failed)
    end
```

- **Challenge Rules (`[FACT]`):** Single-use cryptographically random `challenge`; signed with Standard Webhooks HMAC-SHA256 using the subscription's `whsec_` secret (stored exclusively in `subscriptions.json`); includes `X-MCP-Subscription-Id`; constant-time comparison (`crypto.timingSafeEqual`); bounded verification cache so `refreshBefore` renewals do not trigger redundant challenges unless `callbackUrl` or `secret` changes.
- **Activation Gate:** Delivery loop (`getDeliverableSubscriptions()`) must **exclude** `PENDING_VERIFICATION` subscriptions until verification succeeds.

---

## 5. Unsubscribe Lifecycle Contract

- **`[FACT]` OpenAI `events/unsubscribe` Contract (`developers.openai.com`):** Client sends `events/unsubscribe` with `{ name, arguments, delivery: { mode: "webhook", url } }`. Server must stop sending events for that subscription, deactivate the webhook configuration **idempotently**, and return `{}`.
- **Proposed Mapping Preserving Broker Governance:**
  1. Look up the active subscription matching `(principal, name, canonicalArguments, delivery.url)` (or its `mcpSubscriptionId`).
  2. If already unsubscribed/tombstoned or not found: return `{}` idempotently without error.
  3. If active (`ACTIVE`, `OFFLINE`, or `PENDING_VERIFICATION`):
     - **Immediately halt outbound webhook delivery** (`deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`) and return `{}` to ChatGPT.
     - **Do NOT silently resolve `ownerAttention` and do NOT bypass Owner `/unpin`:** Transition `sub` to `EXPIRATION_PENDING` (emitting `subscription.expiration_pending` / `ownerAttention`), or keep `deliveryHalted = true` until Owner calls `POST /subscriptions/:id/unpin` to finalize the tombstone (`utx-<16hex>`).
     - **Result:** ChatGPT stops receiving events immediately and gets `{}` idempotently; Broker stops outbound POSTs immediately; Owner Attention and Owner-authorized unpinning remain 100% intact.

---

## 6. Filtered-Event Cursor & W1 Retention Design

- **Invariant Preserved:** `lastDeliveredSeq` **must only** advance on a valid HTTP `2xx` response. It remains strictly a transport retention watermark, never application ACK and never Owner Attention resolution.
- **Separate Scan-Cursor Design (`[PROPOSAL]`):**
  Add two persisted integer/nullable fields per subscription in `subscriptions.json`:
  - `lastScannedSeq`: integer (`baselineSeq <= lastScannedSeq <= lastCommittedSeq`), initialized to `baselineSeq`.
  - `pendingDeliverySeq`: integer or `null` (lowest `seq > lastDeliveredSeq` that matched `eventFilter` and has not yet received HTTP `2xx`).
- **Execution Rules:**
  1. **Scanning:** When `pendingDeliverySeq === null` and `lastScannedSeq < lastCommittedSeq`, inspect `seq = lastScannedSeq + 1`:
     - If `seq` **does not match** `eventFilter`: persist `lastScannedSeq = seq` (do **not** send a webhook and do **not** touch `lastDeliveredSeq`).
     - If `seq` **matches** `eventFilter`: persist `pendingDeliverySeq = seq`, `lastScannedSeq = seq`, and dispatch `seq`.
  2. **Delivery (`2xx`):** Atomically persist `lastDeliveredSeq = pendingDeliverySeq`, `pendingDeliverySeq = null` (never skipping any matching event).
  3. **Combined Retention Watermark (`getMinEntitledWatermark()`):**
     - For a pull consumer: `c.lastAckedSeq`.
     - For an entitled push subscription: if `s.pendingDeliverySeq !== null`, pin at `s.pendingDeliverySeq - 1`; otherwise pin at `s.lastScannedSeq ?? s.lastDeliveredSeq`.
     - **Why this is safe:** Non-matching events `<= lastScannedSeq` are proven unneeded for that subscription and can be pruned once all other entitled participants have passed them, while any matching undelivered event (`pendingDeliverySeq`) remains pinned until HTTP `2xx`!
  4. **Crash Recovery & Fail-Closed Validation:** `loadSubscriptions()` validates `baselineSeq <= lastDeliveredSeq <= lastScannedSeq <= lastCommittedSeq` and, when `pendingDeliverySeq !== null`, `lastDeliveredSeq < pendingDeliverySeq <= lastScannedSeq`. Any gap or corruption fails closed on startup. On restart, dispatch resumes from `pendingDeliverySeq` (if non-null) or scans from `lastScannedSeq + 1`. Multiple subscriptions maintain completely independent `lastDeliveredSeq`, `lastScannedSeq`, and `pendingDeliverySeq` values.

---

## 7. MCP Cursor & Replay Semantics

| Concept | Owner | Format / Semantics | Relationship to Broker `seq` |
| --- | --- | --- | --- |
| **`events/list` `cursor` / `nextCursor`** | MCP Adapter | Opaque pagination token for static event catalog (`events/list`). | **Unrelated** to Broker event `seq`. |
| **Delivered Event `cursor`** | MCP Adapter | Optional stream position token (`String(evt.seq)`) in transformed event payload (`[UNRESOLVED]` exact field name in `2026-07-28` webhook body). | Derived from `evt.seq`; monotonic per stream. |
| **`events/subscribe` Replay `cursor`** | ChatGPT Client | Optional resume cursor passed in `events/subscribe`. | Must map strictly to `seq`; if `< oldestAvailableSeq - 1`, fail closed (cursor expired) rather than skipping events. |
| **Broker `seq` & W1 `lastDeliveredSeq`** | Broker `store.js` | Authoritative monotonic integer (`>= 1`) & `2xx` transport watermark. | Authoritative source of truth. |

---

## 8. Updated End-to-End Sequence Diagram

```mermaid
sequenceDiagram
    participant CW as ChatGPT Web (Work Chat)
    participant OAI as OpenAI Tunnel + Callback Host
    participant TUN as tunnel-client (Outbound 443)
    participant MCP as HTTP MCP 2026-07-28 Adapter (127.0.0.1)
    participant BRK as Broker (store.js + webhook.js)

    CW->>OAI: User: "Watch Broker Owner Attention"
    OAI->>TUN: Forward events/subscribe (name, args, delivery{url, whsec_})
    TUN->>MCP: Proxy to 127.0.0.1 Adapter
    MCP->>MCP: Derive deterministic mcpSubscriptionId
    MCP->>BRK: Register/Refresh sub (PENDING_VERIFICATION)
    BRK->>OAI: POST callbackUrl {"type":"verification","challenge":"..."} (HMAC + X-MCP-Subscription-Id)
    OAI-->>BRK: 200 {"challenge":"..."} -> timingSafeEqual -> ACTIVE
    MCP-->>CW: {subscriptionId: mcpSubscriptionId, refreshBefore}

    Note over BRK: Event seq=N committed
    BRK->>BRK: Filter check -> non-match advances lastScannedSeq; match sets pendingDeliverySeq=N
    BRK->>OAI: Direct HTTPS 443 POST callbackUrl (HMAC + X-MCP-Subscription-Id)
    OAI-->>BRK: 200 OK -> lastDeliveredSeq=N, pendingDeliverySeq=null
    OAI->>CW: Resume subscribed Work chat turn
```

---

## 9. Updated Risks & Unresolved Questions

1. **`[UNRESOLVED]`** Exact OpenAI `2026-07-28` webhook JSON body schema (e.g. `{ eventId, name, timestamp, data, cursor }` vs wrapper envelope) and exact `events/subscribe` error code for failed challenge verification.
2. **`[UNRESOLVED]`** Owner's ChatGPT workspace eligibility for Business/Enterprise/Edu **Work-chat MCP Events (`2026-07-28`)** and **Secure MCP Tunnel**.
3. **`[UNRESOLVED]`** Exact billing treatment of ChatGPT Web Work-chat MCP Events turns vs Platform API org usage (`CONTROL_PLANE_API_KEY` has no separate tunnel bandwidth fee documented, but org billing should be confirmed).
4. **`[RISK]`** Unbounded `events/list` exposure could cause noisy Work-chat wakeups if high-frequency internal Broker events are not filtered out.

---

## 10. Revised `EF-5.1+` Implementation Breakdown

| Task | Scope | Dependencies | Affected Modules | Acceptance Criteria & Tests | Owner Gate |
| --- | --- | --- | --- | --- | --- |
| **`EF-5.1`** | Broker contract updates: `mcpSubscriptionId`, `refreshBefore` (`refreshSubscription`), `PENDING_VERIFICATION` + challenge handshake (`{type:"verification",challenge}` + `timingSafeEqual`), `X-MCP-Subscription-Id`, `lastScannedSeq` + `pendingDeliverySeq` filter cursor, `events/unsubscribe` halt mapping, `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in | `EF-4.4.1` + **Gate 1** | `store.js`, `webhook.js`, `broker.js`, `phase1.test.js` | Mock tests for deterministic ID/refresh, challenge pass/fail, `lastScannedSeq` vs W1 `lastDeliveredSeq`, `X-MCP-Subscription-Id`, full P1/EF regression | **Gate 1 (Required before coding):** Owner confirms ChatGPT eligibility + approves Section 11 decisions |
| **`EF-5.2`** | Standalone HTTP MCP `2026-07-28` Adapter (`events/list`, `events/subscribe`, `events/unsubscribe`, read-only Broker tools) | `EF-5.1` | New `src/mcp-http.js` + mock tests | Local mock MCP Events client E2E; `broker-mcp.js` (6 stdio tools) unchanged | **Gate 2:** Owner approves adapter auth & `events/list` catalog |
| **`EF-5.3`** | Secure MCP Tunnel (`tunnel-client`) & controlled Work-chat E2E verification | `EF-5.2` + Owner Tunnel setup | Docs / runbook only | Real Work chat subscribes, verifies challenge, receives signed event, continues turn, unsubscribes/unpins cleanly | **Gate 3:** Owner provisions `tunnel_id` & `CONTROL_PLANE_API_KEY` |

---

## 11. Decisions Requiring Owner Approval (Gate for `EF-5.1`)

1. **Workspace Eligibility:** Confirm whether the target ChatGPT account has **Work-chat MCP Events (`2026-07-28`)** and **Secure MCP Tunnel** enabled (or select pull-only fallback Option B from `TASK-EF-5.0.md`).
2. **Dual-Key Identity Mapping:** Approve storing deterministic `mcpSubscriptionId` (`mcpsub-<16hex>`) alongside immutable internal `sub-<regSeq>-<16hex>` and allowing in-place `refreshSubscription()` for `refreshBefore` renewals.
3. **Callback Verification Activation Gate:** Approve `PENDING_VERIFICATION -> ACTIVE` gating so unverified subscriptions never enter the delivery loop or pin `tasks.json`.
4. **Unsubscribe Governance:** Approve `events/unsubscribe` immediately halting outbound delivery (`deliveryHalted = true`, returning `{}` idempotently) while transitioning to `EXPIRATION_PENDING` so Owner Attention and `/unpin` remain mandatory.
5. **Filtered-Event Scan Cursor:** Approve `lastScannedSeq` + `pendingDeliverySeq` (leaving W1 `lastDeliveredSeq` strictly HTTP-`2xx`-only) or defer filtered subscriptions to a later task.
6. **Event Catalog Scope:** Approve exposing only `ownerAttention`-relevant and terminal task events in `events/list`.
