# TASK-EF-4.0 — Event Foundation Architecture Readiness Audit

- **Date:** 2026-12-04
- **Audit Scope:** Read-only architecture readiness evaluation of proposed EF-4 against `TASK-08.22.md` (`v2.0`), `TASK-08.23.md`, `TASK-EF-1`–`EF-3.4`, `implementation/broker/`, and `C:\PROJECT\broker-test`.
- **Governance Baseline:** `e5933ffef0ddf864db9a0ff0a73c6caef25926c8` (`TASK-EF-3.4`)

---

## 1. Executive Verdict

**READY WITH CONDITIONS**

The completed `EF-1`–`EF-3.4` implementation provides a clean, verified foundation for `EF-4` (`subscriptions.json`, immutable `subscriptionId` incarnations, Owner-authorized unpinning with crash-safe recovery, and outbound webhook delivery). Implementation may proceed in the `EF-4.1` -> `EF-4.2` -> `EF-4.3` -> `EF-4.4` sequence **conditioned on** resolving the specification/boundary items in Sections 4 and 7 (notably scoping `EF-4.3` to an isolated local mock-receiver-tested dispatcher without tunnels or ChatGPT Web, and keeping `whsec_` secrets out of logs/events/snapshots).

---

## 2. Verified Current Architecture & Source References

- **Source Correspondence [FACT]:** SHA-256 verification confirmed byte-for-byte identity between `C:\PROJECT\broker-test` and `implementation/broker/` across `README.md`, `src/broker.js`, `src/broker-mcp.js`, `src/store.js`, and `test/phase1.test.js`.
- **Auth & Role Isolation (`src/broker.js:10-14, 77-136, 196-214`) [FACT]:** Explicit `BROKER_OWNER_TOKEN` and `BROKER_API_TOKEN` required at startup; optional distinct `BROKER_PET_TOKEN`; `ROLE_TO_CONSUMER_ID` binds `pet -> 'pet'`, `worker -> 'orch'`, `owner -> 'owner'`; `400` on malformed URI / non-object JSON.
- **v2 Envelope, Owner Attention & Quota (`src/store.js:51-370`) [FACT]:** `tasks.json` v2 (`schemaVersion: 2`, `lastCommittedSeq`, `oldestAvailableSeq`, `tasks`, `events`, `ownerAttention`), strict `validateEvent` + `validateAttentionConsistency`, `512 KB` Event Foundation sub-cap (`computeEventFoundationBytes` already includes `subscriptions.json` file size), `1 MB` `state/` peak `.tmp` quota, and prefix-only pruning (`pruneEventsAndAttention`).
- **Consumers, Contiguous ACK & Resync (`src/store.js:1045-1170`) [FACT]:** `consumers.json` atomic `.tmp` + `renameSync`, strict `ackSeq === prev + 1`, `getMinEntitledAckedSeq()`, `CURSOR_EXPIRED` + `lastIssuedSnapshotSeq`-bound `resyncConsumer()`, and Owner-only `ackFailure`.

---

## 3. Compatibility Findings Against Event Foundation v2.0

| EF-4 Area | Status | Assessment |
| :--- | :--- | :--- |
| **1. Subscription Lifecycle** | **Compatible with Changes** | Immutable `sub-<regSeq>-<16hex>` IDs, `ACTIVE`/`OFFLINE`/`EXPIRATION_PENDING`/`INACTIVE`/`EXPIRED`/`RE_REGISTERED` states, and `409 UNPIN_RECOVERY_IN_PROGRESS` fit cleanly into `subscriptions.json` alongside `consumers.json`. |
| **2. Unpin Transaction & Recovery** | **Compatible with Changes** | `loadAndRecover()` (`src/store.js:451-575`) runs synchronously before `server.listen()`, making startup forward-recovery of `unpinTransactions` (`utx-<16hex>`) deterministic. Requires adding `resolutionTxId` to `ownerAttention` and `.subscriptions.*.tmp` cleanup. |
| **3. Event Delivery** | **Compatible with Conditions** | At-least-once outbound webhook delivery (Standard Webhooks HMAC-SHA256, `MAX_RETRIES = 8` -> `OFFLINE`, `410 Gone` -> `EXPIRATION_PENDING`, `72h` -> `EXPIRATION_PENDING`) can be built as a bounded dispatcher in Broker, **but** ChatGPT Work-chat MCP Events and Secure MCP Tunnel remain **UNVERIFIED / OUT OF SCOPE** for EF-4. |
| **4. Security & Resource Constraints** | **Compatible with Changes** | Existing `1 MB` peak + `512 KB` sub-cap + `requireRoles('owner')` patterns directly support Owner-only unpinning, SSRF URL/IP validation, and `429` fail-closed behavior. |

---

## 4. Missing Specifications & Architectural Risks

