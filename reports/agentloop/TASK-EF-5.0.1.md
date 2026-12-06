# TASK-EF-5.0.1 — MCP Events Integration Contract Gap Analysis

- **Version:** `1.2` (Finalized per `TASK-EF-5.0.1.2`)
- **Date:** `2026-12-06`
- **Baseline Commit:** `a5d3ca2` (`main`)
- **Mode:** Documentation-Only Contract Finalization (no source, config, tests, or runtime state modified)
- **Verdict:** `READY WITH CONDITIONS` (Contract finalized for Owner review; **EF-5.1 is NOT authorized for implementation until Section 11 Owner approvals and workspace eligibility are confirmed**)

## Revision History

| Version | Date | Task | Summary of Changes |
| --- | --- | --- | --- |
| `1.0` | `2026-12-05` | `TASK-EF-5.0.1` | Initial MCP Events integration contract gap analysis. |
| `1.1` | `2026-12-06` | `TASK-EF-5.0.1.1` | Added deterministic external identity mapping, callback verification challenge, `events/unsubscribe`, and `cursor` analysis. |
| `1.2` | `2026-12-06` | `TASK-EF-5.0.1.2` | **Removed `lastScannedSeq` pruning proposal** and deferred filtered subscriptions to preserve W1 `lastDeliveredSeq` strictly; finalized `ttlMs`, `refreshBefore` (server-issued response field), `truncated`, and `-32015 CallbackEndpointError` challenge contract; separated explicit `events/unsubscribe` from `72h`/`OFFLINE` expiration; added explicit canonical-tuple collision detection for `mcpsub-<16hex>`; confirmed all 11 Broker invariants remain untouched. |

---

## 1. Corrected Executive Summary

This finalized contract defines the integration boundary between the Broker Event Foundation (`implementation/broker/` at `e5a4a7d`) and **OpenAI MCP Events (`2026-07-28`) + Secure MCP Tunnel**, without weakening any approved Broker governance or retention invariant.

Key architectural decisions in Revision `1.2`:
1. **Strict W1 Preservation (Unfiltered Initial Contract):** `lastDeliveredSeq` advances **only** on valid HTTP `2xx` delivery. Filtered subscriptions (`lastScannedSeq` pruning) are **explicitly deferred** so no scan cursor can advance the effective retention watermark beyond `lastDeliveredSeq`. `EF-5.1`–`EF-5.2` will use an **unfiltered subscription** delivering every emitted Broker event sequentially (`seq = lastDeliveredSeq + 1`).
2. **Dual-Key Subscription Identity:** Deterministic external `mcpSubscriptionId` (computed from `(principal, canonicalUrl, eventName, canonicalArgs)` with explicit full-tuple collision verification) is mapped to Broker's immutable internal `sub-<regSeq>-<16hex>` incarnation ID.
3. **Authoritative Callback Verification (`-32015`):** `events/subscribe` gates activation (`PENDING_VERIFICATION -> ACTIVE`) on a signed `{ type: "verification", challenge }` POST, constant-time `timingSafeEqual` echo verification, and SSRF socket-IP validation, returning JSON-RPC `-32015` (`CallbackEndpointError`) on failure.
4. **Separated Unsubscribe vs Expiration:** Explicit `events/unsubscribe` halts outbound delivery immediately (`deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`) and returns `{}` idempotently—never misclassified as a `72h` delivery failure/`OFFLINE`, never resolving `ownerAttention`, and never bypassing Owner-authorized `/unpin`.

---

## 2. Authoritative Sources (Accessed `2026-12-06`)

