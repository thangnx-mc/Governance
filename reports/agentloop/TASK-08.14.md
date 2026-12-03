# TASK-08.14 — Harden Phase 1 STOP Verification and Concurrency

## 1. Executive Summary

Hardened the STOP evidence trust boundary in `C:\PROJECT\broker-test` and verified all existing (`P1-01`–`P1-06`), STOP race (`P1-07`), and storage-limit (`P1-08`) tests (**8/8 PASS**).

- **Trust boundary fixed:** Caller-supplied `evidence` in `POST /tasks/:id/cancel-confirm` / `broker_cancel_confirm` is **ignored completely**. Without a Broker-owned internal `terminationVerifier` (Phase 1 default), `cancel-confirm` fails closed with **`409 Conflict`**, keeping the task in `CANCELLING` (or `INTERRUPTED` on lease expiry).
- **Atomic commit:** Even when an internal `terminationVerifier` is configured (in race tests or future Phase 3), `store.confirmCancel()` re-checks `state === 'CANCELLING'`, `executionGen === expectedGen`, and `verifierResult` synchronously before committing `CANCELLED`.
- **Scope preserved:** `agentloop-readonly` (`5757`/`5758`), `AgentLoop` source, Antigravity `mcp_config.json`, and `chatgpt.com` remain untouched.

---

## 2. STOP Trust Boundary & Future Phase 3 Verifier Integration

- **Current Phase 1 ownership:** `src/broker.js` accepts an internal `options.terminationVerifier` callback (never exposed via HTTP or MCP). When absent (`null`), `POST /tasks/:id/cancel-confirm` returns `409 Conflict` (`"Independent termination verifier is unavailable; task remains non-terminal."`) regardless of any caller-forged `{ verified: true, source: "backend_verifier" }`.
- **Atomic transition (`src/store.js` `confirmCancel()`):** After `await terminationVerifier(...)` returns, `store.confirmCancel()` runs in a single synchronous JS turn with no `await` between checking `task.state === 'CANCELLING'`, `task.executionGen === expectedGen`, `verifierResult.verified === true && verifierResult.active === false`, matching `taskId`/`executionGen`/`requestId`, and calling atomic `persist()`.
- **Future Phase 3 integration (not implemented here):** Phase 3 will supply an internal `terminationVerifier` in `startBroker({ terminationVerifier })` that directly queries `GET http://127.0.0.1:5762/mock/status?requestId=<id>` using the Broker's own mock-status Bearer token.

---

## 3. Modified Files (`C:\PROJECT\broker-test`)

- `src\store.js`: Replaced caller-trusted `evidence.source` check in `confirmCancel()` with strict internal `verifierResult` validation (`verified === true && active === false` + ID/gen checks).
- `src\broker.js`: Added `options.terminationVerifier` gate on `POST /tasks/:id/cancel-confirm`; ignores `body.evidence`; fails closed (`409`) when no internal verifier is configured.
- `src\broker-mcp.js`: Updated `broker_cancel_confirm` description (kept exact 6-tool inventory and schemas unchanged).
- `test\phase1.test.js`: Updated `P1-03` to assert caller-forged `backend_verifier` returns `409`, and added `P1-07` (race/concurrency) and `P1-08` (storage limits).

---

## 4. Test Execution Results (`node C:\PROJECT\broker-test\test\phase1.test.js`)

| Test ID | Scope & Measured Evidence | Result |
| :--- | :--- | :--- |
| **P1-01** | `127.0.0.1:5761` bind, `GET /health` `200`, clean shutdown, port closed. | **PASS** |
| **P1-02** | `401` (no/bad Bearer), `403` (bad `Host`, present `Origin`), `413` (`65 KB` > `64 KB`). | **PASS** |
| **P1-03** | `DISCUSS` `400`, `idempotencyKey` `409`, caller-forged `backend_verifier` `409` (remains `CANCELLING`), `50`-task `429` back-pressure. | **PASS** |
| **P1-04** | `broker-mcp` `stdio` `initialize`, `tools/list` (6 tools), `broker_task_state`. | **PASS** |
| **P1-05** | Broker restart -> `INTERRUPTED`, stale `executionGen=1` `409`, Owner re-approval -> `executionGen=2` `COMPLETED`. | **PASS** |
| **P1-06** | `broker.log` + `broker.log.1` (`<= 2` files, each `<= 64 KB`), zero token persistence. | **PASS** |
| **P1-07** *(New)* | (a) Two concurrent `cancel-confirm` calls -> `[200, 409]`; (b) `executionGen` `1 -> 2` mid-verification -> stale `gen=1` `409`, `gen=2` stays `CANCELLING`; (c) lease expiry to `INTERRUPTED` mid-verification -> `409`, stays `INTERRUPTED`; (d) mismatched `requestId` -> `409`. | **PASS** |
| **P1-08** *(New)* | (a) `9,000`-byte UTF-8 task metadata (`> 8,192` bytes) -> `413`; (b) FIFO prune removes `COMPLETED` while preserving `INTERRUPTED` and `CANCELLING`; (c) `1,072,253`-byte `state/` (`> 1 MB`) -> `429`. | **PASS** |

---

## 5. Cleanup & Port Verification

- Temp test directories under `os.tmpdir()` were deleted in `finally`.
- `Get-NetTCPConnection -LocalPort 5761 -State Listen` returned `0` listeners after test completion.
- Ports `5757` and `5758` (`agentloop-readonly`) were never touched.
