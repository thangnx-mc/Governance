# TASK-08.9 — Corrected and Hardened Isolated Test Plan (Phase 1–3)

## 1. Executive Summary & Summary of Corrections

This document supersedes the draft plan in `reports/agentloop/TASK-08.8.md` (which is preserved unmodified for history) by resolving eight technical and security gaps:

1. **Unified 8-state machine:** Eliminated `DISPATCHED` in favor of `QUEUED -> RUNNING` with `executionGen` and `leaseExpiresAt`.
2. **Corrected STOP semantics:** Separated `PAUSE`, cancel request (`CANCELLING`), worker `cancel-ack`, confirmed `CANCELLED`, and stale-result rejection (`409` on `executionGen` or state mismatch).
3. **Lease & recovery semantics:** Added `120s` lease + `30s` heartbeat, `RUNNING -> INTERRUPTED` on expiry/restart, and explicit Owner re-approval for retry (`executionGen + 1`).
4. **Edge MV3 permissions:** Documented Chromium port-matching behavior, scoped `permissions` to `["storage", "alarms"]`, `host_permissions` to `["http://127.0.0.1:5761/*"]`, `content_scripts` to `["http://127.0.0.1:5762/*"]`, and added `P3-01` Edge UI verification.
5. **Improved `P3-05` duplicate test:** Defined `RECEIVED -> SUBMITTED -> SUBMITTED_ACK -> COMPLETED` and used a **mock server-side submission counter (`mockSubmitCount === 1`)** rather than DOM markers alone, without claiming absolute "exactly-once" guarantees.
6. **Verified Edge SW test method:** Recorded installed Edge version `158.0.4370.45` and replaced `edge://serviceworker-internals` with **`edge://inspect/#service-workers`** / **DevTools -> Application -> Service Workers**.
7. **Hard data-retention limits:** `50` tasks max, `8 KB` per task, `64 KB` log rotation x `2` files (`128 KB` max), `1 MB` workspace `state/` cap, `7`-day retention, and per-phase cleanup.
8. **Separated `P2-05` (`builtin: schedule`):** Isolated as an optional, disabled-by-default sub-experiment requiring separate Owner approval.

Planning-only task: no code, configurations, MCP registrations, or tests were modified or executed.

---

## 2. Canonical Task State Machine

**States (8 total):**
- Non-terminal: `AWAITING_APPROVAL`, `QUEUED`, `RUNNING`, `CANCELLING`, `INTERRUPTED`
- Terminal: `COMPLETED`, `CANCELLED`, `FAILED`

| From | To | Trigger / Actor | Owner Approval? | Idempotency / Guard |
| :--- | :--- | :--- | :--- | :--- |
| *(none)* | `AWAITING_APPROVAL` | Proposal created (Broker/Owner) | N/A | Duplicate `idempotencyKey` -> `409` |
| `AWAITING_APPROVAL` | `QUEUED` | Owner approves (`WORK`) | **Yes** | Repeated approve on `QUEUED` -> `200` no-op |
| `QUEUED` | `RUNNING` | Worker/Ext pulls (if `!paused`) | No | Sets `executionGen += 1`, `leaseExpiresAt = now + 120s` |
| `RUNNING` | `COMPLETED` | Worker/Ext submits result | No | Requires `state === 'RUNNING'` & matching `executionGen`; else `409` |
| `RUNNING` | `CANCELLING` | Owner requests `STOP` | **Yes** | Repeated `STOP` -> `200` no-op |
| `CANCELLING` | `CANCELLED` | Worker `cancel-ack` + `cancel-confirm` | No | Requires matching `executionGen`; stale result -> `409` |
| `RUNNING` / `CANCELLING` | `INTERRUPTED` | Lease expiry (`120s`) or Broker restart | No | Never auto-retried |
| `INTERRUPTED` | `QUEUED` | Owner re-approves retry | **Yes** | Preserves `taskId`; next pull gets `executionGen + 1` |
| `AWAITING_APPROVAL` / `INTERRUPTED` | `FAILED` / `CANCELLED` | Owner aborts | **Yes** | Terminal |

---

## 3. STOP, Lease, and Recovery Semantics