| Source Title | URL | Access Date | Supported Claims & Normative vs Recommendation |
| --- | --- | --- | --- |
| **OpenAI Help Center — Connectors in ChatGPT** | `https://help.openai.com/en/articles/11487775-connectors-in-chatgpt` | `2026-12-06` | **Normative/Product:** Custom MCP connectors & Developer Mode available on ChatGPT Business, Enterprise, and Edu workspaces over HTTPS/SSE/Streamable HTTP or Secure MCP Tunnel. |
| **OpenAI Developer Docs — MCP Events (`2026-07-28`)** | `https://developers.openai.com` *(Search grounding surfaced the MCP Events / Plugins docs under `developers.openai.com`; exact subpage slug not directly resolvable without browser fetch)* | `2026-12-06` | **Normative:** MCP `2026-07-28`, `capabilities: { events: {} }`, `events/list`, `events/subscribe` (`ttlMs`, `refreshBefore`, `truncated`, optional `cursor`, `whsec_`), deterministic ID, `-32015 CallbackEndpointError` (`challenge_failed`, `timeout`, `bad_status`), `{ type: "verification", challenge }`, `events/unsubscribe` -> `{}`, `X-MCP-Subscription-Id`, Standard Webhooks HMAC-SHA256, `<= 256 KiB`, 1 event/POST. |
| **OpenAI `tunnel-client` Repository (`openai/tunnel-client`)** | `https://github.com/openai/tunnel-client` (`docs/end-user-guide.md`, `docs/architecture.md`) | `2026-12-06` | **Normative/Architecture:** Outbound-only HTTPS `443` `tunnel-client` polling `/v1/mcp/{tunnel_id}`; `CONTROL_PLANE_API_KEY` (Tunnels Read + Use) vs `OPENAI_ADMIN_KEY` (Tunnels Read + Manage); private/workspace use only (not public plugin directory). |
| **Model Context Protocol Specification — Pagination & Streamable HTTP** | `https://modelcontextprotocol.io/specification` | `2026-12-06` | **Normative:** Streamable HTTP (`POST /mcp`), client-dictated turns (no unsolicited server-initiated client turns), opaque `cursor`/`nextCursor` list pagination. |

*Limitation:* Account-specific ChatGPT workspace eligibility, billing treatment of Work-chat turns, and exact subpage anchor slugs on `developers.openai.com` remain `[UNRESOLVED]` until verified in the Owner's workspace.

---

## 3. Section A — Preserve W1 Retention Invariant (Filtered Subscriptions Deferred)

- **Immutable W1 Contract:** `lastDeliveredSeq` (`subscriptions.json`) advances **only** after a valid HTTP `2xx` response for `seq = lastDeliveredSeq + 1`. It is a transport retention watermark only—never application ACK, never Owner Attention resolution, and never permission to skip undelivered events.
- **Rejection of `lastScannedSeq` Pruning:** Revision `1.1`'s `lastScannedSeq` proposal is **removed**. `getMinEntitledWatermark()` (`store.js:327-344`) continues to use `s.lastDeliveredSeq` exclusively for all `ENTITLED_STATES` (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`).
- **Why Filtered Subscriptions Are Deferred:** Under strict W1, if a subscription skips non-matching events without HTTP `2xx`, either `lastDeliveredSeq` lags behind (pinning `tasks.json` until `512 KB`/`429` quota exhaustion) or advancing a scan watermark past undelivered events violates W1. Therefore, **filtered subscriptions are explicitly deferred** to a future specification task.
- **Safe Initial Contract (`EF-5.1`–`EF-5.2`):** Register an **unfiltered subscription** (delivering every committed Broker event sequentially from `baselineSeq + 1`). Because Broker events have `<= 512 B` payloads and `MAX_EVENTS = 500` / `512 KB` sub-cap, every event fits well under OpenAI's `256 KiB` webhook limit. High-frequency noise (e.g., excessive `/pause` toggles) can be minimized operationally or addressed in a future task with a separate filtered stream.

---

## 4. Section B — Refresh, Renewal & `events/subscribe` Contract

