# Independent Architect Review Record — `TASK-EF-5.1` & `TASK-EF-5.1.1`

- **Record Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Reviewed Baseline Commit:** `f7c53130e23c7cfc19098e093b614f53604a4b2b`
- **Implementation Commit (`TASK-EF-5.1`):** `f06f52ae4aaa84dbf6104727d427ab778204998c`
- **Corrective Commit (`TASK-EF-5.1.1`):** `f7c53130e23c7cfc19098e093b614f53604a4b2b`
- **Reviewer:** ChatGPT Architect (Independent Review)
- **Transcription Task:** `TASK-EF-5.1-REVIEW-RECORD-1.0`

---

## 1. Authoritative Verdicts

| Task ID | Implementation Status | Independent Architect Review | Owner Acceptance |
| --- | --- | --- | --- |
| **`TASK-EF-5.1`** | `IMPLEMENTED` | **`PASS`** | **`PENDING OWNER`** |
| **`TASK-EF-5.1.1`** | `IMPLEMENTED` | **`PASS`** | **`PENDING OWNER`** |

*(External integration `EXT-01`–`EXT-04` remains **`NOT VERIFIED`**.)*

---

## 2. Corrective Finding & Resolution (`TASK-EF-5.1.1`)

- **Corrective Finding:** In `implementation/broker/src/webhook.js` at `f06f52ae`, `stop()` destroyed `activeRequests` after `shutdownDrainMs` and then awaited `Promise.allSettled([...activePromises])` without another bound. A dispatch blocked in `resolvePinnedAddress()` (pending DNS) had no HTTP request in `activeRequests`, so `stop()` could block indefinitely and prevent `broker.close()` from releasing `.broker.lock`.
- **Resolution (`f7c53130`):** Implemented shutdown-abortable DNS wait (`resolvePinnedWithShutdown()` + `pendingDnsRejectors`), idempotent `stop()`, active HTTP request destruction on `shutdownDrainMs` timeout, persistence settlement before `.broker.lock` release, and guard checks ensuring late DNS resolution or rejection after shutdown cannot initiate `requestFn()` or mutate Broker state.

---

## 3. Reported Test Evidence & Explicit Limitations

- **Agent-Reported Test Results (not independently executed by Architect on the Owner's Windows machine):**
  - `node --test test/ef51.test.js`: **`7/7 PASS`**, `exit 0` (`TASK-EF-5.1` `AC-01`–`AC-12`, `AC-14` + `TASK-EF-5.1.1` `AC-01`–`AC-03`).
  - `node test/phase1.test.js`: **`28/28 PASS`**, `exit 0`.
- **Explicit Limitation:** OS-level `dns.promises.lookup()` calls cannot be cancelled at the libuv threadpool level; late completion or rejection after shutdown is made harmless so it cannot initiate outbound requests or mutate durable Broker state.
- **Pending Acceptance:** Final acceptance remains **`PENDING OWNER`** for both `TASK-EF-5.1` and `TASK-EF-5.1.1`.
