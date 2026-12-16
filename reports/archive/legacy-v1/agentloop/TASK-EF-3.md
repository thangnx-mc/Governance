# TASK-EF-3 — Independent Consumers, ACK, Snapshot Resync & Owner Recovery

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test`
- **Published Source Mirror:** `implementation/broker/` in `C:\PROJECT\Governance`
- **Governance Baseline:** `81f4f9379a4d9dca88d946c68bac699a89e7974e` (`TASK-EF-2.1`)

---

## 1. Exact Implementation Files & Source-to-Local Correspondence

| Governance Mirror Path | Local Workspace Path | SHA-256 (Exact Byte Match) |
| :--- | :--- | :--- |
| `implementation/broker/README.md` | `C:\PROJECT\broker-test\README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` |
| `implementation/broker/src/broker.js` | `C:\PROJECT\broker-test\src\broker.js` | `D2620772F5B8F0D2347E695AD557C5163307D80FDF5A280F040AB4A94E02CFFE` |
| `implementation/broker/src/broker-mcp.js` | `C:\PROJECT\broker-test\src\broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` |
| `implementation/broker/src/store.js` | `C:\PROJECT\broker-test\src\store.js` | `5D9DA6E2D73EB08CB608D5FDD58F15C021DA6851D110B4B41591E89F4B462842` |
| `implementation/broker/test/phase1.test.js` | `C:\PROJECT\broker-test\test\phase1.test.js` | `365E29EEDEDE3EE57AB5A6B3BB5A2C04EC69B8F64DE9BE588C1856AE63F2BC51` |

*Exclusions verified:* `state/`, logs, `.tmp` files, tokens, `.env`, and `node_modules` are excluded from `implementation/broker/`.

---

## 2. Summary of EF-3 Implementation

- **Independent Consumers (`src/store.js`):** Implemented `consumers.json` with atomic `.consumers.<pid>.<8hex>.tmp` + `fs.renameSync` persistence, orphan `.tmp` cleanup, and fail-closed startup validation on corrupt `consumers.json`. Added `getMinEntitledAckedSeq()` so `pruneEventsAndAttention()` never prunes events required by any active/entitled consumer (`429` fail-closed on quota exhaustion).
- **Event Retrieval, Contiguous ACK & Snapshot Resync (`src/store.js`, `src/broker.js`):**
  - `GET /events?sinceSeq=&limit=`: returns contiguous events `seq > sinceSeq`, or `CURSOR_EXPIRED` with an atomic current-task-state `snapshot` (`snapshotSeq === lastCommittedSeq`) when `sinceSeq < oldestAvailableSeq - 1` (never recreating historical notifications).
  - `POST /consumers/:id/ack`: enforces contiguous cumulative ACK progression (`409 INVALID_ACK_SEQ`, `409 ACK_SEQUENCE_GAP`, `410 CURSOR_EXPIRED`, `200 duplicate: true` idempotency); never deletes events directly; restricts `pet` token to `:id === 'pet'` (`403` otherwise).
  - `POST /consumers/:id/resync`: validates `snapshotSeq` against `[oldestAvailableSeq - 1, lastCommittedSeq]` and forbids cursor rewind (`409 RESYNC_REWIND_FORBIDDEN`); restricts `pet` token to `:id === 'pet'`.
- **Owner-Only Failure Recovery (`POST /tasks/:id/ack-failure`):** Restricted to `owner` role (`403` for Worker and Pet), fenced to `FAILED` state and exact `(taskId, executionGen)`, idempotent on repeat calls, and atomically resolves `ownerAttention`, records non-secret `failureAudit`, and emits `task.failure_acknowledged` inside `tasks.json`.

---

## 3. Regression Test Evidence

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`, `EF-1`, `EF-2`, `EF-2.1`: All **PASS**.
- `EF-3`: **PASS** (`independent consumers, Pet 403 isolation, contiguous ACK, CURSOR_EXPIRED + snapshot resync, consumer-aware pruning, Owner-only ack-failure, restart/corrupt fail-closed`).

---

## 4. Remaining Limitations & Boundary Compliance

- **Remaining Limitations:** Temp-file + `renameSync` provides process-crash consistency, not hardware power-loss `fsync` durability. `EF-4` (`subscriptions.json`, immutable `subscriptionId`, tombstones, `unpinTransactions`, webhooks, Secure MCP Tunnel) is not implemented.
- **Boundary Compliance:** No EF-4, Governance Pet UI, ChatGPT MCP Events, AgentLoop, tunnel, firewall, or port changes were made.
