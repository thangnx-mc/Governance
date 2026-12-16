# TASK-EF-4.4 — Event Foundation Cross-Module Integration Audit

## 1. Executive Summary

A read-only cross-module integration audit of the Event Foundation (`EF-1` through `EF-4.3.3`) in `implementation/broker/` was performed against `TASK-08.22.md` v2.0 and all accepted EF-4.x reports. All 27 regression suites (`P1-01`–`P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1`, `EF-4.3.2`, `EF-4.3.3`) passed with exit code `0` in isolated test state.

No CRITICAL or HIGH defects were found. Two MEDIUM findings (`EF-4.4-01` reserved pull `consumerId` namespace collision in `registerSubscription()`; `EF-4.4-02` standalone `broker.js` `autoDispatchWebhooks` opt-in behavior), one LOW finding (`EF-4.4-03`), and one INFO observation (`EF-4.4-04`) were identified.

**Audit Verdict:** `READY WITH CONDITIONS`

---

## 2. Audited Commit SHA

- **Baseline Commit:** `4bbf611` (`main`)
- **Source Mirror Correspondence:** All 6 files in `implementation/broker/` match `C:\PROJECT\broker-test\` by SHA-256:
  - `README.md`: `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4`
  - `src/broker.js`: `00BB2782702C9E31639A53EDEEA50AF9182D8132640173F5F6647C2254290ED8`
  - `src/broker-mcp.js`: `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F`
  - `src/store.js`: `7C88C6FD8B5134D3D25031744E3DC6DB6B7C349EA02714BFDF3D7854E92863B4`
  - `src/webhook.js`: `5134DA840FA232BBBAC7E1B8E7F216D08A177A8835CBB616F195E29815267793`
  - `test/phase1.test.js`: `88E20BBA83328FF1BB687CFEF9100003B120420D653371DEDDC94126F5E69368`

---

## 3. Scope and Exclusions

- **In Scope:** `EF-1` (Auth/RBAC), `EF-2`/`EF-2.1` (Event Store & Canonical Schema), `EF-3`–`EF-3.4` (Consumer ACK & Snapshot Resync), `EF-4.1`/`EF-4.1.1` (Subscription Lifecycle), `EF-4.2`–`EF-4.2.2` (Owner Unpin & Crash Recovery), `EF-4.3`–`EF-4.3.3` (Local-Mock Webhook Delivery & IPv4/IPv6 SSRF Protection), plus Phase 1 task state machine & MCP stdio surface.
- **Explicitly Excluded:** ChatGPT Work-chat MCP Events integration, Secure MCP Tunnel, public endpoints, external callbacks, Governance Pet UI, AgentLoop integration, firewall/network changes, and EF-5+ work.

---

## 4. Source Files Inspected

- `implementation/broker/src/broker.js`
- `implementation/broker/src/broker-mcp.js`
- `implementation/broker/src/store.js`
- `implementation/broker/src/webhook.js`
- `implementation/broker/test/phase1.test.js`

---

## 5. Cross-Module Consistency Results

1. **Event Store & Event Contract:** `appendEvent()` and `validateEvent()` enforce `schemaVersion: 1`, monotonic `seq`, `evt-<seq>-<8hex>`, conditional `task`/`non_task` fields, `attentionRel`, and `<= 512 B` payloads; `validateAttentionConsistency()` enforces opening/attention referential integrity on every `persist()` and startup load.
2. **Consumer ACK & Subscription Watermark (W1):** `getMinEntitledWatermark()` computes `min` across entitled `consumers.json` (`lastAckedSeq`) and entitled `subscriptions.json` (`lastDeliveredSeq` for `ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING`). `recordSubscriptionDelivery()` advances only `sub.lastDeliveredSeq` and never mutates `consumers.json` or `ownerAttention`. (See **Finding `EF-4.4-01`** for shared `consumerId` edge case.)
3. **Subscription Lifecycle & Webhook Dispatcher:** `getDeliverableSubscriptions()` filters to `ACTIVE` and `OFFLINE` subscriptions excluding any with active `unpinTransactions`. `410` and `72h` offline transition to `EXPIRATION_PENDING` + `ownerAttention`; `413` and permanent `4xx` set `deliveryHalted: true` in `OFFLINE` until explicit Owner recovery.
4. **Owner Attention & Unpin Recovery:** `pruneEventsAndAttention()` halts pruning whenever `unpinTransactions.length > 0` and pins any event referenced by an active unpin transaction (`isEventPinnedByActiveUnpinTx`). `validateUnpinTransactionIdentity()` and `verifyFourPointConsistency()` enforce cross-file binding before every recovery phase and finalization.
5. **Retention & Quota Enforcement:** `persist()`, `persistConsumers()`, and `persistSubscriptions()` enforce both `MAX_EVENT_FOUNDATION_BYTES` (`512 KB`) and `MAX_STATE_BYTES` (`1 MB` atomic `.tmp` peak), failing closed with HTTP `429` when pruning is blocked by pins or empty entitled participants (`minEntitled === null`).
6. **Startup Recovery & Request-Serving Lifecycle:** `loadAndRecover()` cleans orphan `.tmp` files, validates `tasks.json`, loads `consumers.json` and `subscriptions.json` *before* any startup reconciliation `commitEnvelope()`, and runs `recoverPendingUnpinTransactions()` synchronously before `server.listen()`.

---

## 6. End-to-End Delivery Results

Verified across `EF-3`, `EF-4.1`, `EF-4.3`, and `EF-4.3.1`:
- Events persist atomically in `tasks.json` with contiguous monotonic `seq`.
- Dispatcher delivers strictly one event per `HTTP POST` in ascending order (`seq = lastDeliveredSeq + 1`) with Standard Webhooks HMAC-SHA256 (`webhook-id`, `webhook-timestamp`, `webhook-signature`).
- HTTP `2xx` advances `lastDeliveredSeq` only; retries preserve the identical `webhook-id`.
- `pet`, `orch`, and `owner` pull cursors advance independently via contiguous `ackConsumer()` or role-bound `resyncConsumer()` (`ROLE_TO_CONSUMER_ID`).
- HTTP `2xx` webhook acceptance never advances `lastAckedSeq` or resolves `ownerAttention`.

---

## 7. Failure and Recovery Results

Verified across `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, and `EF-4.3.1`:
- All 11 unpin crash-recovery scenarios and all 9 identity-binding corruption scenarios pass.
- Opening event and `ownerAttention` evidence remain pinned across Commit 2, `ATTENTION_RESOLVED`, Commit 3, and restart reconciliation (`RUNNING -> INTERRUPTED`) until 4-point finalization completes, after which prefix-only pruning resumes.
- Dispatcher `retryCount`, `nextAttemptAt`, `deliveryHalted`, and `OFFLINE` states persist in `subscriptions.json` across restarts; `413` and permanent `4xx` remain halted across ticks and restarts until Owner recovery.
- `429`, `5xx`, and timeouts follow bounded exponential backoff up to `MAX_RETRIES = 8`, then bounded `OFFLINE` probes (`offlineProbeIntervalMs`) until `72h` expiration.

