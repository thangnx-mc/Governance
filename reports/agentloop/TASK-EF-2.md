# TASK-EF-2 — Event Store, Owner Attention & Quota

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test` (kept local; not pushed to Governance)
- **Governance Baseline:** `ebb1c10bbcc734b20b450303c9bb742787061d45` (`TASK-EF-1.1`)

---

## 1. Exact Files Changed (Local `C:\PROJECT\broker-test`)

- `C:\PROJECT\broker-test\src\store.js`
  - Migrated `tasks.json` to the `v2.0` authoritative envelope: `{ schemaVersion: 2, paused, lastCommittedSeq, oldestAvailableSeq, tasks, events, ownerAttention }`.
  - Implemented `validateEvent(evt)` enforcing `schemaVersion = 1`, `evt-<seq>-<8hex>` IDs, monotonic `seq`, `payload <= 512` bytes, conditional `task` (`taskId`, `executionGen >= 0`) vs `non_task` (`taskId: null`, `executionGen: null`, `objectId`) variants, and `attentionRel` (`opening | related | resolution | none`).
  - Implemented generation-scoped `(taskId, executionGen)` `ownerAttention` lifecycle (`createTask`, `approveTask`, `abortTask`, `pullNextTask`, `reportResult`, `requestCancel`, `ackCancel`, `confirmCancel`, `expireStaleLeases`, `loadAndRecover`, `setPaused`) committed atomically alongside `tasks` in a single `.tmp` + `fs.renameSync` `persist()` call.
  - Implemented `MAX_EVENT_FOUNDATION_BYTES = 524,288` (`512 KB`) sub-cap (`computeEventFoundationBytes` = incremental `events` + `ownerAttention` + `consumers.json` + `subscriptions.json`, zero double-counting) within `MAX_STATE_BYTES = 1,048,576` (`1 MB`) peak `.tmp` quota.
  - Implemented prefix-only pruning (`pruneEventsAndAttention`) popping only from `events[0]`, stopping at any unresolved `ownerAttention` `opening` event, preserving contiguous `[oldestAvailableSeq, lastCommittedSeq]`, and failing closed with HTTP `429` when quota cannot be safely reclaimed.
  - Implemented `loadAndRecover()` v1 -> v2 upgrade (preserving tasks and reconciling `RUNNING`/`CANCELLING` to `INTERRUPTED` with `task.interrupted` event + `ownerAttention`) and fail-closed validation on missing `tasks.json` with `.tmp`/artifacts, corrupt JSON, invalid watermarks, or internal sequence gaps.
- `C:\PROJECT\broker-test\test\phase1.test.js`
  - Added `EF-2` covering v1 -> v2 migration with `RUNNING` reconciliation, event schema & monotonic `seq` across restarts, `(taskId, executionGen)` `ownerAttention` isolation, `non_task` events, prefix-only pruning (`seq 3..502`), unresolved `ownerAttention` pinning + `512 KB` sub-cap `429` fail-closed behavior, `.tmp` cleanup, and corrupt/missing authoritative storage fail-closed startup.
  - Adjusted `P1-12` padding headroom to account for v2 `events`/`ownerAttention` size in `tasks.json`.

---

## 2. Migration Behavior & Remaining Risks

- **v1 -> v2 Migration:** On startup, a legacy v1 `{ paused, tasks }` file (`schemaVersion` absent) is upgraded in-memory to `schemaVersion: 2` (`lastCommittedSeq: 0`, `oldestAvailableSeq: 1`, `events: []`, `ownerAttention: []`), any `RUNNING`/`CANCELLING` tasks are reconciled to `INTERRUPTED` with `task.interrupted` + `ownerAttention`, and the v2 envelope is atomically persisted.
- **Limitation / Risk:** Existing `AWAITING_APPROVAL` or `INTERRUPTED` tasks already sitting in a legacy v1 file prior to upgrade have no pre-existing historical `events` (`events: []`), so their attention is tracked by task state until a new transition occurs. `fsync` is not implemented (process-crash atomic replacement only, not hardware power-loss durability).

---

## 3. Regression Results

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`: All **PASS** (`P1-12` `1048521B <= 1048576B`; `P1-13` `observedPeak=1047286B <= 1048576B`).
- `EF-1`: **PASS** (`Owner/Worker/Pet RBAC 403 boundaries, 401 invalid, 400 malformed URI & non-object JSON, zero token exposure`).
- `EF-2`: **PASS** (`v1->v2 migration, schema/seq, (taskId,gen) attention, prefix-prune seq=3..502, 512KB cap 429 fail-closed, corrupt/missing fail-closed`).

---

## 4. Boundary Compliance

- No EF-3 (`consumers.json`, `GET /events`, `ack`, `resync`) or EF-4 (`subscriptions.json`, `unpinTransactions`, tombstones) features implemented.
- Existing `C:\PROJECT\broker-test\state\tasks.json` untouched; no dependencies, MCP registration, AgentLoop, Governance Pet, Obsidian, tunnel, firewall, or port changes.