1. **Combined Pinning Watermark (`consumers.json` + `subscriptions.json`) [FACT]:** `getMinEntitledAckedSeq()` (`src/store.js:271-281`) currently inspects only `consumers.json`. EF-4 must explicitly include entitled `subscriptions.json` records (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`) using each subscription's `lastDeliveredSeq` (or linked cursor) so neither Pet/orch nor an active subscription can have its unacknowledged events pruned.
2. **Startup Recovery for `subscriptions.json` [FACT]:** `cleanupOrphanTmps()` (`src/store.js:434`) only cleans `.(tasks|consumers).*.tmp`. EF-4 must add `.subscriptions.*.tmp` cleanup and fail-closed `loadSubscriptions()` validation (including cross-checking `unpinTransactions` before allowing pruning/dispatch).
3. **Secret Isolation for `whsec_...` [RECOMMENDATION]:** Webhook signing secrets (`whsec_...`) must be stored only in `subscriptions.json` (excluded from `tasks.json`, `logs/`, `GET /tasks`, `GET /events`, and tombstones) and counted inside the `512 KB` Event Foundation sub-cap.
4. **Delivery Progress vs Consumer ACK [FACT]:** Per `TASK-08.22` v2.0, webhook HTTP `2xx` updates `lastDeliveredSeq` only (not an application-level processing ACK). A subscription's `lastDeliveredSeq` must never advance `pet` or `orch` cursors.
5. **Scope Boundary for `EF-4.3` [RECOMMENDATION]:** `EF-4.3` must test outbound delivery against a local mock HTTP/HTTPS test receiver only — without adding Streamable HTTP MCP, Secure MCP Tunnel, or ChatGPT Web integration.

---

## 5. Recommended Task Decomposition & Dependency Order

The proposed 4-task breakdown is **APPROPRIATE** and has clean, non-overlapping boundaries:

1. **`EF-4.1` — Subscription Lifecycle** (Depends on: `EF-3.4`)
   - *Scope:* `subscriptions.json` store, immutable `sub-<regSeq>-<16hex>` IDs, `ACTIVE`/`OFFLINE`/`EXPIRATION_PENDING`/`RE_REGISTERED` states, `.subscriptions.*.tmp` cleanup, fail-closed `loadSubscriptions()`, combined `getMinEntitledAckedSeq()`, Owner-only registration/list/status routes, snapshot baseline on registration, `409 UNPIN_RECOVERY_IN_PROGRESS` guard.
   - *Files:* `src/store.js`, `src/broker.js`, `test/phase1.test.js`, `implementation/broker/`.
   - *Exclusions:* Unpin transactions, tombstones, outbound HTTP webhook delivery, tunnels, ChatGPT Web.
2. **`EF-4.2` — Unpin Transaction & Recovery** (Depends on: `EF-4.1`)
   - *Scope:* Owner-only unpin endpoint (`EXPIRATION_PENDING -> INACTIVE/EXPIRED`), `unpinTransactions` (`utx-<16hex>` + collision check), permanent `tombstones` in `subscriptions.json`, `ownerAttention.resolutionTxId`, idempotent Commit 2 (`subscription.unpinned` via `correlationId`), all 11 crash-recovery cases via `persistHook`.
   - *Files:* `src/store.js`, `src/broker.js`, `test/phase1.test.js`, `implementation/broker/`.
   - *Exclusions:* Outbound HTTP webhook network I/O, tunnels, ChatGPT Web.
3. **`EF-4.3` — Event Delivery** (Depends on: `EF-4.1`, `EF-4.2`)
   - *Scope:* Outbound webhook dispatcher (`${webhook-id}.${webhook-timestamp}.${body}` Standard Webhooks HMAC-SHA256), SSRF guard (HTTPS-only or test-injected loopback mock flag, private-IP/DNS-rebinding block, no redirects), bounded exponential-backoff retries (`MAX_RETRIES = 8` -> `OFFLINE`), `410 Gone` -> `EXPIRATION_PENDING`, `72h` offline check -> `EXPIRATION_PENDING` + `subscription.expiration_pending` Owner-attention event.
   - *Files:* `src/store.js`, `src/broker.js` (or `src/dispatcher.js`), `test/phase1.test.js`, `implementation/broker/`.
   - *Exclusions:* Secure MCP Tunnel (`tunnel-client`), Streamable HTTP MCP, ChatGPT Web, AgentLoop, Pet UI.
4. **`EF-4.4` — Security and Failure Audit** (Depends on: `EF-4.1`–`EF-4.3`)
   - *Scope:* Independent read-only security, SSRF, quota (`512 KB` / `1 MB` peak), 11-case crash-recovery, and full regression audit (`P1-01`–`P1-13` + `EF-1`–`EF-4.3`).
   - *Files:* Audit report only (`reports/agentloop/TASK-EF-4.4.md`).

---

## 6. Concrete Acceptance Criteria per Proposed Task

- **`EF-4.1`:** Immutable `sub-<regSeq>-<16hex>` never reused; stale/unknown `subscriptionId` rejected (`404`/`410`); `403` for Worker/Pet on Owner subscription routes; new registration gets `snapshotSeq` baseline; corrupt/missing-on-non-empty `subscriptions.json` fails closed; `512 KB` / `1 MB` peak enforced; all `P1` + `EF-1`–`EF-3.4` + `EF-4.1` tests pass.
- **`EF-4.2`:** All 11 crash-recovery cases pass deterministically via `persistHook`; Commit 2 replay never increments `lastCommittedSeq` twice or emits duplicate `subscription.unpinned`; duplicate Owner requests return `200 duplicate: true`; unpinning one subscription never affects `pet` or `orch` pins; `429` fail-closed on quota exhaustion.
- **`EF-4.3`:** Valid Standard Webhooks signatures verified by local mock receiver; SSRF private-IP/redirect attempts blocked; `MAX_RETRIES = 8` -> `OFFLINE` (still pinning); `410 Gone` -> `EXPIRATION_PENDING` (never auto-unpins); `72h` offline -> `EXPIRATION_PENDING` + `ownerAttention`; `whsec_` secrets never appear in `tasks.json`, events, or logs.
- **`EF-4.4`:** Zero Critical/High findings; full regression suite exit code `0`; SHA-256 mirror correspondence verified.

---

## 7. Decisions Requiring Owner Approval

1. **Authorize `EF-4.1`** (Subscription Lifecycle) as the next implementation task in `C:\PROJECT\broker-test`.
2. **Confirm `EF-4.3` Local Mock-Receiver Boundary:** Confirm `EF-4.3` should validate outbound webhook delivery against an isolated local mock receiver (deferring Secure MCP Tunnel and Streamable HTTP MCP until ChatGPT Work-chat eligibility is verified).