---

## 8. Security and Authorization Results

- **RBAC:** `requireRoles('owner')` blocks `worker` and `pet` (`403`) on `/tasks` (create/approve/abort/cancel/ack-failure), `/pause`, and all `/subscriptions` routes including `/unpin`. `pet` remains strictly read-only on tasks/events and can only mutate `/consumers/pet/(ack|resync)`.
- **Identity Binding:** `ROLE_TO_CONSUMER_ID` binds `/consumers/:id/(ack|resync)` server-side; `/subscriptions/:id/unpin` binds strictly to `sub-<regSeq>-<16hex>`.
- **SSRF Protection:** `webhook.js` validates URL scheme (`https://` only unless `allowLoopbackMockCallbacksForTest: true`), blocks embedded credentials and `3xx` redirects, pre-resolves and pins DNS IPs, blocks prohibited IPv4/IPv6 ranges (including `3fff::/20`, `5f00::/16`, `64:ff9b::/96`, `2001:20::/28`, `fc00::/7`, `fe80::/10`, `2001::/32`, `2002::/16`, IPv4-mapped/compatible, zoned, and non-`2000::/3` addresses), and verifies `socket.remoteAddress` on `'connect'` before `req.end(bodyString)` transmits any bytes.
- **Secret Isolation & MCP Stability:** `whsec_` secrets and auth tokens never appear in `tasks.json`, `consumers.json`, `tombstones`, `events`, API responses, or `logs/`. All 6 MCP tool names and schemas in `broker-mcp.js` remain unchanged.