- **Request (`events/subscribe`):** Client supplies `name`, `arguments`, `delivery: { mode: "webhook", url, secret }` (`whsec_...`), optional `ttlMs` (desired lifetime in ms, or `null`), and optional replay `cursor`.
- **Response:** Server returns `{ subscriptionId, refreshBefore, truncated }` (`refreshBefore` is an **authoritative server-computed ISO-8601 timestamp or `null`**, **not** a client renewal input; `truncated` is a boolean indicating whether requested replay history was outside retention).
- **Renewal & Secret Rotation:**
  - When ChatGPT re-issues `events/subscribe` before `refreshBefore` with the same `(principal, canonicalUrl, name, canonicalArgs)`:
    - If an active (`ACTIVE` / `OFFLINE` / `PENDING_VERIFICATION`) incarnation exists: update `refreshBefore` (computed from `ttlMs` bounded by Broker policy) **in place** on the existing `sub-<regSeq>-<16hex>` via `refreshSubscription()`.
    - **Secret Rotation Overlap:** If `delivery.secret` (`whsec_...`) changes on refresh, store `previousSecret` alongside `secret` for a bounded overlap window (or complete callback verification with the new secret before replacing `secret`) so in-flight retries do not fail HMAC verification during rotation.
  - **Expired / Tombstoned / Unpin Recovery Behavior:**
    - If `unpinTransactions` is active for that `consumerId`: fail closed with `409 UNPIN_RECOVERY_IN_PROGRESS`.
    - If the prior `sub-<regSeq>-<16hex>` was tombstoned (`EXPIRED`/`INACTIVE`) or explicitly unsubscribed and later unpinned: create a **brand-new** internal incarnation `sub-<newRegSeq>-<16hex>` (never reusing the tombstoned ID) bound to the deterministic `mcpSubscriptionId`.
- **Replay & `truncated`:** If `params.cursor` is omitted or equals current `lastDeliveredSeq`, start/continue cleanly (`truncated: false`). If `params.cursor` is `< oldestAvailableSeq - 1` (outside retained `tasks.json` window), `[UNRESOLVED]` whether OpenAI expects `truncated: true` from `baselineSeq = lastCommittedSeq` or an error; **fail-closed recommendation:** set `baselineSeq = lastCommittedSeq` and return `truncated: true` so ChatGPT reconciles state via read-only tools without assuming skipped events were delivered.

---

## 5. Section C — Callback Verification Contract

