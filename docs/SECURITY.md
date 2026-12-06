# Security

## 1. Local-First Security Model & Threat Boundaries
- Governance runs locally on loopback (`127.0.0.1:5761` for Broker, `127.0.0.1:5762` for Owner Console) with zero cloud telemetry or hosted relays.
- **Trust Boundaries:**
  - **Browser → Owner Console (`127.0.0.1:5762`):** Untrusted browser DOM; protected by strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'`), `x-content-type-options: nosniff`, `x-frame-options: DENY`, and `textContent`-only DOM construction (`app.js`).
  - **Owner Console BFF → Broker (`127.0.0.1:5761`):** Server-side `GET`-only client (`broker-client.js`) holding `BROKER_OWNER_TOKEN` in process env/memory and omitting `Origin` headers.
  - **Broker → Webhook Callbacks:** Outbound HTTPS-only (`allowLoopbackMockCallbacksForTest` for tests only), DNS-pinned IP validation blocking private/reserved/transition IPv4/IPv6 ranges, redirect blocking (`3xx`), and HMAC-SHA256 signing (`whsec_*`).

## 2. Authentication, Authorization & Host/Origin Validation
- **Broker (`broker.js:112-145`):** Rejects non-loopback `Host` and **any** `Origin` header (`403`), verifies Bearer tokens via `timingSafeEqual()` (`owner`, `worker`, `pet`), and binds consumer cursor mutations to role identity (`ROLE_TO_CONSUMER_ID`).
- **Owner Console (`server.js:58-68, 395-398`):** Rejects non-loopback `Host` and cross-origin `Origin` headers (`403`).

## 3. Secrets Handling & Read-Only Default
- `store.js:1431-1434` (`redactSubscription`) strips `secret` from API responses (`hasSecret: Boolean(secret)`).
- `implementation/owner-console/src/sanitize.js` redacts sensitive keys (`secret`, `token`, `ownerToken`, `authorization`, `cookie`, etc.) and patterns (`whsec_*`, `Bearer *`, `sk-*`) across tasks, events, subscriptions, and error messages.
- Owner Console is strictly **read-only** (`GET` to Broker only); `POST /api/diagnostics/run` executes only a fixed allowlist of 3 read-only checks with zero user-supplied command/URL inputs.

## 4. Known Security Limitations (`[VERIFIED]` / `[NOT VERIFIED]`)
- **No Owner Console Session/Token Auth (`[VERIFIED]`):** Any local process on the same machine reaching `127.0.0.1:5762` without an `Origin` header can read `/api/*` (`TASK-OWNER-CONSOLE-REVIEW-1.0.md` Sec. 9). Required before adding any mutating Owner actions.
- **Multi-Process `stateDir` Lock (`.broker.lock`) `[IMPLEMENTED]`:** `broker.js` acquires `.broker.lock` via `fs.openSync(..., 'wx')` before loading state or binding HTTP, writes `{ lockVersion, pid, hostId, startedAt, ownerToken }`, fails closed on existing/malformed/stale locks, and verifies `ownerToken` in constant time before unlinking on cleanup/shutdown (`TASK-EF-5.1.md`).
- **Pre-Send DNS Linearization & `INV-U1`–`INV-U4` `[IMPLEMENTED]`:** `webhook.js` performs a synchronous authoritative-state check immediately after `resolvePinnedAddress()` with zero `await`/yield before `requestFn()`, and `store.js` / `webhook.js` preserve `mcp_unsubscribed` halts across in-flight `2xx`/`410`/error completions.
- **No `fsync` Power-Loss Durability (`[VERIFIED]`):** `fs.renameSync` provides process-crash atomicity only.
