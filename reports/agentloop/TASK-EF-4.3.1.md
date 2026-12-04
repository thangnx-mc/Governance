# TASK-EF-4.3.1 — Webhook Retry State & SSRF IPv6 Hardening

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baseline:** `2ee83b6`

---

## 1. Persisted `ACTIVE` & `OFFLINE` Retry/Probe Semantics

### 1.1 Persisted Delivery State (`implementation/broker/src/store.js`)
Added persisted fields on each subscription record in `subscriptions.json` (validated in `loadSubscriptions()`):
- `retryCount` (integer `>= 0`): persisted retry counter for the current sequence; cleared to `0` on `2xx` (`recordSubscriptionDelivery`) or Owner recovery (`transitionSubscription(..., 'ACTIVE')`). Never reset by dispatcher ticks or process restarts.
- `nextAttemptAt` (ISO timestamp or `null`): persisted timestamp for exponential backoff (`ACTIVE`) or bounded recovery probe (`OFFLINE`).
- `deliveryHalted` (boolean) and `deliveryHaltedReason` (string or `null`): persisted halt flag set on `413`, permanent `4xx`, and SSRF/redirect blocks.
- Added `recordSubscriptionDeliveryFailure()` to persist retry/halt/OFFLINE transitions atomically in `subscriptions.json`.

### 1.2 Dispatcher Behavior (`implementation/broker/src/webhook.js`)
- **`ACTIVE`:** Retries `429`, `5xx`, timeout, and network errors with exponential backoff (or `Retry-After`) up to `MAX_RETRIES = 8`. On exhaustion, transitions `ACTIVE -> OFFLINE` with `retryCount = 8` and schedules a bounded recovery probe at `now + offlineProbeIntervalMs` (default `60,000 ms`).
- **`OFFLINE` (Halted — `413`, permanent `4xx`, SSRF/redirect):** Returns `HALTED_OFFLINE` without sending any HTTP POST across repeated dispatcher ticks and across restarts, until explicit Owner recovery (`transitionSubscription(subId, 'ACTIVE')`).
- **`OFFLINE` (Bounded Probe — after `MAX_RETRIES`):** Checks `72h` expiration first (`EXPIRATION_PENDING`). Before `nextAttemptAt`, returns `OFFLINE_PROBE_WAIT` without sending POSTs. Once `nextAttemptAt` elapses, sends 1 bounded probe; on `2xx` transitions `OFFLINE -> ACTIVE`, on `410` -> `EXPIRATION_PENDING`, on `413`/permanent `4xx`/SSRF -> `deliveryHalted = true`, and on retryable failure schedules the next probe at `now + max(offlineProbeIntervalMs, retryAfterMs)`.

---

## 2. IPv6 SSRF Hardening

- Replaced string-prefix checks with 128-bit `BigInt` IPv6 parsing (`parseIpv6ToBigInt`) and mathematical CIDR matching (`inCidr6`).
- Fails closed on malformed IPv6, zone IDs (`%`), and any address outside IANA Global Unicast (`2000::/3`).
- Blocks all special-purpose and transition ranges: `::/128` (unspecified), `::1/128` (loopback), `::/96` (deprecated IPv4-compatible), `::ffff:0:0/96` (IPv4-mapped checked against `isProhibitedIpv4Int`), `64:ff9b::/96` and `64:ff9b:1::/48` (NAT64), `100::/64` (discard), `2001::/32` (Teredo), `2001:2::/48` (benchmarking), `2001:10::/28` & `2001:20::/28` (ORCHID), `2001:db8::/32` (documentation), `2002::/16` (6to4), `fc00::/7` (ULA), `fe80::/10` (link-local), `fec0::/10` (deprecated site-local), and `ff00::/8` (multicast).
- Preserves loopback exception exclusively for `allowLoopbackMockCallbacksForTest: true` and validates actual `socket.remoteAddress` before `req.end(bodyString)`.

---

## 3. `Retry-After` Parsing

- `parseRetryAfterMs(headerVal, nowMs, maxBackoffMs)` supports both delta-seconds and RFC HTTP-date forms.
- Clamps resulting delays to `[0, maxBackoffMs]` (past HTTP-dates yield `0 ms`).
- Rejects negative numbers (e.g. `"-5"`), empty strings, and invalid dates (`null`), falling back to exponential backoff.

---

## 4. Regression Results & Source Mirror Hashes

### Test Command & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results:** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1` — ALL PASS.

### Source Mirror SHA-256 Correspondence

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `00BB2782702C9E31639A53EDEEA50AF9182D8132640173F5F6647C2254290ED8` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `7C88C6FD8B5134D3D25031744E3DC6DB6B7C349EA02714BFDF3D7854E92863B4` | `True` |
| `src/webhook.js` | `4F65516BC20E5B25717BA4F4DBAFFA180F6D42440BE699552629760C9CF2BCCD` | `True` |
| `test/phase1.test.js` | `4885FBDFA292E378E00C6867FC61D74657FB9CA8174C5FDCA35276092F48369C` | `True` |