---

## 9. Specification Compliance Matrix

| Spec / Task | Requirement | Status | Notes |
| --- | --- | --- | --- |
| `EF-1` | Loopback-only, Host/Origin, RBAC, 64 KB body cap | **Compliant** | Verified by `EF-1`, `P1-02` |
| `EF-2` / `EF-2.1` | v2 `tasks.json` envelope, canonical schema, `attentionRel`, atomic pruning | **Compliant** | Verified by `EF-2`, `EF-2.1` |
| `EF-3`–`EF-3.4` | Independent cursors, contiguous ACK, role-bound snapshot resync | **Compliant** | Verified by `EF-3`, `EF-3.4` |
| `EF-4.1` / `EF-4.1.1` | `subscriptions.json`, immutable `sub-<regSeq>-<16hex>`, W1 watermark, fail-closed empty-entitled retention | **Compliant (with `EF-4.4-01`)** | See `EF-4.4-01` for reserved `consumerId` edge case |
| `EF-4.2`–`EF-4.2.2` | Owner unpin, `utx-<16hex>`, 11-case recovery, 4-pt check, retention compatibility | **Compliant** | Verified by `EF-4.2`–`EF-4.2.2` |
| `EF-4.3`–`EF-4.3.3` | Local-mock 1-evt/POST, HMAC-SHA256, persisted retry/halt, IPv4/IPv6 SSRF + socket check | **Compliant (with `EF-4.4-02`)** | See `EF-4.4-02` for `autoDispatchWebhooks` default |

---

## 10. Regression Results

Command executed in isolated test state (`C:\PROJECT\Governance\implementation\broker`):
```powershell
Push-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Suites Passed (27/27):** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1`, `EF-4.3.2`, `EF-4.3.3`.
- **Environmental Limitations:** Tested on Windows loopback against ephemeral local mock HTTP receivers and mocked DNS/socket hooks; external internet TLS callbacks, Secure MCP Tunnel, and ChatGPT Work-chat eligibility remain unverified and out of scope.

---

## 11. Findings

### `EF-4.4-01` — Reserved Pull `consumerId` Namespace Collision in `registerSubscription()`
- **Classification:** Confirmed defect (cross-module namespace collision)
- **Severity:** `MEDIUM`
- **Source:** `implementation/broker/src/store.js` (`registerSubscription`, lines 1451–1453; `driveUnpinTransaction`, lines 1798–1814)
- **Reproducible Evidence:** In an isolated temp store (`registerConsumer('pet', 0)`, `registerSubscription({ consumerId: 'pet', ... })`, `transitionSubscription(..., 'EXPIRATION_PENDING')`, `unpinSubscription(...)`), `st.getConsumers().pet.entitled` transitioned to `false` with `lastUnpinTxId: 'utx-5ed2f4e0c1680ff1'`.
- **Expected Behavior:** Webhook subscriptions must not share or overwrite reserved pull consumer records (`pet`, `orch`, `owner`) in `consumers.json`.
- **Actual Behavior:** `registerSubscription()` accepts `'pet'`, `'orch'`, and `'owner'` via `validateConsumerId()`, and unpinning that subscription de-entitles the corresponding pull consumer in `consumers.json`.
- **Impact:** An Owner who accidentally registers a webhook subscription with `consumerId` `'pet'`, `'orch'`, or `'owner'` and later unpins it will silently de-entitle that pull consumer in `getMinEntitledWatermark()`.
- **Recommended Corrective Action:** Reject reserved pull consumer IDs (`pet`, `orch`, `owner`) in `registerSubscription()` with HTTP `400`/`409`.

