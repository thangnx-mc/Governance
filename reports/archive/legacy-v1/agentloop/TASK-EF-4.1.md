# TASK-EF-4.1 — Subscription Lifecycle

- **Date:** 2026-12-04
- **Status:** `COMPLETE`
- **Specification Baselines:** `TASK-08.22.md` (`v2.0`), `TASK-EF-4.0.md`, `TASK-EF-4.0.1.md`
- **Local Implementation Workspace:** `C:\PROJECT\broker-test`
- **Published Source Mirror:** `implementation/broker/` in `C:\PROJECT\Governance`
- **Governance Baseline:** `fe20e619b4aa6e20250883ac55aae82b9754531c` (`TASK-EF-4.0.1`)

---

## 1. Implementation Details (`src/store.js`, `src/broker.js`)

- **`subscriptions.json` Envelope:** Implemented `{ schemaVersion: 1, lastSubscriptionSeq, subscriptions, tombstones: [], unpinTransactions: [] }` with atomic `.subscriptions.<pid>.<8hex>.tmp` + `fs.renameSync` persistence, orphan `.subscriptions.*.tmp` startup cleanup, and fail-closed startup validation (`loadSubscriptions()`).
- **Immutable `subscriptionId`:** Generates `sub-<regSeq>-<16hex>` using monotonic `lastSubscriptionSeq` and 64-bit CSPRNG entropy, checked against `subscriptions`, `tombstones`, and `unpinTransactions` before persisting.
- **Recovery Guard:** `registerSubscription()` rejects with `409 UNPIN_RECOVERY_IN_PROGRESS` if `unpinTransactions` contains an active entry for that `consumerId`, and `409 ACTIVE_SUBSCRIPTION_EXISTS` if an entitled subscription already exists for that `consumerId`.
- **Lifecycle Transitions (`transitionSubscription`):** Enforces `ACTIVE <-> OFFLINE` and `ACTIVE/OFFLINE -> EXPIRATION_PENDING`, rejecting invalid transitions and `EXPIRATION_PENDING -> INACTIVE/EXPIRED` (`409 INVALID_SUBSCRIPTION_TRANSITION`, reserved for `EF-4.2`).
- **W1 Retention Accounting (`getMinEntitledWatermark`):**
  - Entitled pull consumers (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING` in `consumers.json`) contribute `lastAckedSeq`.
  - Entitled push subscriptions (`ACTIVE`, `OFFLINE`, `EXPIRATION_PENDING` in `subscriptions.json`) contribute `lastDeliveredSeq`.
  - `INACTIVE` and `EXPIRED` subscriptions do not contribute.
  - `recordSubscriptionDelivery()` advances **only** `lastDeliveredSeq` (never `consumers.json` `lastAckedSeq` and never `ownerAttention`).
- **Secret Redaction & Quota:** `redactSubscription()` strips `secret` (`hasSecret: true`) in all API responses; secrets never appear in `tasks.json`, `events`, or `logs/`. `persistSubscriptions()` enforces `512 KB` Event Foundation sub-cap and `1 MB` `state/` peak `.tmp` quota.

---

## 2. Owner-Only API Contracts (`src/broker.js`)

- `GET /subscriptions` (`owner` only; `403` Worker/Pet) -> `200 { subscriptions }`
- `GET /subscriptions/:id` (`owner` only; `403` Worker/Pet; `404` missing) -> `200 { subscription }`
- `POST /subscriptions` (`owner` only; `403` Worker/Pet; `400` invalid URL/`whsec_` secret; `409` active/unpin-recovery; `429` quota) -> `201 { subscription }`
- `POST /subscriptions/:id/transition` (`owner` only; `403` Worker/Pet; `409` invalid transition) -> `200 { subscription }`

---

## 3. Source-to-Local SHA-256 Correspondence

| Governance Mirror Path | Local Workspace Path | SHA-256 (Exact Byte Match) |
| :--- | :--- | :--- |
| `implementation/broker/README.md` | `C:\PROJECT\broker-test\README.md` | `6BFC753EFDFE90076C7FBB347740E1772A24FE11DC18D58E5328D1A477591BC4` |
| `implementation/broker/src/broker.js` | `C:\PROJECT\broker-test\src\broker.js` | `1F2965093BD5241493E369DC0D7ED481192D64293163552C9253ABB05E37BDDE` |
| `implementation/broker/src/broker-mcp.js` | `C:\PROJECT\broker-test\src\broker-mcp.js` | `650F36E33CEF088A184916D635BD0A32D47876C9F32E5977773B1E8EA43CC70F` |
| `implementation/broker/src/store.js` | `C:\PROJECT\broker-test\src\store.js` | `AE10CA3510B08CA42C3C02C477A0EC13E268EFA3A3B5901DE5194B2D87C312B1` |
| `implementation/broker/test/phase1.test.js` | `C:\PROJECT\broker-test\test\phase1.test.js` | `D4EC96A1C723155C9B72A570F3A1FB68DCE5FA63ABD563075404712BB6B55EC0` |

---

## 4. Regression Results & Limitations

- **Command:** `node test\phase1.test.js` in `C:\PROJECT\broker-test` (exit code `0`)
- **`P1-01`–`P1-13`, `EF-1`, `EF-2`, `EF-2.1`, `EF-3`, `EF-3.4`, `EF-4.1`:** All **PASS**.
- **Remaining Scope / Limitations:** `EF-4.2` (unpin transactions, tombstones, Owner Attention resolution tx) and `EF-4.3` (outbound webhook dispatcher) are intentionally out of scope for `EF-4.1`.
