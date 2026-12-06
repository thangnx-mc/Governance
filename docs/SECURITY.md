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
- **No Multi-Process `stateDir` Lock (`[VERIFIED]` at `e5a4a7d`):** `broker.js:109, 331` acquires no exclusivity lock; `.broker.lock` is `[PROPOSED EF-5.1]`.
- **No `fsync` Power-Loss Durability (`[VERIFIED]` at `e5a4a7d`):** `fs.renameSync` provides process-crash atomicity only.
- **Unpatched `EF-5.0` Delivery/Unsubscribe Defects (`[VERIFIED]` at `e5a4a7d`):** `store.js:1634-1635, 2049-2054` and `webhook.js:459-461, 511-526` remain unpatched pending `EF-5.1` authorization.
