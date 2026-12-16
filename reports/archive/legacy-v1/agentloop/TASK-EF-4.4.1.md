# TASK-EF-4.4.1 — Reserved Pull Consumer ID Isolation

**Status:** COMPLETE
**Baseline:** `2995d9b`

---

## 1. Original Finding & Root Cause
- **Finding (`EF-4.4-01`):** `registerSubscription()` in `implementation/broker/src/store.js` previously validated `consumerId` only with `validateConsumerId()` (`/^[a-z0-9_-]{1,64}$/i`), allowing an Owner to register a webhook subscription using a reserved Pull Consumer ID (`pet`, `orch`, or `owner`). Unpinning that subscription later caused Commit 3 (`driveUnpinTransaction`) to set `consumers[consumerId].entitled = false`, silently de-entitling the Pull Consumer in `consumers.json` and `getMinEntitledWatermark()`.

## 2. Implementation Changes
- **`implementation/broker/src/store.js`:**
  - Added `const RESERVED_PULL_CONSUMER_IDS = new Set(['pet', 'orch', 'owner']);` (line 19).
  - Updated `registerSubscription()` (lines 1441–1443) right after `validateConsumerId(consumerId)` to reject reserved IDs before any state lookup or persistence mutation:
    ```js
    if (RESERVED_PULL_CONSUMER_IDS.has(consumerId.toLowerCase())) {
      throw new StoreError(400, 'RESERVED_CONSUMER_ID');
    }
    ```
  - `validateConsumerId()`, `registerConsumer()`, `driveUnpinTransaction()`, `broker.js`, `webhook.js`, and `broker-mcp.js` were not modified.

## 3. Reserved-ID Rejection Behavior
- Any `POST /subscriptions` (or `store.registerSubscription()`) with `consumerId` matching `pet`, `orch`, or `owner` (case-insensitive) fails immediately with HTTP `400` and error code `RESERVED_CONSUMER_ID`, revealing no internal state or secrets.

## 4. Negative & Positive Test Evidence (`EF-4.4.1`)
Added `EF-4.4.1` in `implementation/broker/test/phase1.test.js`:
- **Negative Cases:** Attempted `POST /subscriptions` with `'pet'`, `'orch'`, `'owner'`, and `'PET'` while Pull Consumers `pet`, `orch`, and `owner` were active at `lastAckedSeq = 1`. All 4 returned HTTP `400` (`RESERVED_CONSUMER_ID`), zero subscriptions were created, and `pet`/`orch`/`owner` remained `entitled: true` at `lastAckedSeq = 1`.
- **Positive Cases:** Registered `'chatgpt-441'` (`201`), transitioned to `EXPIRATION_PENDING`, and unpinned via `POST /subscriptions/:id/unpin` (`200 ok: true`). Verified `pet`, `orch`, and `owner` remained `entitled: true` and `pet` continued contiguous ACK progression.

## 5. Persistence Non-Mutation Confirmation
- Verified before and after all 4 negative `POST /subscriptions` attempts that `subscriptions.json` creation/contents and `consumers.json` file contents remained byte-for-byte identical.

## 6. Full Regression Results & Exit Code
```powershell
Push-Location C:\PROJECT\broker-test; node test\phase1.test.js; $ec = $LASTEXITCODE; Pop-Location; exit $ec
```
- **Exit Code:** `0`
- **Results (28/28 PASS):** `P1-01` through `P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`, `EF-4.1.1`, `EF-4.2`, `EF-4.2.1`, `EF-4.2.2`, `EF-4.3`, `EF-4.3.1`, `EF-4.3.2`, `EF-4.3.3`, `EF-4.4.1`.

## 7. Six-File SHA-256 Mirror Comparison

| File | SHA-256 (`C:\PROJECT\broker-test\` == `implementation/broker/`) | Match |
| --- | --- | --- |
| `README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` | `True` |
| `src/broker.js` | `00BB2782702C9E31639A53EDEEA50AF9182D8132640173F5F6647C2254290ED8` | `True` |
| `src/broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` | `True` |
| `src/store.js` | `7CA98440211BBA4C7CBD366487DE28EEDF0967BB71F588A2DDD4C85221023F00` | `True` |
| `src/webhook.js` | `5134DA840FA232BBBAC7E1B8E7F216D08A177A8835CBB616F195E29815267793` | `True` |
| `test/phase1.test.js` | `75CC12AD419646ED73BBF3F9F16A00782BCB2048A3492A9004A1AB498AEB2179` | `True` |

## 8. Git Commit & Push
- Committed on `main` and pushed to `origin/main` (see completion response for short SHA and push result).

## 9. Unauthorized File Check
- Confirmed via `git status -s` and `git show --stat HEAD` that ONLY `implementation/broker/src/store.js`, `implementation/broker/test/phase1.test.js`, and `reports/agentloop/TASK-EF-4.4.1.md` were modified/added.
