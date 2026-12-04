# TASK-EF-4.3 — Webhook Delivery (Local Mock)

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baselines:** `TASK-08.22.md` (v2.0), `TASK-EF-4.0.md`, `TASK-EF-4.0.1.md`, commit `9df1122`

---

## 1. Implementation Summary

- **`implementation/broker/src/webhook.js`:** Implemented `createWebhookDispatcher(store, options)`, `signWebhookPayload`, `isProhibitedIp`, and `isAllowedDestinationIp`.
  - Delivers strictly one event per `HTTP POST` in ascending sequence order (`seq = sub.lastDeliveredSeq + 1`).
  - Signs each request using Standard Webhooks HMAC-SHA256 (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`).
  - Updates `lastDeliveredSeq` only on valid HTTP `2xx` via `store.recordSubscriptionDelivery(sub.subscriptionId, evt.seq)` (preserving W1 semantics: never advances `pet`/`orch`/`owner` `lastAckedSeq` or resolves `ownerAttention`).
- **`implementation/broker/src/store.js`:** Added `getEventBySeq(seq)` and `getDeliverableSubscriptions()` (excluding subscriptions with active `unpinTransactions` or non-deliverable states).
- **`implementation/broker/src/broker.js`:** Instantiated `dispatcher = createWebhookDispatcher(store, options)` and wired `dispatcher.stop()` into `broker.close()`.

---

## 2. Security Analysis (SSRF, Redirects, DNS Rebinding, Secrets)

1. **Protocol & URL Guard:** Enforces `https://` and rejects embedded URL credentials (`username`/`password`). Loopback `http://` (`127.0.0.1`, `localhost`, `::1`) is permitted only when `allowLoopbackMockCallbacksForTest: true` is explicitly set.
2. **Prohibited IP Ranges (`isProhibitedIp`):** Blocks IPv4 `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`, and IPv6 `::`, `::1`, `::ffff:0:0/96` (mapped IPv4 checked), `fe80::/10`, `fc00::/7`, `ff00::/8`, `100::/64`, `2001:db8::/32`, plus fail-closed on any unrecognized IP.
3. **DNS Pinning + Actual Connected Socket IP Verification:** Pre-resolves all A/AAAA records (`dnsLookup(..., { all: true })`), rejects if any record is prohibited, pins the socket `lookup` callback to the validated IP, and verifies `socket.remoteAddress` on socket `'connect'` **before** `req.end(bodyString)` transmits any headers or payload. Mismatched or prohibited connected IPs destroy the socket immediately with `SSRF_BLOCKED`.
4. **No Redirect Following:** HTTP `3xx` responses are never followed; secrets/headers are never forwarded across redirects, and `3xx` is treated as `SSRF_BLOCKED` -> `OFFLINE`.
5. **Secret Isolation:** `whsec_...` secrets remain exclusively in `subscriptions.json` and are never written to `tasks.json`, `consumers.json`, `events`, `tombstones`, or `logs/`.

---

## 3. Retry Policy, Status Codes & Ambiguous Outcomes

- **`2xx`:** Advances `lastDeliveredSeq` by `1` atomically; transitions `OFFLINE -> ACTIVE` if previously offline.
- **`410 Gone`:** Immediately halts retries; transitions `ACTIVE/OFFLINE -> EXPIRATION_PENDING`, emits `subscription.expiration_pending`, opens `ownerAttention`, and preserves retention pinning (never auto-unpins).
- **`413 Payload Too Large`:** Immediately halts retries (no retry storm); transitions `ACTIVE -> OFFLINE` (still pinning within `72h`) and preserves data.
- **`429`, `5xx`, Timeout, Connection Error:** Bounded exponential backoff (`baseBackoffMs * 2^(attempt-1)` capped at `maxBackoffMs`, respecting numeric `Retry-After` on `429`) up to `MAX_RETRIES = 8` with the same `webhook-id` and fresh `webhook-timestamp` + HMAC; after 8 failures, transitions `ACTIVE -> OFFLINE` (still pinning).
- **Permanent `4xx` (e.g. `400`, `401`, `403`, `404`):** Explicit fail-closed policy — halts retries immediately, never advances `lastDeliveredSeq`, transitions `ACTIVE -> OFFLINE` (still pinning).
- **`72h` Offline Expiration:** When `now - offlineSince >= 72h`, transitions `OFFLINE -> EXPIRATION_PENDING` + opens `ownerAttention`.
- **Ambiguous Outcomes & Restart Recovery:** If the receiver accepts the `POST` but the response is lost (timeout/reset), `lastDeliveredSeq` is not advanced; Broker retries the same `seq` with the identical `webhook-id` (`evt.eventId`) for receiver deduplication, and on restart resumes from `lastDeliveredSeq + 1` (at-least-once).

---

## 4. Test Evidence & Limitations

### Limitations
- Tested exclusively against local ephemeral mock HTTP receivers (`127.0.0.1:0`) and mocked DNS/socket hooks; external internet callbacks, TLS CA/public endpoints, Secure MCP Tunnel, and ChatGPT Web integration remain out of scope.

### Changed Files
- `implementation/broker/src/webhook.js` (new)
- `implementation/broker/src/store.js`
- `implementation/broker/src/broker.js`
- `implementation/broker/test/phase1.test.js`
- `reports/agentloop/TASK-EF-4.3.md` (new)

### Test Command & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `00BB2782702C9E31639A53EDEEA50AF9182D8132640173F5F6647C2254290ED8` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `F38803205435A8A0841EE2FD6BFEBECFFD8422DFB52D35313B9D7365BE4F5764` | `True` |
| `src/webhook.js` | `6FB9C959FCBCF452CC0C7402469551D1924F5BFCA45C1652FD7E3788E8DDABC7` | `True` |
| `test/phase1.test.js` | `BD5F305A22A9F1A86387740C5590B49D99491C60D4380D2ED889D828DF647DAF` | `True` |
