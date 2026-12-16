# TASK-EF-3.1 — Enforce Strict ACK Continuity & Snapshot Resync

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test`
- **Published Source Mirror:** `implementation/broker/` in `C:\PROJECT\Governance`
- **Governance Baseline:** `b1b7418dd9114ff7d5c8b5bcd830bdc6921f3d58` (`TASK-EF-3`)

---

## 1. Fixes Implemented (`src/store.js`)

1. **Strict Contiguous ACK Progression (`ackConsumer`):**
   - Enforced `ackSeq === prev + 1` unconditionally (`409 ACK_SEQUENCE_GAP` on any skip), even when `expectedPrevSeq === prev` is supplied. `expectedPrevSeq` remains a concurrency/CAS guard only and can never authorize sequence skipping.
   - Preserved idempotent duplicate ACKs (`ackSeq <= prev` -> `200 duplicate: true`), future/invalid rejection (`409 INVALID_ACK_SEQ`, `400`), expired-cursor rejection (`410 CURSOR_EXPIRED`), independent consumer cursors, and non-deletion of events on ACK.
2. **Snapshot Resync Integrity (`getEvents` & `resyncConsumer`):**
   - `getEvents()` records `lastIssuedSnapshotSeq = lastCommittedSeq` when issuing a `CURSOR_EXPIRED` snapshot (`snapshot.snapshotSeq === lastCommittedSeq`, current task state only, zero historical notifications recreated).
   - `resyncConsumer()` requires `snapshotSeq === lastCommittedSeq && lastIssuedSnapshotSeq === snapshotSeq` (rejecting arbitrary retained sequences, unissued snapshots, stale/future values with `409 INVALID_RESYNC_SEQ`, and rewinds with `409 RESYNC_REWIND_FORBIDDEN`), while keeping idempotent retries (`snapshotSeq === existing.lastAckedSeq`).

---

## 2. Source-to-Local SHA-256 Correspondence

| Governance Mirror Path | Local Workspace Path | SHA-256 (Exact Byte Match) |
| :--- | :--- | :--- |
| `implementation/broker/README.md` | `C:\PROJECT\broker-test\README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` |
| `implementation/broker/src/broker.js` | `C:\PROJECT\broker-test\src\broker.js` | `D2620772F5B8F0D2347E695AD557C5163307D80FDF5A280F040AB4A94E02CFFE` |
| `implementation/broker/src/broker-mcp.js` | `C:\PROJECT\broker-test\src\broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` |
| `implementation/broker/src/store.js` | `C:\PROJECT\broker-test\src\store.js` | `F8624AF8A5242A5E7A77A2ED408D5C4C3C22F894D4341866F7E8E2F5FD124F85` |
| `implementation/broker/test/phase1.test.js` | `C:\PROJECT\broker-test\test\phase1.test.js` | `1B1A535C1CF4849CE4B9A3A0ED08C1452D543AF228D984296E729D57C42CF2B1` |

*Exclusions verified:* `state/`, logs, tokens, `.tmp` files, `.env`, and `node_modules` are excluded.

---

## 3. Regression Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3` (with strict `0->1`, `1->3` fail, `1->2` pass, duplicate ACK, bad `expectedPrevSeq`, independent consumers, exact issued `snapshotSeq` resync, arbitrary retained/stale/future/rewind rejection, and restart persistence): All **PASS**.

---

## 4. Boundary Compliance

- No EF-4 (`subscriptions.json`, tombstones, unpin transactions, webhooks), tunnel, firewall, network, Pet UI, or AgentLoop changes were made.
