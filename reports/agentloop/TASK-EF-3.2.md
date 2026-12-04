# TASK-EF-3.2 — Enforce Consumer Cursor Isolation

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test`
- **Published Source Mirror:** `implementation/broker/` in `C:\PROJECT\Governance`
- **Governance Baseline:** `7f09c011af936bcbeb19d4ad1ef9b219a434c73c` (`TASK-EF-3.1`)

---

## 1. Consumer Cursor Authorization Policy (`src/broker.js:196-214`)

- **Strict Server-Authenticated Identity Binding:** On `POST /consumers/:id/ack` and `POST /consumers/:id/resync`, Broker derives `role` (`'owner' | 'worker' | 'pet'`) from the presented Bearer token (`authenticateRole(req)`) and enforces **`consumerId === role`**:
  - `pet` (`BROKER_PET_TOKEN`) can ACK/resync **only** `'pet'`.
  - `worker` (`BROKER_API_TOKEN`) can ACK/resync **only** `'worker'` (`403` on `'pet'`, `'owner'`, or any other ID).
  - `owner` (`BROKER_OWNER_TOKEN`) can ACK/resync **only** `'owner'` (`403` on `'pet'`, `'worker'`, or any other ID — no silent cross-consumer cursor mutation).
- **Caller-Supplied `consumerId` Not Trusted:** Any mismatch between URL `:id` and server-authenticated `role` fails closed with HTTP `403` before `ackConsumer()` or `resyncConsumer()` is invoked, leaving all cursor values unchanged.
- **Preserved Invariants:** Independent cursors, strict contiguous ACK (`ackSeq === prev + 1`), snapshot resync validation, read-only Pet boundaries, Event Store schema, and shared `1 MB` / `512 KB` quotas remain intact.

---

## 2. Source-to-Local SHA-256 Correspondence

| Governance Mirror Path | Local Workspace Path | SHA-256 (Exact Byte Match) |
| :--- | :--- | :--- |
| `implementation/broker/README.md` | `C:\PROJECT\broker-test\README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` |
| `implementation/broker/src/broker.js` | `C:\PROJECT\broker-test\src\broker.js` | `51DD259BCB91F75E9ADDC0F030D10251402CC568DC7A1D75D31566351376717E` |
| `implementation/broker/src/broker-mcp.js` | `C:\PROJECT\broker-test\src\broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` |
| `implementation/broker/src/store.js` | `C:\PROJECT\broker-test\src\store.js` | `F8624AF8A5242A5E7A77A2ED408D5C4C3C22F894D4341866F7E8E2F5FD124F85` |
| `implementation/broker/test/phase1.test.js` | `C:\PROJECT\broker-test\test\phase1.test.js` | `916AA0148DFFDB4DA4FD49EEA8B3C1478032AD5B11032F4EEAA6A0EB6CF83371` |

---

## 3. Regression Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`: All **PASS** (verifying Pet/Worker/Owner cross-role `403` isolation on `/consumers/:id/ack` and `/resync`, unchanged cursors after unauthorized attempts, independent sequential progress, restart persistence, and full regression).

---

## 4. Boundary Compliance

- No EF-4 (`subscriptions.json`, tombstones, unpin transactions, webhooks), tunnel, firewall, network, Pet UI, or AgentLoop changes were made.
