# Testing and Evidence

## 1. Test Categories
1. **Broker Regression & Concurrency Suite (`implementation/broker/test/phase1.test.js`):**
   - Command: `Push-Location C:\PROJECT\Governance\implementation\broker; node test\phase1.test.js`
   - Covers `P1-01`–`P1-13`, `EF-1`–`EF-4.4.1` (`28` test groups): RBAC, quotas (`512 KB` / `1 MB`), atomic persistence rollback, Pull Consumer cursors, 11-case unpin crash recovery, webhook HMAC/SSRF/IPv6 CIDR blocks, and reserved consumer ID isolation.
2. **Owner Console Integration & Fault Suite (`implementation/owner-console/test/owner-console.test.js`):**
   - Command: `Push-Location C:\PROJECT\Governance\implementation\owner-console; node --test test\owner-console.test.js`
   - Covers `3` integration/fault suites against real `startBroker()` instances and controlled mocks: live Broker data, CSP & Host/Origin `403`, secret redaction, `401` auth error, stale cache, `ECONNREFUSED`, `ETIMEDOUT`, real `CURSOR_EXPIRED` recovery (`oldestAvailableSeq: 51` → `sinceSeq=50`), and failed-recovery cache preservation.
3. **Runtime / Browser Verification:** Live headless browser checks against local loopback servers (e.g., `TASK-OWNER-CONSOLE-1.0` verified all 5 views with `0` console errors and `9/9` HTTP `200 OK` responses).
4. **Reproducible Quota & Schema Checks:** Deterministic `node -` scripts validating `store.js` schemas (`e5a4a7d`) and `createStore(tmpDir)` crash-boundary recovery (`TASK-EF-5.0.1.md` `v2.3`, `TASK-EF-5.0.3.md`).

## 2. Latest Verified Test Records (Baseline `f17653b8`)
- `owner-console.test.js`: **`3/3 PASS`**, `exit 0` (`TASK-OWNER-CONSOLE-1.1.md`); Architect review **`PASS`** for `OWNER-CONSOLE-1.0` and `OWNER-CONSOLE-1.1` (final Owner acceptance remains separate / `PENDING OWNER`).
- `phase1.test.js`: **`28/28 PASS`**, `exit 0` (`TASK-EF-5.1.1.md`).
- `ef51.test.js` (`Push-Location C:\PROJECT\Governance\implementation\broker; node --test test\ef51.test.js`): **`7/7 PASS`**, `exit 0` (`TASK-EF-5.1.md`, `TASK-EF-5.1.1.md` covering `AC-01`–`AC-12`, `AC-14`, and `EF-5.1.1 AC-01..AC-03` bounded shutdown during pending DNS); Independent Architect review **`PASS`** for `TASK-EF-5.1` and `TASK-EF-5.1.1` (`ARCHITECT-REVIEW-TASK-EF-5.1.md`; Architect did not execute tests on the Owner's Windows machine; Owner acceptance remains **`PENDING OWNER`**).
- **Antigravity Desktop MCP Audit (`ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01.md`):**
  - Generic Antigravity Desktop `2.38.0` `stdio` MCP client support: **`SUPPORTED / VERIFIED`**.
  - Antigravity + `agentloop-readonly` (`agentloop_status`): **`TESTED / PASS`**.
  - Antigravity + `implementation/broker/src/broker-mcp.js`: **`NOT VERIFIED`** (not configured in `~/.gemini/config/mcp_config.json`; `broker_next_task` / `broker_task_state` not tested from Antigravity).
  - Broker → Antigravity Desktop push (`Direction B`): **`UNSUPPORTED`**.
- **`EF-5.1` Test Obligations (`TASK-EF-5.0.4.md`, `TASK-EF-5.0.5.md`, `TASK-EF-5.0.6.md` — Reported Satisfied in `TASK-EF-5.1.md`, `TASK-EF-5.1.1.md`):** Automated tests reported as satisfied by `ef51.test.js` (`7/7 PASS`) and `phase1.test.js` (`28/28 PASS`) on the Owner's Windows machine (not independently executed by Architect) covering `DEC-07` expired-cursor fail-closed JSON-RPC errors, `DEC-08` `ttlMs` (`60,000 ms`–`259,200,000 ms`) clamping/rejection and `refreshBefore` expiry, `DEC-09` hard-cap overflow (`429`), `PENDING_VERIFICATION` slot/expiry cleanup, atomic `(sub, tombstone)` pruning + active-tx protection + `loadSubscriptions()` integrity, `1,024 B` raw / `512 B` canonical UTF-8 `callbackUrl` rejection (`400`), `INV-U1`–`INV-U4` + 8 DNS race cases, `W1`–`W7`, all 13 `.broker.lock` cases, and bounded shutdown during pending DNS; Architect review **`PASS`**, Owner acceptance **`PENDING OWNER`**.

## 3. Evidence Traceability & Historical Report Retention
- Every task produces an immutable report under `reports/agentloop/` recording exact commands, outputs, exit codes, and changed files.
- Historical reports and audit artifacts under `reports/agentloop/` are retained permanently and never rewritten to hide prior findings.
- Screenshots/logs outside Git (such as browser subagent artifacts) must be summarized with exact observed evidence and path references in the Git-tracked task report.
