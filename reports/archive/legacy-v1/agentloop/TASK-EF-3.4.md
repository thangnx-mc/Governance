# TASK-EF-3.4 — Authorized Consumer Resync Route Tests

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test`
- **Published Source Mirror:** `implementation/broker/` in `C:\PROJECT\Governance`
- **Governance Baseline:** `02fb148f7b88693a019fe47c80183d3a41ba38ce` (`TASK-EF-3.3`)

---

## 1. Test Coverage Added (`test/phase1.test.js` — `EF-3.4`)

Added end-to-end HTTP route coverage for role-bound consumer snapshot resync:
1. Obtained an actually issued snapshot (`snapshotSeq = 502`) via `GET /events?sinceSeq=0` (`resyncRequired: true`, `reason: 'CURSOR_EXPIRED'`).
2. Verified all 9 cross-role HTTP resync combinations (`workerAuth`, `petAuth`, `ownerAuth` targeting unauthorized cursors) return `403 Forbidden` and leave `consumers.json` empty/unchanged.
3. Verified authorized HTTP resync succeeds (`200`, `duplicate: false`) and advances each consumer cursor to `502`:
   - Worker token -> `POST /consumers/orch/resync`
   - Pet token -> `POST /consumers/pet/resync`
   - Owner token -> `POST /consumers/owner/resync`
4. Verified duplicate resync requests for all 3 roles return idempotent `200` (`duplicate: true`).
5. Verified post-resync cross-role attempts still return `403`, leave all cursors at `502`, and create no `'worker'` cursor (`consumers.worker === undefined`).

---

## 2. Source-to-Local SHA-256 Correspondence

| Governance Mirror Path | Local Workspace Path | SHA-256 (Exact Byte Match) |
| :--- | :--- | :--- |
| `implementation/broker/README.md` | `C:\PROJECT\broker-test\README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` |
| `implementation/broker/src/broker.js` | `C:\PROJECT\broker-test\src\broker.js` | `F7D88EF6BB68359E8B7429FDB16A570EB64611A210D1F8025755ED8DFC25811F` |
| `implementation/broker/src/broker-mcp.js` | `C:\PROJECT\broker-test\src\broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` |
| `implementation/broker/src/store.js` | `C:\PROJECT\broker-test\src\store.js` | `F8624AF8A5242A5E7A77A2ED408D5C4C3C22F894D4341866F7E8E2F5FD124F85` |
| `implementation/broker/test/phase1.test.js` | `C:\PROJECT\broker-test\test\phase1.test.js` | `0FBC215A00C3746ECEBE3EF8E8725762E679C049690261AB09861DA8258EC91D` |

---

## 3. Regression Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`: All **PASS**.
- `EF-3.4`: **PASS** (`HTTP role-bound resync 200 for orch/pet/owner at snapshotSeq=502, duplicate idempotent, cross-role 403, no worker cursor`).

---

## 4. Boundary Compliance

- No EF-4, tunnel, firewall, network, Pet UI, AgentLoop, schema, or quota changes were made; EF-3.3 role mapping preserved unchanged.
