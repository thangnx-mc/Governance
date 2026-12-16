# TASK-EF-4.1.1 — Retention Safety & Subscription State Validation

**Status:** COMPLETE
**Workspace:** `C:\PROJECT\broker-test`
**Governance Mirror:** `C:\PROJECT\Governance\implementation\broker`
**Baselines:** `TASK-08.22.md` (v2.0), `TASK-EF-4.1.md`

---

## 1. Summary of Corrective Fixes

### 1.1 Fail-Closed Pruning When No Entitled Participants Exist
- **File:** `implementation/broker/src/store.js` (`pruneEventsAndAttention`, lines 336–351)
- **Root Cause:** Previously, when `getMinEntitledWatermark()` returned `null` (no entitled pull consumers and no entitled push subscriptions), `pruneEventsAndAttention()` only checked `if (minEntitled !== null && head.seq > minEntitled) break;`, allowing `MAX_EVENTS`, age-based `RETENTION_MS`, and quota pressure (`forceQuota`) to prune events even though no entitled participant had acknowledged or received them.
- **Fix:** Updated the watermark guard in `pruneEventsAndAttention()` to:
  ```js
  if (minEntitled === null || head.seq > minEntitled) {
    break;
  }
  ```
  When `minEntitled === null`, pruning stops immediately (preserving prefix-only pruning and Owner Attention pinning), and quota pressure fails closed with HTTP `429` rather than discarding protected events.

### 1.2 Strict Persisted Subscription Watermark & State Validation
- **File:** `implementation/broker/src/store.js` (`loadSubscriptions`, lines 527–543)
- **Fix:** Strengthened `loadSubscriptions()` so persisted records in `subscriptions.json` fail closed if any of the following invariants are violated:
  - `id` matches `^sub-(\d+)-[0-9a-f]{16}$` and `sub.subscriptionId === id`.
  - `sub.regSeq` is an integer with `1 <= sub.regSeq <= raw.lastSubscriptionSeq` and `Number(idMatch[1]) === sub.regSeq`.
  - `sub.consumerId` is a non-empty string and `sub.state` is a valid key in `SUBSCRIPTION_STATES`.
  - `sub.baselineSeq` is an integer with `0 <= sub.baselineSeq <= lastCommittedSeq`.
  - `sub.lastDeliveredSeq` is an integer with `sub.baselineSeq <= sub.lastDeliveredSeq <= lastCommittedSeq`.
  - `sub.entitled` is a boolean matching `ENTITLED_STATES.has(sub.state)`.

### 1.3 Regression & Test Suite Updates
- **File:** `implementation/broker/test/phase1.test.js`
- Added `EF-4.1.1` regression tests covering:
  - Empty-entitled fail-closed retention across `> 500` events (`MAX_EVENTS`), expired timestamps (`RETENTION_MS`), and quota pressure (`429`).
  - Subscription `lastDeliveredSeq` pinning behavior.
  - Strict `loadSubscriptions()` validation rejecting invalid `regSeq`, `baselineSeq`, `lastDeliveredSeq`, and `entitled`/`state` mismatches.
- Updated existing pruning/quota tests (`P1-10`, `P1-12`, `EF-2`, `EF-2.1`, `EF-3.4`) where prior test setups relied on unentitled pruning or tighter quota headroom.

---

## 2. Verification Evidence

### 2.1 Full Test Suite Run
Command:
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
Exit Code: `0`

Results:
- `P1-01` through `P1-13`: PASS
- `EF-1`: PASS
- `EF-2`: PASS
- `EF-2.1`: PASS
- `EF-3`: PASS
- `EF-3.4`: PASS
- `EF-4.1`: PASS
- `EF-4.1.1`: PASS (`empty-entitled fail-closed >500/expired/429, sub lastDeliveredSeq pin, strict loadSubscriptions validation`)

### 2.2 Source Mirror Correspondence (SHA-256)
All five mirrored files match identically between `C:\PROJECT\broker-test\` and `C:\PROJECT\Governance\implementation\broker\`:

| File | SHA-256 | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `1F2965093BD5241493E369DC0D7ED481192D64293163552C9253ABB05E37BDDE` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `2F5A36104F134EFF5BC7695FDAFFEA6D3286FBF612C90E331CAAFA8E29AEC170` | `True` |
| `test/phase1.test.js` | `72AC67CB748ABFDAB5582FC779EAB54A9FB6723C4AACCFDF5CB236B9F0A01DED` | `True` |
