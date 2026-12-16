# TASK-EF-2.1 — Event Schema Conformance Audit

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baseline:** `reports/agentloop/TASK-08.22.md` (`v2.0`)
- **Local Implementation Workspace:** `C:\PROJECT\broker-test` (kept local; not pushed to Governance)
- **Governance Baseline:** `62337896b3bc6d3cdf82b85f3a36cb1535054cdc` (`TASK-EF-2`)

---

## 1. Audit Findings & Minimal Corrections (`src/store.js`)

| Check | Source Reference | Finding & Action |
| :--- | :--- | :--- |
| 1. `attentionRel` exact structure | `src/store.js:70-83` | Hardened `validateEvent()` to reject array `attentionRel`, unexpected keys beyond `role`/`attentionId`, invalid `timestamp` (`!Number.isFinite(Date.parse(...))`), and `none` with non-null `attentionId`. |
| 2. Required 8 fields | `src/store.js:51-89` | Verified `schemaVersion === 1`, `seq >= 1`, `evt-<seq>-<8hex>`, `eventKind`, `eventType`, `timestamp`, `attentionRel`, `payload <= 512 B`. |
| 3. Conditional `task`/`non_task` fields | `src/store.js:90-108` | Added rejection of non-null `objectId` on `task` events alongside existing `taskId`/`executionGen` checks on both variants. |
| 4. Opening event <-> `ownerAttention` integrity | `src/store.js:116-137` | Added `validateAttentionConsistency(events, ownerAttention)` verifying 1:1 `attentionId`, `openingEventId`, and `openingSeq` matching on both `persist()` and `loadAndRecover()`. |
| 5. Pinning rule | `src/store.js:230-233` | Verified `isOpeningEventPinnedByAttention()` pins `events[0]` iff `role === 'opening'` and matching `ownerAttention` has `resolvedAt === null`. |
| 6. Atomic resolved-attention pruning | `src/store.js:258-261` | Verified `pruneEventsAndAttention()` removes `ownerAttention` (`openingSeq === popped.seq`) in the same `tasks.json` `persist()` commit as `events[0]`. |
| 7. Pre-persistence validation | `src/store.js:207-210` | `persist()` runs `validateEvent()` on every event and `validateAttentionConsistency()` before writing `.tmp`; exported `validateEvent` (`src/store.js:500`). |

---

## 2. Regression & Conformance Test Evidence

Command: `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)

- `P1-01` – `P1-13`, `EF-1`, `EF-2`: All **PASS**.
- `EF-2.1`: **PASS** (`canonical schema, negative attentionRel/mixed-variant validation, ownerAttention ref integrity, atomic resolved-attention pruning`).

---

## 3. Boundary Compliance

- No EF-3 or EF-4 features implemented (`consumers.json`, `subscriptions.json`, ACK, resync, unpin transactions absent).
- No unrelated refactoring, dependencies, runtime state cleanup, MCP registration, AgentLoop, Governance Pet, Obsidian, tunnel, firewall, or port changes.