1. **Reject new pulls (`PAUSE`):** `paused = true` causes `broker_next_task` / `GET /ext/pending` to return empty while active `RUNNING` tasks finish.
2. **Request cancellation (`STOP`):** `POST /tasks/:id/cancel` transitions `RUNNING -> CANCELLING`.
3. **Acknowledge cancellation:** Worker calls `POST /tasks/:id/cancel-ack` with `{ taskId, executionGen }` (explicitly **allowed** in `CANCELLING` when `executionGen` matches).
4. **Confirm termination:** Worker calls `POST /tasks/:id/cancel-confirm` (`CANCELLING -> CANCELLED`) only after `stop-button` is gone (Extension) or turn exits (Antigravity). Note: Antigravity Desktop has **no** documented programmatic `CancelConversation` API (`TASK-08.5`).
5. **Reject stale completions:** `POST /tasks/:id/result` with mismatched `executionGen` or `state !== 'RUNNING'` returns `409 Conflict`.
6. **Leases:** `RUNNING` tasks hold a `120s` lease renewed via `30s` heartbeat. Expiry or Broker restart transitions `RUNNING -> INTERRUPTED`; retry requires explicit Owner approval (`INTERRUPTED -> QUEUED`).

---

## 4. Corrected 17-Test Matrix

### Phase 1 — Broker + `broker-mcp` (`127.0.0.1:5761`)
| ID | Preconditions | Steps | PASS / FAIL Criteria | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1-01** | Port `5761` free; `5757`/`5758` untouched. | Start Broker on `127.0.0.1:5761`; check `Get-NetTCPConnection`; send `SIGINT`/EOF. | **PASS:** Binds `127.0.0.1:5761` only; exits cleanly. **FAIL:** `0.0.0.0` bind or orphan PID. | Netstat/PID log; stop Broker. | **Yes** |
| **P1-02** | Broker running (`P1-01`). | Send bad/missing Bearer (`401`), bad `Host`/`Origin` (`403`), `>64 KB` body (`413`). | **PASS:** Exact `401`/`403`/`413`. **FAIL:** Any `2xx`. | HTTP status log; none. | **Yes** |
| **P1-03** | Broker running. | Reject `DISCUSS`; run `AWAITING_APPROVAL -> QUEUED -> RUNNING -> COMPLETED`; replay `idempotencyKey`. | **PASS:** Canonical transitions + `409` on replay. **FAIL:** Unapproved queue or duplicate. | `tasks.json` snapshot; prune test task. | **Yes** |
| **P1-04** | Broker running. | Run `broker-mcp` `stdio` (`initialize`, `tools/list`, `broker_next_task`, `broker_report_result`, `cancel-ack`). | **PASS:** Valid JSON-RPC; only broker tools. **FAIL:** Non-JSON stdout. | JSON-RPC log; close `stdin`. | **Yes** |
| **P1-05** | Task `RUNNING` (`executionGen=1`). | Restart Broker; verify `RUNNING -> INTERRUPTED`; attempt stale `executionGen=1` result (`409`); Owner re-approves -> `QUEUED` (`executionGen=2`). | **PASS:** No silent retry; stale `executionGen=1` rejected (`409`). **FAIL:** Auto-retry or stale write accepted. | Pre/post `tasks.json`; stop Broker. | **Yes** |
| **P1-06** | Broker running. | Emit >64 KB synthetic logs; verify rotation (`<= 2` files, `<= 128 KB`); grep `state/` for token. | **PASS:** Bounded logs; zero token matches. **FAIL:** Unbounded growth or token leak. | File sizes + grep; reset test logs. | **Yes** |

### Phase 2 — Antigravity Integration (`broker-mcp` in `mcp_config.json`)
| ID | Preconditions | Steps | PASS / FAIL Criteria | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P2-01** | `P1` passed; `mcp_config.json` backed up; `broker-mcp` added; app restarted. | Call `broker_task_state` from Antigravity chat *(tests `TASK-08.7` Area 1)*. | **PASS:** Reaches `127.0.0.1:5761`. **FAIL:** Refused/blocked. | Tool JSON; keep `agentloop-readonly` untouched. | **Yes** |
| **P2-02** | `P2-01` passed; 1 `QUEUED` task. | Pull via `broker_next_task` (`QUEUED -> RUNNING`, `executionGen=1`), report via `broker_report_result` (`COMPLETED`). | **PASS:** Canonical `QUEUED -> RUNNING -> COMPLETED`. **FAIL:** Mismatch. | `tasks.json` + tool output; prune. | **Yes** |
| **P2-03** | `P2-02` passed. | Test `PAUSE` (blocks pull), `STOP` (`RUNNING -> CANCELLING`), `cancel-ack` (accepted), stale `result` (`409`), `cancel-confirm` (`CANCELLED`). | **PASS:** `cancel-ack` works after `STOP`; stale `result` returns `409`. **FAIL:** `STOP` blocks `cancel-ack` or accepts stale result. | Broker HTTP/MCP log; reset. | **Yes** |
| **P2-04** | `P2-02` passed. | Pull task (`RUNNING`), wait `120s` lease expiry (`-> INTERRUPTED`), verify `broker_next_task` returns empty until Owner re-approves. | **PASS:** Lease expires to `INTERRUPTED`; no silent redelivery. **FAIL:** Silent duplicate pull. | `tasks.json` timestamps; prune. | **Yes** |
| **P2-05** *(Optional)* | `P2-01`–`P2-04` passed; disabled by default. | Enable `"builtin": "schedule"` sidecar; observe idle vs. closed Antigravity *(tests `TASK-08.7` Area 4)*. | **PASS:** Document observed behavior. **FAIL:** Uncontrolled spawn. | Sidecar log; disable & delete sidecar. | **Separate** |

