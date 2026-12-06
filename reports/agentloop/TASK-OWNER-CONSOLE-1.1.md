# TASK-OWNER-CONSOLE-1.1 — Event Cursor Recovery

- **Date:** `2026-12-06`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `47a31d6d0b91c74940a1c1a3783139b2858afa2d`
- **Governance:** Executed by Antigravity; independent review and acceptance (`PASS` / `FAIL` / `INSUFFICIENT EVIDENCE`) remain ChatGPT Architect's and Project Owner's responsibility.

---

## 1. Root Cause & Implementation Details

### 1.1 Root Cause
In `implementation/owner-console/src/server.js` (`fetchEvents()`), when `GET /events?sinceSeq=0&limit=100` encountered a pruned Broker prefix (`oldestAvailableSeq > 1`), Broker (`store.js:1284-1297`) returned `{ resyncRequired: true, reason: 'CURSOR_EXPIRED', oldestAvailableSeq, highWatermarkSeq, snapshot }` with no `events` array. The prior `fetchEvents()` coerced `evtRes.data.events` to `[]`, overwrote `tracker.lastCachedEvents`, and returned `ok: true, events: []`, causing `renderEvents()` in `public/app.js` to display `"No events returned by Broker."`.

### 1.2 Backend Changes (`implementation/owner-console/src/server.js`)
- Added `normalizeEvents(rawEvents)` to sanitize, deduplicate by `seq` (or `eventId`), and sort descending by `seq`.
- Updated `fetchEvents(sinceSeq = 0, limit = 100)`:
  1. Detects `evtRes.data.resyncRequired === true`.
  2. When `oldestAvailableSeq` is a valid integer `>= 1`, retries `client.getEvents(Math.max(0, oldestAvailableSeq - 1), limit)`.
  3. On successful non-resync retry, updates `tracker.lastSuccessfulAt` and `tracker.lastCachedEvents` and returns `{ ok: true, resyncRequired: false, recoveredFromCursorExpired: true, recoveredSinceSeq, cursorRecoveryState: 'RECOVERED', oldestAvailableSeq, highWatermarkSeq, events }`.
  4. On failed retry or invalid `oldestAvailableSeq`, **preserves** `tracker.lastCachedEvents` without overwriting it with `[]`, updates `tracker.lastErrorAt` / `tracker.lastError`, and returns `{ ok: false, resyncRequired: true, recoveredFromCursorExpired: false, cursorRecoveryState: 'RECOVERY_FAILED', reason, oldestAvailableSeq, stale, error, events: tracker.lastCachedEvents || [] }`.

### 1.3 Frontend Changes (`implementation/owner-console/public/app.js`)
- `refreshActiveView()` displays `"Loading events (recovering expired cursor if needed)..."` while `/api/events` is loading on an empty Event Timeline view.
- `renderEvents(data)` distinguishes:
  - **Recovered stream (`RECOVERED`):** Displays recovery banner (`Cursor expired; recovered event stream from sinceSeq=...`).
  - **Failed recovery (`resyncRequired: true` / `RECOVERY_FAILED`):** Displays explicit error banner (`Cursor expired (CURSOR_EXPIRED): recovery failed (...). Showing cached events.` or `Event cursor expired and recovery failed; no cached events available.`) — never `"No events returned by Broker."`.
  - **Genuinely empty stream (`ok: true`, `!resyncRequired`, `events.length === 0`):** Displays `"No events returned by Broker."`.

---

## 2. Changed-File Inventory (`git diff --name-only`)

- `implementation/owner-console/src/server.js` (cursor-expiration recovery + deduplication/ordering)
- `implementation/owner-console/public/app.js` (loading, recovered, recovery-failed, and genuinely empty UI states)
- `implementation/owner-console/test/owner-console.test.js` (real-Broker cursor recovery + failed-recovery cache-preservation tests)
- `reports/agentloop/TASK-OWNER-CONSOLE-1.1.md` (this report)

*(Zero modifications to `implementation/broker/`, zero new dependencies, zero new endpoints, zero mutating operations.)*

---

## 3. Test Evidence & Security Regression

### 3.1 Owner Console Test Suite
- **Command:** `Push-Location C:\PROJECT\Governance\implementation\owner-console; node --test test\owner-console.test.js`
- **Exit Code:** `0`
- **Output:**
```text
✔ Owner Console integrates with real Broker, sanitizes secrets, and enforces local security (62.9252ms)
✔ Owner Console handles unavailable Broker, stale data, auth error, and timeout cleanly (202.1974ms)
✔ Owner Console recovers from CURSOR_EXPIRED against real Broker and preserves cache on failed recovery (46.4049ms)
ℹ tests 3
ℹ suites 0
ℹ pass 3
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 430.5411
```
- **Cursor-Expiration Recovery Evidence:**
  - **Real Broker recovery (`startBroker()` with `oldestAvailableSeq: 51, lastCommittedSeq: 53`):** `GET /api/events` triggered `CURSOR_EXPIRED` on `sinceSeq=0`, retried `sinceSeq=50` (`Math.max(0, 51 - 1)`), and returned `ok: true, resyncRequired: false, recoveredFromCursorExpired: true, recoveredSinceSeq: 50, cursorRecoveryState: 'RECOVERED'` with ordered events `[53, 52, 51]`.
  - **Failed recovery + cache preservation:** Mocked `sinceSeq=0` returning `CURSOR_EXPIRED` (`oldestAvailableSeq: 42`) followed by `503` on retry `sinceSeq=41`; Console returned `ok: false, resyncRequired: true, cursorRecoveryState: 'RECOVERY_FAILED', reason: 'CURSOR_EXPIRED', stale.isStale: true` and preserved previously cached `[seq 10]`.
- **Security Regression:** Existing checks in Test 1 (`Content-Security-Policy: default-src 'self'`, zero leakage of `ownerToken` or `whsec_test_...`, `403` on bad `Host` and cross-origin `Origin`, loopback `127.0.0.1` binding, read-only `GET` requests) continued to pass.

### 3.2 Broker Regression Suite
- **Command:** `Push-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js`
- **Exit Code:** `0`
- **Output:** `28/28 PASS` (`"ok": true`; `P1-01`–`P1-13`, `EF-1`–`EF-4.4.1`).

---

## 4. Git Diff Scope & Repository State

- `git diff --stat` (prior to adding this report): `3 files changed, 240 insertions(+), 6 deletions(-)` (`server.js`, `app.js`, `owner-console.test.js` only).
- Committed on branch `main` and pushed to `origin/main` with clean working tree and `HEAD === origin/main` verified post-push (see final response for commit SHA).
