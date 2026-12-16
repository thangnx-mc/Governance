# TASK-OWNER-CONSOLE-1.0 — Local Observability MVP

- **Date:** `2026-12-06`
- **Status:** `COMPLETE` (pending Owner review; not committed/pushed per task instructions)
- **Implementation Directory:** `implementation/owner-console/`
- **Baseline Broker Commit:** `e5a4a7d` (`implementation/broker/`)

---

## 1. Phase A — Repository & Architecture Discovery

### 1.1 Existing Stack & Constraints
- **Stack (`implementation/broker/`):** Pure zero-dependency Node.js (`v24.16.0`, `node:http`, `node:crypto`, `node:fs`, `node:path`, `node:test`, `node:assert/strict`). No `package.json` or external npm packages.
- **Broker Security Policy (`implementation/broker/src/broker.js:129-145`):**
  - Binds strictly to `127.0.0.1:5761`.
  - Rejects non-loopback `Host` headers and **rejects all requests containing an `Origin` header** (`HTTP 403 Forbidden host or origin`).
  - Requires Bearer token authentication (`owner`, `worker`, `pet` roles via `timingSafeEqual`).
- **Architectural Implication:** A browser-rendered SPA cannot call Broker directly (browsers attach `Origin` headers on `fetch()`, and `BROKER_OWNER_TOKEN` must never be shipped to browser JS). Therefore, `implementation/owner-console` uses a **zero-dependency Node.js local server + read-only BFF (`127.0.0.1:5762`)** that holds `BROKER_OWNER_TOKEN` server-side and calls Broker without an `Origin` header.

### 1.2 Supported Broker Read-Only Endpoints Used
- `GET /health` (`broker.js:151-156`) → `{ ok, paused, count }`
- `GET /tasks` (`broker.js:165-169`) → `{ paused, count, tasks: [{ id, state, executionGen }] }`
- `GET /tasks/:id` (`broker.js:194-199`) → `{ task }` (full task metadata: `id`, `state`, `executionGen`, `requestId`, `summary`, `resultSummary`, `interruptedReason`, `leaseExpiresAt`, `cancelAckAt`, `createdAt`, `updatedAt`)
- `GET /events?sinceSeq=0&limit=100` (`broker.js:171-179`) → `{ resyncRequired, oldestAvailableSeq, highWatermarkSeq, events }`
- `GET /subscriptions` (`broker.js:181-185`) → `{ subscriptions }` (redacted via `redactSubscription()` `store.js:1431-1434`, `owner` role required)

---

## 2. Phase B & C — Implemented MVP

### 2.1 Files Created (No Existing Broker Files Modified)
- `implementation/owner-console/src/sanitize.js`: Redacts `secret`, `token`, `ownerToken`, `authorization`, `cookie`, `whsec_*`, `Bearer *`, and summarizes event payloads safely.
- `implementation/owner-console/src/broker-client.js`: Read-only `node:http` client targeting `127.0.0.1:${BROKER_PORT || 5761}` with explicit `timeoutMs` (`2500 ms`), distinguishing TCP reachability (`ECONNREFUSED` / `ETIMEDOUT`), service HTTP response, JSON protocol validity, and request success.
- `implementation/owner-console/src/server.js`: Local HTTP server (`127.0.0.1:${OWNER_CONSOLE_PORT || 5762}`) enforcing `Host` and same-`Origin` checks, strict CSP (`default-src 'self'`), `Cache-Control: no-store`, stale-data tracking (`staleThresholdMs`), and read-only routes (`/`, `/styles.css`, `/app.js`, `/api/overview`, `/api/connections`, `/api/tasks`, `/api/events`, `POST /api/diagnostics/run`).
- `implementation/owner-console/public/{index.html,styles.css,app.js}`: Local-first UI with zero external CDNs or telemetry, DOM rendering via `textContent` (no unsafe `innerHTML`), and all 5 required views (**Dashboard**, **Connections**, **Task Monitor**, **Event Timeline**, **Diagnostics**).
- `implementation/owner-console/test/owner-console.test.js`: Automated integration, error/timeout/stale-cache, sanitization, and security tests.
- `implementation/owner-console/README.md`: Run and test instructions.