### Phase 3 — Edge MV3 Extension (Mock Page `http://127.0.0.1:5762`, Edge `158.0.4370.45`)
| ID | Preconditions | Steps | PASS / FAIL Criteria | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P3-01** | `P1` passed; Edge `>= 120` (`158.0.4370.45`); mock page on `5762`. | Load unpacked ext; inspect `edge://extensions` Site Access for `127.0.0.1:5761` & `5762`. | **PASS:** `permissions: ["storage","alarms"]`; port scope verified in UI. **FAIL:** `chatgpt.com` or broad permissions. | `manifest.json` + UI screenshot; unload after P3. | **Yes** |
| **P3-02** | `P3-01` passed. | Pair Bearer token via Popup into `chrome.storage.session`; run JS on mock page `5762` trying to read token. | **PASS:** Token in SW RAM only; mock page JS cannot read it. **FAIL:** Token in DOM/`sessionStorage`. | DevTools console; clear session. | **Yes** |
| **P3-03** | `P3-02` passed. | Connect WS (`20s` ping); terminate SW in `edge://inspect/#service-workers`; wait `30s` `chrome.alarms` wake. | **PASS:** SW wakes on alarm and calls `GET /ext/pending`. **FAIL:** Missed pending task. | SW DevTools log + Broker log; none. | **Yes** |
| **P3-04** | `P3-03` passed. | Dispatch synthetic task to mock `5762`; verify `RECEIVED -> SUBMITTED -> SUBMITTED_ACK -> COMPLETED`. | **PASS:** All 4 acks recorded in order. **FAIL:** Missing `SUBMITTED_ACK`. | Broker `tasks.json` + mock log; reset. | **Yes** |
| **P3-05** | `P3-04` passed. | Simulate crash between `SUBMITTED` and `SUBMITTED_ACK`; reload mock page; verify mock server `mockSubmitCount === 1`. | **PASS:** DOM marker check prevents resend; **`mockSubmitCount === 1`**. **FAIL:** `mockSubmitCount > 1`. | **Mock server counter** + DOM log; reset. | **Yes** |
| **P3-06** | `P3-02` passed. | Close/reopen Edge; verify `chrome.storage.session` cleared; restart Broker. | **PASS:** Token cleared on Edge exit; requires re-pair. **FAIL:** Token persists. | Storage check; unload extension. | **Yes** |

---

## 5. Edge MV3 Permission & Runtime Assumptions

- **Match patterns (`developer.chrome.com`):** Omitting `<port>` matches `:*`; `<path>` is ignored in `host_permissions`. Specifying `http://127.0.0.1:5761/*` restricts the pattern to port `5761`, **but** `P3-01` must verify Edge `158.0.4370.45` enforces it in `edge://extensions`. Regardless, Broker Bearer auth + `Host` + `Origin` + `agentloop-readonly`'s `AGENTLOOP_API_TOKEN` remain the primary security boundary.
- **SW Inspection:** Verified supported method is `edge://inspect/#service-workers` (**Terminate**) and DevTools **Application -> Service Workers**.

---

## 6. Hard Data-Retention & Cleanup Policy

- **Max tasks in `state/tasks.json`:** `50` tasks (FIFO prune oldest terminal tasks; `507` if `50` incomplete tasks exist).
- **Max task metadata size:** `8 KB` per task (`summary <= 4 KB`, no full prompt/reply retained post-completion).
- **Max logs:** `64 KB` per file, `2` files max (`broker.log` + `broker.log.1` = `128 KB` cap).
- **Max workspace `state/` size:** `1 MB` hard cap; `7`-day retention for all test tasks.
- **Per-phase cleanup:** Even if testing stops after Phase 1 or Phase 2, preserve only minimal synthetic Governance evidence, prune `state/tasks.json` & `state/logs/`, verify `5761`/`5762` closed, and restore `mcp_config.json` if modified.

---

## 7. Execution Order & Owner Approval Boundaries

1. **Phase 1 (`P1-01`..`P1-06`)** -> Governance checkpoint -> **Explicit Owner approval**
2. **Phase 2 (`P2-01`..`P2-04`)** (and optional **`P2-05`** only with separate approval) -> Governance checkpoint -> **Explicit Owner approval**
3. **Phase 3 (`P3-01`..`P3-06`)** -> Governance checkpoint.
