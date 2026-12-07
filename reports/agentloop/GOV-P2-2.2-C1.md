# GOV-P2-2.2-C1 — Native Messaging Response Correlation & Health-State Integrity

## 1. Task Metadata & Frozen Baseline

- **Task ID:** `GOV-P2-2.2-C1`
- **Parent Task:** `GOV-P2-2.2`
- **Profile:** `C — HIGH-RISK / PROTOCOL`
- **Baseline Commit:** `a53daa686e8de1fa811cb0583406e8ed897304f8` (`HEAD == origin/main`, clean working tree)
- **Completion Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`** (does not start `GOV-P2-2.3`).

---

## 2. Corrections Applied

1. **`C1-01` — Strict Response Correlation (`implementation/browser-extension/src/background.js`):**
   - `handlePortMessage()` now requires `rawMsg.id` to match an active entry in `pending`. Unsolicited, duplicate, late (post-timeout), and missing-ID responses are ignored immediately without mutating `brokerHealth`, `brokerPaused`, `taskCount`, or resolving/rejecting other requests.
   - Responses matching a pending request ID are validated against `entry.op` via `validateIncomingResponse(rawMsg, entry.op)`. Operation mismatches are rejected (`INVALID_RESPONSE`) without resolving the pending request.
   - Host validation-error responses (`ok: false` without `op`) remain compatible when `id` matches `entry`.
2. **`C1-02` — Unconditional Disconnect State Invalidation (`implementation/browser-extension/src/background.js`):**
   - `handlePortDisconnect()` and `disconnect()` now set `brokerHealth = 'UNKNOWN'`, `brokerPaused = null`, and `taskCount = null` unconditionally (from `HEALTHY`, `UNHEALTHY`, and `ERROR`), while setting `hostConnection` to `DISCONNECTED` or `ERROR` and rejecting/clearing all pending requests and timers.
3. **Regression Tests (`implementation/browser-extension/test/extension.test.js`):**
   - Added `C1-01` and `C1-02` test cases covering all 9 required scenarios using controlled mock Native Messaging ports.

---

## 3. Changed-File Inventory

| File | Baseline Blob SHA | Change Summary |
| --- | --- | --- |
| `implementation/browser-extension/src/background.js` | `13018309cf6d37ee8e8b361e160295d3838cfd63` | Strict `pending` ID/op correlation in `handlePortMessage()` and unconditional health/metric reset on disconnect |
| `implementation/browser-extension/test/extension.test.js` | `12b88241db8f9631065d02df1aab2d7f9d3eb415` | Added `C1-01` & `C1-02` regression tests (`10` tests total) |
| `reports/agentloop/GOV-P2-2.2.md` | `8d1060bc4bf47206f99749509ee9da012dc7ce4b` | Reconciled correlation/disconnect behavior and `10/10` + `11/11` test totals |
| `reports/agentloop/GOV-P2-2.2-C1.md` | *(new)* | Created this corrective report |

*(Unmodified: `implementation/browser-extension/src/protocol.js` — already enforced `op` matching and `ok: false` without `op`; zero changes to Broker, Native Messaging Host, Registry, or browser profiles.)*

---

## 4. Verification Evidence & Acceptance (`AC-01`–`AC-11`)

- **Extension Suite:** `Set-Location C:\PROJECT\Governance\implementation\browser-extension; node --test test\extension.test.js` -> **exit `0` (`10/10 PASS`, `183.3978 ms`)**.
- **Host Regression Suite:** `Set-Location C:\PROJECT\Governance\implementation\extension-host; node --test test\host.test.js` -> **exit `0` (`11/11 PASS`, `516.0905 ms`)**.
- **`git diff --check`:** Exited `0`.
- **`AC-01`–`AC-11`:** All **`PASS`** (`[VERIFIED]` via mocked Native Messaging ports and Host test suite).
- **Unresolved / Deferred:** Live Chrome/Edge ↔ Native Messaging Host ↔ Broker runtime integration remains **`NOT VERIFIED`** and deferred to `GOV-P2-2.3`.