### `EF-4.4-02` — Standalone `broker.js` Does Not Enable Background Webhook Dispatch by Default
- **Classification:** Operational readiness / configuration condition
- **Severity:** `MEDIUM`
- **Source:** `implementation/broker/src/broker.js` (`startBroker`, lines 333–335, 351–353)
- **Reproducible Evidence:** `if (options.autoDispatchWebhooks === true) dispatcher.start(...)`; `require.main === module` invokes `startBroker()` with no options.
- **Expected / Actual Behavior:** Intentional for EF-4.3 local-mock isolation, but standalone `node src/broker.js` will not dispatch webhooks automatically unless an environment flag or explicit `autoDispatchWebhooks: true` option is wired in a future task.
- **Recommended Corrective Action:** Wire an explicit opt-in env/config flag when ready for production/EF-5 integration.

### `EF-4.4-03` — Non-Atomic Cross-File Write in `transitionSubscription(..., 'EXPIRATION_PENDING')`
- **Classification:** Optional improvement / minor resilience gap
- **Severity:** `LOW`
- **Source:** `implementation/broker/src/store.js` (`transitionSubscription`, lines 1563–1585)
- **Expected / Actual Behavior:** `commitEnvelope(nextState)` writes `tasks.json` before `persistSubscriptions(nextSubState)` writes `subscriptions.json`. If `persistSubscriptions` fails (e.g. `429`), `tasks.json` contains `subscription.expiration_pending` while `subscriptions.json` remains `ACTIVE`/`OFFLINE`. Retrying is idempotent (`hasOpenAtt` guard), so no duplicate event is emitted.
- **Recommended Corrective Action:** Pre-check `subscriptions.json` quota before `commitEnvelope()` or document retry recovery.

### `EF-4.4-04` — Single-Scalar `lastIssuedSnapshotSeq` Across Concurrent Pull Consumers
- **Classification:** Informational observation
- **Severity:** `INFO`
- **Source:** `implementation/broker/src/store.js` (`getEvents`, line 1284; `resyncConsumer`, line 1362)
- **Behavior:** `lastIssuedSnapshotSeq` stores only the most recent `lastCommittedSeq` issued by `getEvents()`. If another consumer triggers a newer snapshot after `lastCommittedSeq` advances, an older snapshot token fails closed (`409 INVALID_RESYNC_SEQ`), requiring the consumer to re-fetch `GET /events`. Safe fail-closed behavior.

---

## 12. Final Audit Verdict

**`READY WITH CONDITIONS`**

All critical Event Foundation invariants are verified and all 27 regression suites pass. Production/EF-5 readiness is conditioned on resolving `EF-4.4-01` (rejecting reserved pull `consumerId`s in `registerSubscription()`) and explicitly configuring `autoDispatchWebhooks` (`EF-4.4-02`) when outbound delivery is enabled outside local-mock testing.

---

## 13. Recommended Corrective Tasks

1. **`TASK-EF-4.4.1` (Recommended, Medium):** Reject reserved pull `consumerId` values (`pet`, `orch`, `owner`) in `registerSubscription()` (`store.js`) with regression test coverage.
2. **Pre-EF-5 / Production Wiring (Low/Medium):** Add explicit `BROKER_AUTO_DISPATCH_WEBHOOKS=1` opt-in support in `broker.js` when transitioning beyond local-mock testing.
