# GOV-P2-2.1-C1 — Native Messaging Output Limit Enforcement & Error-Path Verification

## 1. Task Metadata & Status

- **Task ID:** `GOV-P2-2.1-C1`
- **Parent Task:** `GOV-P2-2.1`
- **Baseline Commit:** `ab61a978c173349f7e9fb2dd96bdde0a923b6e8a` (`HEAD == origin/main`, clean working tree)
- **Completion Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`** (does not claim browser runtime integration is verified; does not start `GOV-P2-2.2` or `GOV-P2-2.3`).

---

## 2. Original Findings & Corrections Applied

1. **Immutable 1 MB Outbound Protocol Ceiling (`C1-01`):**
   - Added `CHROMIUM_MAX_OUTBOUND_BYTES = 1024 * 1024` (`1,048,576` bytes, serialized JSON payload excluding the 4-byte `UInt32LE` length prefix) and `resolveMaxOutboundBytes(rawLimit)` in `implementation/extension-host/src/framing.js`.
   - Enforced `resolveMaxOutboundBytes` inside `encodeMessage()` (clamping any caller-supplied `maxBytes > 1 MB`), `runStdioHost()` (clamping `options.maxOutboundBytes`), and `host.js` CLI entrypoint (`GOVERNANCE_HOST_MAX_OUTBOUND_BYTES`). Configuration may reduce the limit below `1 MB` but can never exceed `1 MB`.
   - Hardened `writeFrame()` in `src/host.js` with a fallback `try/catch` so if `maxOutboundBytes` is configured smaller than the fallback `OUTBOUND_TOO_LARGE` frame, it logs cleanly to `stderr` without crashing.
2. **Outbound Boundary Tests (`C1-02`):**
   - Added `AC-C1-01 & AC-C1-02 & AC-C1-03` in `implementation/extension-host/test/host.test.js` verifying: within-limit (`64 B` and exact `1,048,576 B`) succeeds; exceeding `1 MB` (`1,048,577 B`) fails even with `2 MB` caller limit; `runStdioHost({ maxOutboundBytes: 2 MB })` emits a bounded `OUTBOUND_TOO_LARGE` error frame `<= 1 MB`; `GOVERNANCE_HOST_MAX_OUTBOUND_BYTES=2097152` clamps cleanly; and `GOVERNANCE_HOST_MAX_OUTBOUND_BYTES=150` enforces the reduced limit.
3. **HTTP 403 Error-Mapping Test (`C1-03`):**
   - Added `AC-C1-04` in `implementation/extension-host/test/host.test.js` using an isolated mock HTTP `403` server with a simulated `Bearer tok_secret_403_test` error body, verifying `ok: false`, `data === undefined`, `error.code === 'FORBIDDEN'`, `error.statusCode === 403`, and credential redaction (`[REDACTED]`).
4. **Documentation (`C1-04`):**
   - Updated `implementation/extension-host/README.md`, `reports/agentloop/GOV-P2-2.1.md`, and created `reports/agentloop/GOV-P2-2.1-C1.md`.

---

## 3. Changed-File Inventory

| File | Baseline Blob SHA | Change Summary |
| --- | --- | --- |
| `implementation/extension-host/src/framing.js` | `d3b9d2e958e6b0559d76aea254d0d749069fee8e` | Added `CHROMIUM_MAX_OUTBOUND_BYTES = 1 MB` & `resolveMaxOutboundBytes()` clamped in `encodeMessage()` |
| `implementation/extension-host/src/host.js` | `39d410e220130703ec9c5ddfd0e0bddcfe3e9f91` | Enforced `resolveMaxOutboundBytes()` in `runStdioHost()` & env entrypoint; hardened `writeFrame()` fallback |
| `implementation/extension-host/test/host.test.js` | `55b1a701390788da6f2142d86ffa59768176492b` | Added `AC-C1-01..03` outbound boundary tests & `AC-C1-04` HTTP `403` test (`11/11` total) |
| `implementation/extension-host/README.md` | `50da17e65ef168ec53ff0513935b26457378f065` | Documented immutable `1 MB` outbound ceiling and clamping behavior |
| `reports/agentloop/GOV-P2-2.1.md` | `286d1eb22082d133e49be24491a89adaa46c6d7d` | Reconciled framing bounds and `11/11` test results |
| `reports/agentloop/GOV-P2-2.1-C1.md` | *(new)* | Created this corrective report |

---

## 4. Verification Evidence

- **Test Command:** `Set-Location C:\PROJECT\Governance\implementation\extension-host; node --test test\host.test.js`
  - **Exit Code:** `0` (`11/11 PASS` across `4` suites, `509.8178 ms`), including all `9` original tests plus `AC-C1-01 & AC-C1-02 & AC-C1-03` (`162.9369 ms`) and `AC-C1-04` (`3.9298 ms`).
- **Registry Non-Registration:** `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.governance.broker_bridge` -> `False`; `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` -> `False`.
- **Secret Scan & `git diff --check`:** Zero hardcoded secrets; `git diff --check` exited `0`.

---

## 5. Acceptance Criteria (`AC-C1-01`–`AC-C1-08`) & Limitations

- `AC-C1-01`–`AC-C1-08`: **`PASS`** (all verified above).
- **Remaining Limitations:** Actual Chrome/Edge runtime registration and E2E browser integration remain **`NOT VERIFIED`** and outside this task (`GOV-P2-2.2` / `GOV-P2-2.3` not started).
