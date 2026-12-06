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
- `owner-console.test.js`: **`3/3 PASS`**, `exit 0` (`TASK-OWNER-CONSOLE-1.1.md`).
- `phase1.test.js`: **`28/28 PASS`**, `exit 0` (`TASK-OWNER-CONSOLE-1.1.md`).

## 3. Evidence Traceability & Historical Report Retention
- Every task produces an immutable report under `reports/agentloop/` recording exact commands, outputs, exit codes, and changed files.
- Historical reports and audit artifacts under `reports/agentloop/` are retained permanently and never rewritten to hide prior findings.
- Screenshots/logs outside Git (such as browser subagent artifacts) must be summarized with exact observed evidence and path references in the Git-tracked task report.