- **Request:** Before activating delivery, Broker sends `HTTP POST` to `callbackUrl` with:
  - Headers: `webhook-id` (unique per challenge), `webhook-timestamp` (Unix seconds), `webhook-signature` (`v1,<base64_hmac_sha256>` using the subscription's `whsec_` secret), and `X-MCP-Subscription-Id` (`mcpSubscriptionId`).
  - Body: `{"type": "verification", "challenge": "<single-use-random-csprng-token>"}`.
- **Expected Response & Verification:** HTTP `2xx` JSON `{"challenge": "<same-token>"}`, verified in constant time via `crypto.timingSafeEqual`.
- **Failure Handling:** On timeout, non-`2xx`, SSRF/redirect block, or challenge mismatch, **do not activate delivery** (`PENDING_VERIFICATION` must never enter `getDeliverableSubscriptions()` or pin `tasks.json`), and return JSON-RPC **`-32015` (`CallbackEndpointError`)** with `data: { reason: "challenge_failed" | "timeout" | "bad_status" }`.
- **SSRF & Secret Storage:** `webhook.js` validates HTTPS, pins DNS, checks actual `socket.remoteAddress` on `'connect'` before sending challenge bytes, and stores `whsec_` exclusively in `subscriptions.json`. Verification success may be cached for a bounded TTL so `refreshBefore` renewals without URL/secret changes do not re-challenge unnecessarily.

---

## 6. Section D — Event Payload & Cursor Semantics

- **MCP Event Payload:** `{ eventId, name, timestamp, data, cursor }` (exact field types: `eventId: string`, `name: string`, `timestamp: ISO-8601 string`, `data: object`, `cursor: string`; exact outer wrapper envelope `[UNRESOLVED]` against live `2026-07-28` schema—adapter must verify against live Work-chat test in `EF-5.3`).
- **Five Distinct Cursors (Never Interchangeable):**
  1. `events/list` `cursor` / `nextCursor`: Opaque pagination token for static event catalog (`modelcontextprotocol.io`).
  2. Event delivery `cursor`: Monotonic stream position string (`String(evt.seq)`).
  3. `events/subscribe` replay `cursor`: Optional client resume position.
  4. Broker `seq`: Authoritative monotonic integer (`>= 1`) in `tasks.json`.
  5. Broker W1 `lastDeliveredSeq`: Highest contiguous `seq` confirmed by HTTP `2xx` in `subscriptions.json`.
- **Replay Rules:**
  - Cursor in retained range (`>= oldestAvailableSeq - 1`): deliver from `seq + 1` sequentially.
  - Cursor older than retained range (`< oldestAvailableSeq - 1`): return `truncated: true` (or fail closed if strict replay requested).
  - Cursor ahead of `lastCommittedSeq`: fail closed (`INVALID_CURSOR`)—never fabricate future sequences.
  - Pending retry or restart: resume from `lastDeliveredSeq + 1` with identical `webhook-id = evt.eventId` (at-least-once).

---

## 7. Section E — Separate Explicit Unsubscribe from Expiration

| Lifecycle Event | Broker State / Marker | Outbound Delivery | `ownerAttention` & `/unpin` |
| --- | --- | --- | --- |
| **1. Explicit `events/unsubscribe`** | Set `deliveryHalted = true`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `unsubscribedAt = nowIso` (kept separate from `OFFLINE` `72h` timer!) | **Immediately halted**; returns `{}` idempotently | **Unchanged**—never resolves `ownerAttention` and never bypasses Owner `/unpin` |
| **2. Delivery failure (`429`/`5xx`/timeout)** | `OFFLINE` (`offlineSince` set, `72h` timer active) | Bounded probes (`offlineProbeIntervalMs`) | Transitions to `EXPIRATION_PENDING` after `72h` |
| **3. TTL (`refreshBefore`) expiration** | `deliveryHalted = true`, `deliveryHaltedReason = 'ttl_expired'` (or `EXPIRATION_PENDING`) | **Halted** | Owner `/unpin` required to tombstone |
| **4. Owner-authorized `/unpin`** | `POST /subscriptions/:id/unpin` -> `EXPIRED`/`INACTIVE` + tombstone (`utx-<16hex>`) | Permanently stopped | Resolves `tx.attentionId` atomically via Commit 2 |
| **5. Active `unpinTransactions` recovery** | `TOMBSTONE_COMMITTED` -> `ATTENTION_RESOLVED` -> `CONSUMERS_COMMITTED` | Halted; pruning halted | `409 UNPIN_RECOVERY_IN_PROGRESS` blocks re-sub for same `consumerId` |

Re-subscription after unsubscribe + Owner `/unpin` creates a brand-new `sub-<newRegSeq>-<16hex>` without reusing the tombstoned ID.

---

## 8. Section F — Subscription Identity & Collision Safety

- **External `mcpSubscriptionId` (`mcpsub-<16hex>`):** Opaque digest of `(authenticatedPrincipal, canonicalCallbackUrl, eventName, canonicalJson(arguments))`.
  - **Principal Isolation:** Authenticated caller principal is always part of the key; one principal can never refresh or collide with another principal's subscription.
  - **URL & Argument Canonicalization:** Lowercase scheme/host, default ports stripped, sorted JSON keys (`canonicalJson(arguments)`).
  - **Explicit Collision Detection:** A 16-hex truncated digest is **not** collision-proof. Broker/Adapter must persist the full `identityTuple` alongside `mcpSubscriptionId` and verify exact tuple equality on lookup—any digest match with a differing `identityTuple` **fails closed** (`409 SUBSCRIPTION_IDENTITY_COLLISION`).
- **Internal `subscriptionId` (`sub-<regSeq>-<16hex>`):** Immutable per Broker incarnation, never reused after tombstoning.

---

## 9. Preserved Governance & Security Invariants

This contract leaves all 11 existing Broker invariants completely unchanged:
1. W1 `lastDeliveredSeq` (HTTP `2xx` only).
2. Owner Attention pinning & atomic pruning.
3. Owner-authorized `/unpin` (`EXPIRATION_PENDING -> EXPIRED/INACTIVE`).
4. Immutable `sub-<regSeq>-<16hex>` incarnation IDs.
5. 3-commit unpin journal (`utx-<16hex>`) & crash recovery.
6. Reserved Pull consumer IDs (`pet`, `orch`, `owner` blocked in `registerSubscription`).
7. Pet read-only permissions.
8. Worker-to-`orch` role mapping (`ROLE_TO_CONSUMER_ID`).
9. SSRF validation of actual connected `socket.remoteAddress`.
10. Fail-closed startup on missing/corrupt authoritative state.
11. Existing 6 stdio MCP tool names & schemas in `broker-mcp.js`.

---

## 10. Revised Implementation Breakdown (`EF-5.1`–`EF-5.3`)

*Note: Transport connectivity (Secure MCP Tunnel), outbound event delivery (`webhook.js`), and ChatGPT Work-chat turn continuation (`events/subscribe`) are three separate capabilities; tunnel connectivity alone never implies unsolicited ChatGPT turn creation.*

| Task | Scope | Dependencies | Modules | Tests & Acceptance | Owner Gate |
| --- | --- | --- | --- | --- | --- |
| **`EF-5.1`** | Broker contract extensions: `mcpSubscriptionId` + `identityTuple` collision check, `PENDING_VERIFICATION` + `-32015` challenge handshake, `refreshSubscription()`, `deliveryHaltedReason = 'mcp_unsubscribed'`, `X-MCP-Subscription-Id`, `BROKER_AUTO_DISPATCH_WEBHOOKS` opt-in (unfiltered stream) | `EF-4.4.1` + **Gate 1** | `store.js`, `webhook.js`, `broker.js`, `phase1.test.js` | Local mock tests only (challenge pass/fail/`-32015`, refresh, unsubscribe halt, collision fail-closed, full P1/EF regression) | **Gate 1:** Owner confirms workspace eligibility & Section 11 decisions |
| **`EF-5.2`** | Standalone HTTP MCP `2026-07-28` Adapter (`events/list`, `events/subscribe`, `events/unsubscribe`, read-only tools); `broker-mcp.js` untouched | `EF-5.1` | New `src/mcp-http.js` + mock tests | Local mock MCP `2026-07-28` client E2E; `broker-mcp.js` 6 stdio tools unchanged | **Gate 2:** Owner approves adapter auth & `events/list` catalog |
| **`EF-5.3`** | Secure MCP Tunnel (`tunnel-client`) & controlled ChatGPT Work-chat E2E | `EF-5.2` + Owner Tunnel | Runbook/docs only | Real Work chat subscribes, verifies challenge, receives signed event, continues turn, unsubscribes/unpins | **Gate 3:** Owner provisions `tunnel_id` & `CONTROL_PLANE_API_KEY` |

---

## 11. Verdict & Decisions Requiring Owner Approval

**Verdict:** `READY WITH CONDITIONS` — Contract is finalized for Owner review; **`EF-5.1` implementation is NOT authorized** until the Owner approves:
1. **Workspace Eligibility:** Confirm ChatGPT Business/Enterprise/Edu **Developer Mode**, **Secure MCP Tunnel**, and **Work-chat MCP Events (`2026-07-28`)** availability (or select pull-only fallback).
2. **Unfiltered Initial Stream:** Approve deferring filtered subscriptions (`EF-5.1` delivers all committed Broker events sequentially under strict W1).
3. **Dual-Key Identity & Collision Guard:** Approve `mcpSubscriptionId` + full `identityTuple` collision check mapped to immutable `sub-<regSeq>-<16hex>`.
4. **Callback Verification Gate:** Approve `PENDING_VERIFICATION -> ACTIVE` gating with `-32015 CallbackEndpointError` on failure.
5. **Unsubscribe Semantics:** Approve `events/unsubscribe` setting `deliveryHalted = true` (`'mcp_unsubscribed'`) + `{}` idempotent response while requiring Owner `/unpin` to tombstone.
6. **Authorize `EF-5.1`** explicitly as a separate task.
