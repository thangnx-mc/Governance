# TASK-EF-5.1.1 — Bounded Shutdown During Pending DNS

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `f06f52ae4aaa84dbf6104727d427ab778204998c`
- **Parent Task:** `TASK-EF-5.1`
- **Profile:** `C — High-Risk / Security / Architecture`
- **Status:** `IMPLEMENTATION COMPLETE / AUTOMATED VERIFICATION PASS / PENDING ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Root Cause & Before/After Behavior

- **Root Cause (`implementation/broker/src/webhook.js` at `f06f52ae`):**
  - `stop()` waited up to `shutdownDrainMs` on `activePromises`, then destroyed `activeRequests`, and then awaited `Promise.allSettled([...activePromises])` unconditionally.
  - A `dispatchSubscription()` (or `verifyCallbackSubscription()`) call blocked inside `await resolvePinnedAddress(parsedUrl)` (pending DNS) had not yet created an HTTP `req` in `activeRequests`. Destroying sockets had no effect on it, causing the final `Promise.allSettled([...activePromises])` to hang indefinitely and preventing `broker.close()` from releasing `.broker.lock`.
- **Correction (`implementation/broker/src/webhook.js`):**
  1. Added `pendingDnsRejectors` and `resolvePinnedWithShutdown(parsedUrl)` racing `resolvePinnedAddress(parsedUrl)` against a per-call shutdown abort promise (with `dnsPromise.catch(() => {})` to suppress late unhandled rejections).
  2. Made `stop()` idempotent via `stopPromise`. After `shutdownDrainMs` expires, `stop()` rejects all `pendingDnsRejectors` and destroys all `activeRequests` with `{ isShutdown: true }`, then awaits `activePromises` settlement.
  3. On shutdown abort (`shuttingDown || err.isShutdown`), `dispatchSubscription()` and `verifyCallbackSubscription()` return `{ outcome: 'SHUTTING_DOWN' }` / `{ ok: false, reason: 'SHUTTING_DOWN' }` immediately **without** calling `requestFn()`, transitioning to `OFFLINE`, scheduling retries, or mutating durable state.
  4. Preserved the synchronous Step 4 authoritative-state check and zero-yield boundary before `requestFn()`, active HTTP request drain/destroy, persistence settlement before `.broker.lock` release, and at-least-once replay on restart.

---

## 2. Deterministic Test Evidence (`ef51.test.js` & `phase1.test.js`)

- **`EF-5.1.1 AC-01` (Pending DNS Shutdown):** Deferred `dnsLookup` held pending -> `dispatcher.stop()` called twice concurrently (idempotency) -> resolved in `< 500 ms` (`shutdownDrainMs = 50 ms`), `dispatchP` returned `{ outcome: 'SHUTTING_DOWN' }`, `mock.calls.length === 0`. Resolving `dnsGate` after `stop()` triggered `0` requests and `0` mutations to `subscriptions.json`.
- **`EF-5.1.1 AC-02` (DNS Rejection After Shutdown):** Deferred `dnsLookup` held pending -> `dispatcher.stop()` completed -> `dnsGate.reject(new Error('LATE_DNS_FAILURE'))` -> `state === 'ACTIVE'`, `retryCount === 0`, `nextAttemptAt === null`, `deliveryHalted === false`, `mock.calls.length === 0`, `subscriptions.json` byte-identical.
- **`EF-5.1.1 AC-03` (Broker Close & `.broker.lock` Release):** `startBroker()` with deferred `dnsLookup` and `persistHook` -> `broker.close()` observed `.broker.lock` present prior to drain completion and removed after `close()` resolved in `< 500 ms`; resolving `dnsGate` afterward produced `0` requests, `0` post-close `persistHook` calls, and byte-identical `subscriptions.json`.
- **Commands & Actual Results:**
  - `Set-Location C:\PROJECT\Governance\implementation\broker; node --test test\ef51.test.js` -> **Exit `0`**, **`7/7 PASS`** (`1981.8945 ms`, including `AC-01`–`AC-12` + `EF-5.1.1 AC-01..AC-03`).
  - `Set-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js` -> **Exit `0`**, **`28/28 PASS`** (`P1-01`–`P1-13`, `EF-1`–`EF-4.4.1`).

---

## 3. Changed-File Inventory & Residual Limitations

- **Modified:**
  - `implementation/broker/src/webhook.js`
  - `implementation/broker/test/ef51.test.js`
- **Created:**
  - `reports/agentloop/TASK-EF-5.1.1.md`
- **Residual Limitations:** OS-level `dns.promises.lookup()` calls cannot be cancelled at the libuv threadpool level; this correction guarantees bounded `stop()`/`broker.close()` return and prevents any post-shutdown request initiation or store mutation when an OS lookup later settles. Pending independent Architect review and Owner acceptance.
