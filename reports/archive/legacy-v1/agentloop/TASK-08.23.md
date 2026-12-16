# TASK-08.23 — Shared Event Foundation Architecture Compatibility Audit

- **Date:** 2026-12-04
- **Audit Type:** Read-only architecture compatibility audit (documentation-only publication)
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`, commit `1248db085461ec92fa56956da8a94ad3509522a7`)
- **Broker Baseline:** `C:\PROJECT\broker-test` (Phase 1)

---

## 1. Audit Scope & Methodology

- **Methodology:** Direct read-only source-code inspection of `C:\PROJECT\broker-test` against the frozen Shared Event Foundation Specification `v2.0` (`TASK-08.22.md`). No source files, tests, runtime state, or configurations were modified, and no state-mutating tests were executed.
- **Files Inspected:**
  - `C:\PROJECT\Governance\reports\agentloop\TASK-08.22.md` (`v2.0`)
  - `C:\PROJECT\broker-test\src\broker.js` (lines `1–211`)
  - `C:\PROJECT\broker-test\src\broker-mcp.js` (lines `1–216`)
  - `C:\PROJECT\broker-test\src\store.js` (lines `1–452`)
  - `C:\PROJECT\broker-test\test\phase1.test.js` (lines `1–869`)
  - `C:\PROJECT\broker-test\README.md` (lines `1–15`)

---

## 2. Compatibility Matrix (vs. `TASK-08.22` v2.0)

| # | Specification Area | Classification | Verified Source Evidence & Notes |
| :--- | :--- | :--- | :--- |
| **1** | `tasks.json` v2 authoritative envelope | **COMPATIBLE WITH CHANGES** | `src/store.js:90-145` persists `{ paused, tasks }` via single `.tmp` + `fs.renameSync`. Requires adding `schemaVersion: 2`, `lastCommittedSeq`, `oldestAvailableSeq`, `events`, `ownerAttention`, and v1 -> v2 startup upgrade. |
| **2** | `subscriptions.json` and `consumers.json` | **COMPATIBLE WITH CHANGES** | Not yet implemented. Fits `createStore` (`src/store.js:45-53`) using the same atomic `.tmp` + `fs.renameSync` pattern and startup `.tmp` cleanup. |
| **3** | Shared `1 MB` quota & `512 KB` Event sub-cap | **COMPATIBLE WITH CHANGES** | `src/store.js:23, 93-97` already enforces `currentStateDirBytes + temporaryFileBytes <= 1,048,576 B`. Requires adding `eventFoundationBytes` (`<= 524,288 B`) sub-cap validation inside `persist()`. |
| **4** | Event sequence (`lastCommittedSeq`) & `eventId` | **COMPATIBLE WITH CHANGES** | All mutators (`src/store.js:189-414`) commit atomically via candidate-state `persist()`, enabling `evt-<seq>-<8hex>` emission and `lastCommittedSeq` increment in the same commit. |
| **5** | Independent consumer cursors & cumulative ACK | **COMPATIBLE WITH CHANGES** | Requires `consumers.json` + `GET /events`, `POST /consumers/:id/ack`, and `POST /consumers/:id/resync` routes in `src/broker.js:82-174`. |
| **6** | Prefix-only pruning | **COMPATIBLE WITH CHANGES** | `src/store.js:169-182` (`pruneTerminal`) demonstrates deterministic array pruning in `createTask`; `pruneEvents` adds dual consumer-pin + `ownerAttention` gates. |
| **7** | Owner-attention `opening`-event protection | **COMPATIBLE WITH CHANGES** | Requires `ownerAttention` array in `tasks.json` v2, `attentionRel` on events, and Owner-only `POST /tasks/:id/ack-failure`. |
| **8** | Cross-file unpin transaction & recovery | **COMPATIBLE WITH CHANGES** | `loadAndRecover()` (`src/store.js:120-145`) executes synchronously before `server.listen` (`src/broker.js:182`), enabling startup forward-recovery of `unpinTransactions`. |
| **9** | Immutable `subscriptionId` incarnation identity | **COMPATIBLE WITH CHANGES** | `src/store.js:211` already generates CSPRNG hex IDs; extending to `sub-<regSeq>-<16hex>` with uniqueness checks fits cleanly. |
| **10** | Six existing MCP tools & read-only Pet boundary | **COMPATIBLE** (MCP tools) / **COMPATIBLE WITH CHANGES** (Pet RBAC) | `src/broker-mcp.js:7-93` 6 tools require **zero** changes. However, `src/broker.js:67, 76-91` currently uses **one** shared `BROKER_API_TOKEN` for all routes; role-separated tokens (`BROKER_OWNER_TOKEN`, `BROKER_PET_TOKEN`, `BROKER_API_TOKEN`) are required before exposing Pet or Owner-only routes. |
| **11** | ChatGPT Work-chat MCP Events eligibility | **UNKNOWN** | Owner's ChatGPT plan/workspace eligibility remains **UNVERIFIED** (`TASK-08.21` §10). |

---

## 3. Critical Risks, Blockers & Unresolved Questions

- **Critical Architectural Conflicts:** **None** (`0` `CONFLICT` items). Existing Phase 1 invariants (8-state machine, Owner Approval gate, STOP fail-closed verifier boundary, `executionGen` fencing, `120s` lease, 6 MCP tools, `1 MB` peak quota) can be preserved without breaking changes.
- **Concrete Implementation Risks (Verified Facts vs. Recommendations):**
  1. **Single-Token Authorization (`src/broker.js:67, 76-91`) [FACT]:** Currently any caller holding `BROKER_API_TOKEN` can invoke `approve`, `abort`, `pause`, and `cancel`. **Recommendation:** Introduce role-scoped Bearer tokens/RBAC (`BROKER_OWNER_TOKEN`, `BROKER_PET_TOKEN`, `BROKER_API_TOKEN`) before adding Pet or Owner-only `ack-failure`/unpin endpoints.
  2. **Read-Triggered Lease Expiry vs `429` (`src/store.js:416-424`) [FACT]:** `getState()` invokes `expireStaleLeases()` during `GET` reads. Under `v2.0`, `expireStaleLeases()` emits `task.interrupted` + `ownerAttention` into `tasks.json`, which could trigger `429` during a `GET /health` or `GET /tasks` read if `state/` is at the `1 MB` peak. **Recommendation:** Design explicit headroom or read/expiry quota handling in `EF-2`.
  3. **Legacy `tasks.json` v1 -> v2 Migration [FACT]:** Existing `C:\PROJECT\broker-test\state\tasks.json` (`37` bytes, v1 `{ paused, tasks }`) must upgrade cleanly to `schemaVersion: 2`, and `loadAndRecover()` must fail closed if `tasks.json` is missing while `subscriptions.json` or `.tmp` indicate non-empty state.
  4. **Input Validation (`src/broker.js:115, 120, 136`) [FACT]:** Malformed `%ZZ` URI encoding and non-object JSON bodies currently fall through to `500 Internal error.` instead of `400 Bad Request`.
- **Unverified Assumptions:** Worst-case disk footprint of 50 max-size `8 KB` tasks (`~400 KB`) + `500` events + `ownerAttention` + `subscriptions.json` + `consumers.json` + `128 KB` logs under `1 MB` peak load has not been empirically measured (`UNKNOWN` until `EF-2`/`EF-4` boundary tests).

---

## 4. Recommended Implementation Sequence & Dependencies

| Task | Scope | Files Likely to Change | Dependencies | Acceptance Criteria & Required Tests |
| :--- | :--- | :--- | :--- | :--- |
| **EF-1: Role-Scoped Auth & Input Hardening** | Add `BROKER_OWNER_TOKEN` / `BROKER_PET_TOKEN` RBAC alongside `BROKER_API_TOKEN`; return `400` on malformed URI/non-object JSON. | `src/broker.js` | None | Pet token `403` on mutating routes; worker token `403` on Owner-only routes; `P1-01`..`P1-13` pass. |
| **EF-2: `tasks.json` v2 Envelope, `events`, `ownerAttention` & Quota** | Add `schemaVersion: 2`, `lastCommittedSeq`, `oldestAvailableSeq`, conditional `task`/`non_task` events, `attentionRel`, `ownerAttention`, prefix pruning, `512 KB` sub-cap, and `1 MB` peak check. | `src/store.js`, `test/phase1.test.js` | EF-1 | Atomic task+event commit; rollback on `persistHook`; `(taskId, gen)` pinning; `429` fail-closed; `P1-01`..`P1-13` + `EF-2` tests pass. |
| **EF-3: Independent Consumers, Contiguous ACK & Snapshot Resync** | Add `consumers.json`, `GET /events?sinceSeq=`, `POST /consumers/:id/ack`, `POST /consumers/:id/resync`, `CURSOR_EXPIRED`, and `POST /tasks/:id/ack-failure`. | `src/store.js`, `src/broker.js` | EF-1, EF-2 | Contiguous ACK (`409` gap); `CURSOR_EXPIRED` + atomic snapshot resync; Owner-only `ack-failure` (`403`/`409`); Pet/ChatGPT cursor isolation. |
| **EF-4: `subscriptions.json`, Immutable Incarnations & Unpin Tx Recovery** | Add `subscriptions.json`, `sub-<regSeq>-<16hex>`, `unpinTransactions` (`utx-<16hex>`), tombstones, 72h/`410` -> `EXPIRATION_PENDING`, and 11-case crash recovery. | `src/store.js`, `src/broker.js` | EF-2, EF-3 | Deterministic `persistHook` crash injection across all 11 matrix cases; idempotent Commit 2; tombstone isolation on re-registration. |

---

## 5. Boundary Confirmation & Audit Conclusion

- **What Was Not Modified:** No Broker source code, tests, runtime state, dependencies, configurations, MCP registration, AgentLoop, Governance Pet, Obsidian, tunnels, firewall, or port settings were modified.
- **Overall Conclusion:** **COMPATIBLE WITH CHANGES** — The existing Phase 1 Broker architecture cleanly supports `TASK-08.22` (`v2.0`) through the dependency-ordered `EF-1`–`EF-4` sequence without violating any Phase 1 invariant.