### 2.2 Run Instructions
```powershell
$env:BROKER_OWNER_TOKEN = "<owner-token>"
Push-Location C:\PROJECT\Governance\implementation\owner-console
node src\server.js
# Open http://127.0.0.1:5762
```

---

## 3. Missing Broker Contracts (Explicit Gaps — Never Faked)

1. **`GET /agentloop/health`:** Broker does not expose AgentLoop daemon availability (`e5a4a7d`). Owner Console displays AgentLoop as **`UNKNOWN`**.
2. **`GET /mcp/status`:** Broker does not track or expose `broker-mcp.js` stdio client handshake/call state. Owner Console displays Broker MCP as **`UNKNOWN`**.
3. **`GET /diagnostics/summary`:** Broker does not provide a dedicated aggregate diagnostics endpoint; Diagnostics view executes only existing read-only endpoints (`GET /health`, `GET /tasks`, `GET /subscriptions`) and marks AgentLoop `MISSING_CONTRACT` / `UNKNOWN`.
4. **Antigravity Desktop Push API:** Per `ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md`, no Broker-to-Desktop API exists; Owner Console maintains no direct Desktop connection and displays **`UNKNOWN`**.

---

## 4. Test Results & Live Evidence (`AC-12`, `AC-13`, `AC-15`)

### 4.1 Automated Tests
- **Owner Console Suite (`node --test test\owner-console.test.js`):** **`2/2 PASS`** (`0` failures)
  - Real `startBroker()` integration across all 5 API routes (`/api/overview`, `/api/connections`, `/api/tasks`, `/api/events`, `POST /api/diagnostics/run`), CSP header check, zero leakage of `ownerToken` or `whsec_test_...`, and `403` rejection of bad `Host` and cross-origin `Origin`.
  - Live Broker `401` auth failure (`REACHABLE_LISTENER` / `serviceResponding: true` / `requestSucceeded: false`), stale cache transition after Broker shutdown (`stale.isStale === true`), cold `ECONNREFUSED` (`UNREACHABLE`), and `ETIMEDOUT` timeout handling.
- **Broker Regression Suite (`node test\phase1.test.js`):** **`28/28 PASS`** (`exit 0`, zero regressions).

### 4.2 Live Browser Verification (`http://127.0.0.1:64922` → Broker `127.0.0.1:64921`)
Verified via headless browser subagent (`BROWSER_HOST_FACTS`: `visited_origins: http://127.0.0.1:64922`, `blocked_origins: none`, `0` console errors, all `9` network requests HTTP `200 OK`):
- **Screenshot Evidence:** `C:/Users/nguye/.gemini/antigravity/brain/45c9ee3c-967a-43da-9aa1-dc23555c3cf5/browser_evidence/82e89755-3feb-4871-a77e-6b550af3e8f7/final_step_22.png`
- **Dashboard:** Displayed `1. Process / TCP Listener: REACHABLE_LISTENER`, `2. Service Responding: true`, `3. Protocol Handshake (JSON): true`, `4. Verified Request Success: true`, `Governance Broker: VERIFIED_OK (2 ms)`, `AgentLoop Daemon: UNKNOWN`, `Webhook Subscriptions: OBSERVED (1 subscription(s))`, `Antigravity Desktop: UNKNOWN`, `Last Successful Broker Request: 2026-12-06T15:50:12.049Z`, and all 3 missing Broker contracts.
- **Connections:** Displayed `5` rows including `Governance Broker HTTP API` (`VERIFIED_OK`), 3 `UNKNOWN` components, and `Webhook Consumer (chatgpt-demo)` (`ACTIVE`, `https://example.invalid/mcp/cb`, zero secret exposure).
- **Task Monitor:** Displayed real task `tsk-11856a09d366 (gen 0)` (`AWAITING_APPROVAL`, `Verify Owner Console local observability MVP`).
- **Event Timeline:** Displayed real sanitized event `#1` (`governance-broker → task-lifecycle`, `task.created`, `req-demo-01`, `committed`, `state=AWAITING_APPROVAL`).
- **Diagnostics:** Executed `Run Read-Only Diagnostics` (`Broker Health Check: PASS 3 ms`, `Read-Only Task State Retrieval: PASS 1 ms`, `Connection & Subscription Inspection: PASS 1 ms`, `AgentLoop Daemon Health Check: UNKNOWN / MISSING_CONTRACT`).
