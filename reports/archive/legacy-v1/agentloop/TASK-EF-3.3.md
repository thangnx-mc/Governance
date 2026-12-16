# TASK-EF-3.3 — Preserve Orchestrator Consumer Identity with Role-Bound Authorization

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test`
- **Published Source Mirror:** `implementation/broker/` in `C:\PROJECT\Governance`
- **Governance Baseline:** `4340aed72e582251e5c09e93728cb7310b32139c` (`TASK-EF-3.2`)

---

## 1. Role-Bound Consumer Identity Mapping (`src/broker.js`)

Enforced explicit server-side `ROLE_TO_CONSUMER_ID` mapping (`src/broker.js:10-14`, `202-212`) for `POST /consumers/:id/ack` and `POST /consumers/:id/resync`:

- **Pet (`BROKER_PET_TOKEN`):** `pet` -> `'pet'` only (`403` on `'orch'`, `'worker'`, `'owner'`, or any other ID).
- **Worker (`BROKER_API_TOKEN`):** `worker` -> `'orch'` only (`403` on `'pet'`, `'worker'`, `'owner'`, or any other ID), preserving the `'orch'` orchestration consumer identity without renaming it to `'worker'`.
- **Owner (`BROKER_OWNER_TOKEN`):** `owner` -> `'owner'` only (`403` on `'pet'`, `'orch'`, `'worker'`, or any other ID).

Caller-supplied `:id` is never trusted as proof of identity; any mismatch returns `403` before any cursor mutation.

---

## 2. Source-to-Local SHA-256 Correspondence

| Governance Mirror Path | Local Workspace Path | SHA-256 (Exact Byte Match) |
| :--- | :--- | :--- |
| `implementation/broker/README.md` | `C:\PROJECT\broker-test\README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` |
| `implementation/broker/src/broker.js` | `C:\PROJECT\broker-test\src\broker.js` | `F7D88EF6BB68359E8B7429FDB16A570EB64611A210D1F8025755ED8DFC25811F` |
| `implementation/broker/src/broker-mcp.js` | `C:\PROJECT\broker-test\src\broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` |
| `implementation/broker/src/store.js` | `C:\PROJECT\broker-test\src\store.js` | `F8624AF8A5242A5E7A77A2ED408D5C4C3C22F894D4341866F7E8E2F5FD124F85` |
| `implementation/broker/test/phase1.test.js` | `C:\PROJECT\broker-test\test\phase1.test.js` | `AF86DF12C6438EF7AE2EAB9FF85488C7B171B5E6647BB89417948655C7A1466D` |

*Exclusions verified:* `state/`, logs, tokens, `.env`, temporary files, and `node_modules` are excluded.

---

## 3. Regression Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`: All **PASS** (verifying `worker` -> `orch` ACK/resync, `pet` -> `pet`, `owner` -> `owner`, `403` on all cross-role attempts leaving cursors unchanged, `consumers.worker === undefined`, strict contiguous ACK, snapshot resync, and restart persistence).

---

## 4. Boundary Compliance

- No EF-4, subscriptions/tombstones/unpin transactions, Event Store schema/quota changes, tunnel, firewall, network, Pet UI, or AgentLoop changes were made.
