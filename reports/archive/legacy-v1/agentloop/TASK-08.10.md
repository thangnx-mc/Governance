# TASK-08.10 — Final Corrected Phase 1–3 Isolated Test Plan

## 1. Executive Summary

This document is the **final, implementation-ready** isolated test plan for **Phase 1 (Broker + `broker-mcp`)**, **Phase 2 (Antigravity Integration)**, and **Phase 3 (Edge MV3 Extension on a local mock page)**, superseding `TASK-08.8` and `TASK-08.9`.

- **Key corrections applied:**
  1. **Edge MV3 host permissions:** Clarified browser-enforced vs. application-level controls (ports in `host_permissions` are not treated as a standalone security boundary; SW URL validation + Broker Bearer/`Host`/`Origin` + `agentloop-readonly` token isolate ports).
  2. **`chrome.storage.session`:** Accurately defined as **extension-session-scoped in-memory storage** shared across **trusted extension contexts** (Popup + Service Worker under default `TRUSTED_CONTEXTS`), persisting across SW suspension, cleared on browser exit/extension reload, and inaccessible to content scripts/mock-page JS.
  3. **`P3-05` idempotency:** Replaced DOM-marker claims with a **stable `idempotencyKey`** + **mock server deduplication map & `mockSubmitCount`** tested across both crash boundaries (no claim of absolute "exactly-once execution").
  4. **Quota overflow:** Replaced `507` with deterministic **HTTP `429`** back-pressure when `50` non-terminal tasks or the `1 MB` `state/` quota is reached (never auto-deleting `RUNNING`, `CANCELLING`, or `INTERRUPTED` tasks).
  5. **STOP evidence & Antigravity limitation:** Enforced a 4-stage STOP model where `cancel-ack` requires actual worker cessation, UI signals alone never prove termination, and tasks without independently verified termination remain `CANCELLING` or move to `INTERRUPTED` (never `CANCELLED`).
  6. **MCP tool & test-count consistency:** Aligned all `broker-mcp` tool names (`broker_task_state`, `broker_next_task`, `broker_heartbeat`, `broker_report_result`, `broker_cancel_ack`, `broker_cancel_confirm` — all **unverified design proposals** until Phase 1) and reconciled counts (**16 mandatory + 1 optional = 17 total**).

Planning-only task: no code, configurations, MCP registrations, or tests were modified or executed.

---

## 2. Canonical Task State Machine

**8 Canonical States:**
- **Non-terminal:** `AWAITING_APPROVAL`, `QUEUED`, `RUNNING`, `CANCELLING`, `INTERRUPTED`
- **Terminal:** `COMPLETED`, `CANCELLED`, `FAILED`

| From | To | Trigger / Actor | Owner Approval? | Guard / Idempotency |
| :--- | :--- | :--- | :--- | :--- |
| *(none)* | `AWAITING_APPROVAL` | Proposal submitted (`POST /tasks`) | N/A | Duplicate `idempotencyKey` -> `409`; capacity/quota full -> `429` |
| `AWAITING_APPROVAL` | `QUEUED` | Owner approves (`POST /tasks/:id/approve`) | **Yes** | Repeated approve on `QUEUED` -> `200` no-op |
| `QUEUED` | `RUNNING` | Worker/Ext pulls (only if `!paused`) | No | `executionGen += 1`, `leaseExpiresAt = now + 120s` |
| `RUNNING` | `COMPLETED` | Worker/Ext submits result (`POST /tasks/:id/result`) | No | Requires `state === 'RUNNING'` & `executionGen` match; else `409` |
| `RUNNING` | `CANCELLING` | Owner requests `STOP` (`POST /tasks/:id/cancel`) | **Yes** | Repeated `STOP` -> `200` no-op |
| `CANCELLING` | `CANCELLED` | `broker_cancel_ack` + independently verified termination (`broker_cancel_confirm` / HTTP) | No | Requires `executionGen` match & authoritative termination proof; else remains `CANCELLING` -> `INTERRUPTED` |
| `RUNNING` / `CANCELLING` | `INTERRUPTED` | `120s` lease expiry or Broker restart | No | Never auto-retried |
| `INTERRUPTED` | `QUEUED` | Owner re-approves retry | **Yes** | Preserves `taskId`; next pull increments `executionGen` |
| `AWAITING_APPROVAL` / `INTERRUPTED` | `FAILED` / `CANCELLED` | Owner aborts | **Yes** | Terminal |

---

## 3. STOP Confirmation & Lease Recovery Semantics

### Four-Stage STOP Evidence Model
1. **Cancellation requested:** Owner issues `POST /tasks/:id/cancel`; Broker sets `RUNNING -> CANCELLING`. (Establishes `CANCELLING` only.)
2. **Cancellation acknowledged by worker:** Worker ceases its task execution and calls `POST /tasks/:id/cancel-ack` (or `broker_cancel_ack`) with `{ taskId, executionGen }`. Receiving the request alone is insufficient; `cancel-ack` means execution has ceased.
3. **Execution termination independently verified:**
   - **UI indicators are insufficient:** Disappearance of a Stop button, UI turn completion, worker booleans (`terminated: true`), or Owner clicking Stop in UI **must not** independently count as proof of termination.
   - **Phase 3 (Mock-Server Evidence Contract — Design Proposal, Unimplemented Until Phase 3):**
     - When mock server (`127.0.0.1:5762`) accepts a submission, it binds and records `{ mockSessionId, taskId, executionGen, requestId, active }`.
     - After `cancel-ack`, the **Broker directly queries** an authenticated loopback-only mock endpoint (proposed, unimplemented: `GET http://127.0.0.1:5762/mock/status?requestId=<id>` with `Authorization: Bearer <mockToken>`, `Host: 127.0.0.1:5762`).
     - Broker accepts termination **only** if the response confirms `active === false` (`generationState: "STOPPED" | "IDLE"`) **and** `mockSessionId`, `taskId`, `executionGen`, and `requestId` all match the Broker's active task record.
     - *(Mock-server evidence proves mock behavior only and does **not** prove Antigravity runtime behavior.)*
   - **Failure & race behavior (Fail Closed):** If the mock server is unreachable/errors/times out, returns a mismatched `mockSessionId`/`taskId`/`executionGen`/`requestId`, reports `active !== false` (ambiguous), or a newer `executionGen` starts mid-check, Broker **does not** transition to `CANCELLED`; the task stays `CANCELLING` or transitions to `INTERRUPTED` on `120s` lease expiry. Late `POST /tasks/:id/result` calls are rejected with `409 Conflict`.
   - **Antigravity Desktop limitation:** Because Antigravity has **no documented programmatic cancellation API** (`ConversationService` lacks `CancelConversation`), an external Broker cannot independently verify backend turn termination; Antigravity tasks without independent evidence remain `CANCELLING` or become `INTERRUPTED`.
4. **Broker records `CANCELLED`:** Transitions `CANCELLING -> CANCELLED` **only** when execution termination is independently verified; any late `POST /tasks/:id/result` is rejected with `409 Conflict`. **If termination cannot be independently verified** (such as an unconfirmed Antigravity turn), the task **must remain `CANCELLING` or transition to `INTERRUPTED`** on `120s` lease expiry—never mark `CANCELLED` without required evidence.

### Lease & Stale Worker Rejection
- `RUNNING` tasks hold a `120s` lease renewed via `30s` heartbeat (`POST /tasks/:id/heartbeat` / `broker_heartbeat` with `{ taskId, executionGen }`).
- Lease expiry or Broker restart moves `RUNNING` / `CANCELLING` -> `INTERRUPTED`. Stale workers holding an old `executionGen` receive `409 Conflict` on heartbeat, `cancel-ack`, `cancel-confirm`, or `result`.

### `broker-mcp` Tool Inventory (Design Proposal — Unverified Until Phase 1)
All `broker-mcp` tools below are **unverified design proposals** requiring implementation-time schema verification in `P1-04`:
- `broker_task_state`: Read task/queue state (`paused`, `CANCELLING`, `executionGen`).
- `broker_next_task`: Pull next `QUEUED` task (`-> RUNNING`, returns `taskId`, `executionGen`).
- `broker_heartbeat`: Renew `120s` lease for `{ taskId, executionGen }`.
- `broker_report_result`: Submit `COMPLETED` result for `{ taskId, executionGen }`.
- `broker_cancel_ack`: Acknowledge cancellation after ceasing execution (`{ taskId, executionGen }`).
- `broker_cancel_confirm`: Record independently verified termination (`{ taskId, executionGen }`). *(In Antigravity Phase 2, cannot be called without verified termination.)*

---

## 4. Browser vs. Application Security Controls (Edge MV3)

- **Browser-enforced controls:**
  - `permissions: ["storage", "alarms"]` (no `cookies`, `tabs`, `scripting`, `history`).
  - `content_scripts.matches: ["http://127.0.0.1:5762/*"]` (mock page only).
  - `chrome.storage.session` with default `TRUSTED_CONTEXTS` access level: **in-memory extension-session storage** accessible to Popup and Service Worker, persisting across SW `~30s` suspensions, cleared on Edge exit or extension reload, and **inaccessible** to content scripts and mock-page JS.
  - **Limitation:** Chromium `host_permissions` (`http://127.0.0.1:5761/*`) ignores `<path>` and is **not** relied upon as a sole port-isolation boundary (especially for SW WebSockets).
- **Application-level controls:**
  - Owner pastes ephemeral Bearer token into Extension Popup -> stored in `chrome.storage.session` -> SW reads it and sends `Authorization: Bearer <token>` on `http://127.0.0.1:5761` / `ws://127.0.0.1:5761` after validating exact `protocol`, `hostname === '127.0.0.1'`, and `port === '5761'`.
  - Broker enforces Bearer token (`crypto.timingSafeEqual`), `Host: 127.0.0.1:5761`, and `Origin: chrome-extension://<id>`.
  - `agentloop-readonly` (`127.0.0.1:5757`) remains isolated by its own `AGENTLOOP_API_TOKEN`.

---

## 5. Complete Phase 1–3 Test Matrix (16 Mandatory + 1 Optional = 17 Total)

### Dependency Graph
`Phase 1 (P1-01..P1-06: 6 mandatory)` -> `Phase 2 (P2-01..P2-04: 4 mandatory; P2-05: 1 optional)` and `Phase 3 (P3-01..P3-06: 6 mandatory)` (Phase 2 and Phase 3 are independent once Phase 1 passes).

### Phase 1 — Broker + `broker-mcp` (`C:\PROJECT\broker-test`, `127.0.0.1:5761`)
| ID | Preconditions | Steps | PASS / FAIL Criteria | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1-01** | Port `5761` free; `5757`/`5758` untouched. | Start Broker on `127.0.0.1:5761`; inspect `Get-NetTCPConnection`; send `SIGINT`/EOF. | **PASS:** Binds `127.0.0.1:5761` only; exits cleanly. **FAIL:** `0.0.0.0` bind or orphan PID. | Netstat/PID log; stop Broker. | **Yes** |
| **P1-02** | Broker running (`P1-01`). | Send bad/missing Bearer (`401`), bad `Host`/`Origin` (`403`), `>64 KB` body (`413`). | **PASS:** Exact `401`/`403`/`413`. **FAIL:** Any `2xx`. | HTTP status log; none. | **Yes** |
| **P1-03** | Broker running. | Reject `DISCUSS`; run `AWAITING_APPROVAL -> QUEUED -> RUNNING -> COMPLETED`; replay `idempotencyKey`; fill `50` non-terminal tasks and send 51st. | **PASS:** Canonical transitions, `409` on replay, **`429`** on 51st non-terminal task. **FAIL:** Overwrites active task or allows duplicate. | `tasks.json` snapshot; prune test tasks. | **Yes** |
| **P1-04** | Broker running. | Run `broker-mcp` `stdio` (`initialize`, `tools/list`, `broker_task_state`, `broker_next_task`, `broker_heartbeat`, `broker_report_result`, `broker_cancel_ack`, `broker_cancel_confirm`). | **PASS:** Valid JSON-RPC; all 6 proposed broker tools listed and schema-verified. **FAIL:** Non-JSON stdout or missing tool. | JSON-RPC log; close `stdin`. | **Yes** |
| **P1-05** | Task `RUNNING` (`executionGen=1`). | Restart Broker (`-> INTERRUPTED`); send stale `executionGen=1` result (`409`); Owner re-approves (`-> QUEUED`, `executionGen=2`). | **PASS:** No silent retry; stale `executionGen=1` rejected (`409`). **FAIL:** Auto-retry or stale write accepted. | Pre/post `tasks.json`; stop Broker. | **Yes** |
| **P1-06** | Broker running. | Emit >64 KB synthetic logs; verify rotation (`<= 2` files, `<= 128 KB`); grep `state/` for token. | **PASS:** Bounded logs; zero token matches. **FAIL:** Unbounded growth or token leak. | File sizes + grep; reset test logs. | **Yes** |

### Phase 2 — Antigravity Integration (`broker-mcp` in `mcp_config.json`)
| ID | Preconditions | Steps | PASS / FAIL Criteria | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P2-01** | `P1` passed; `mcp_config.json` backed up; `broker-mcp` added; app restarted. | Call `broker_task_state` from Antigravity chat *(tests `TASK-08.7` Area 1)*. | **PASS:** Reaches `127.0.0.1:5761`. **FAIL:** Refused/blocked. | Tool JSON; keep `agentloop-readonly` untouched. | **Yes** |
| **P2-02** | `P2-01` passed; 1 `QUEUED` task. | Pull via `broker_next_task` (`QUEUED -> RUNNING`, `executionGen=1`), report via `broker_report_result` (`COMPLETED`). | **PASS:** Canonical `QUEUED -> RUNNING -> COMPLETED`. **FAIL:** Mismatch. | `tasks.json` + tool output; prune. | **Yes** |
| **P2-03** | `P2-02` passed. | Test `PAUSE` (blocks pull), `STOP` (`RUNNING -> CANCELLING`), `broker_cancel_ack` (`200`), stale `broker_report_result` (`409`), and verify task stays `CANCELLING` -> `INTERRUPTED` on lease expiry without unverified `CANCELLED`. | **PASS:** `broker_cancel_ack` works after `STOP`; stale result returns `409`; **does not** mark `CANCELLED` without verified termination. **FAIL:** `STOP` blocks `broker_cancel_ack`, accepts stale result, or marks `CANCELLED` from UI alone. | Broker log; reset. | **Yes** |
| **P2-04** | `P2-02` passed. | Pull task (`RUNNING`), wait `120s` lease expiry (`-> INTERRUPTED`), verify `broker_next_task` returns empty until Owner re-approves. | **PASS:** Lease expires to `INTERRUPTED`; no silent redelivery. **FAIL:** Silent duplicate pull. | `tasks.json`; prune. | **Yes** |
| **P2-05** *(Optional)* | `P2-01`–`P2-04` passed; disabled by default. | Enable `"builtin": "schedule"` sidecar; observe idle vs. closed Antigravity *(tests `TASK-08.7` Area 4)*. | **PASS:** Document observed behavior. **FAIL:** Uncontrolled spawn. | Sidecar log; disable & delete sidecar. | **Separate** |

### Phase 3 — Edge MV3 Extension (Mock Page `http://127.0.0.1:5762`, Edge `158.0.4370.45`)
| ID | Preconditions | Steps | PASS / FAIL Criteria | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P3-01** | `P1` passed; Edge `158.0.4370.45`; mock page on `5762`. | Load unpacked ext; inspect `edge://extensions` Site Access. | **PASS:** `permissions: ["storage","alarms"]`, `content_scripts` on `5762` only, UI checked. **FAIL:** `chatgpt.com` or broad permissions. | `manifest.json` + UI screenshot; unload after P3. | **Yes** |
| **P3-02** | `P3-01` passed. | Pair Bearer token via Popup into `chrome.storage.session`; run JS on mock page `5762` trying to read token. | **PASS:** Token in extension-session RAM (`TRUSTED_CONTEXTS`); mock JS cannot read it. **FAIL:** Token in DOM/`sessionStorage`/URL/logs. | DevTools console; clear session. | **Yes** |
| **P3-03** | `P3-02` passed. | Connect WS (`20s` ping); terminate SW in `edge://inspect/#service-workers`; wait `30s` `chrome.alarms` wake. | **PASS:** SW wakes on alarm and calls `GET /ext/pending`. **FAIL:** Missed pending task. | SW DevTools + Broker log; none. | **Yes** |
| **P3-04** | `P3-03` passed. | Dispatch synthetic task to mock `5762`; verify `RECEIVED -> SUBMITTED -> SUBMITTED_ACK -> COMPLETED`. | **PASS:** All 4 acks recorded in order. **FAIL:** Missing `SUBMITTED_ACK`. | Broker `tasks.json` + mock log; reset. | **Yes** |
| **P3-05** | `P3-04` passed. | Assign stable `idempotencyKey`; simulate (a) crash between `RECEIVED` & `SUBMITTED`, and (b) timeout/crash after mock server `5762` accepts but before `SUBMITTED_ACK`, replaying same `idempotencyKey`. | **PASS:** Mock server returns cached replay (`replayed: true`) and **`mockSubmitCount === 1`** (idempotent deduplication, not claiming absolute exactly-once). **FAIL:** `mockSubmitCount > 1`. | **Mock server `mockSubmitCount` & replay log**; reset. | **Yes** |
| **P3-06** | `P3-02` passed. | Close/reopen Edge; verify `chrome.storage.session` cleared; restart Broker. | **PASS:** Token cleared on Edge exit; requires re-pair. **FAIL:** Token persists. | Storage check; unload extension. | **Yes** |

---

## 6. Hard Data-Retention & Per-Phase Cleanup Policy

- **Hard Limits:** Max **`50` tasks** in `state/tasks.json`, max **`8 KB`** per task (`summary <= 4 KB`, no full prompt/reply persisted post-completion), max **`2` log files x `64 KB`** (`128 KB` total), **`1 MB` total `state/` cap**, **`7`-day** retention.
- **Overflow Behavior:** On new task creation when `count === 50`, FIFO-prune oldest **terminal** tasks (`COMPLETED`, `CANCELLED`, `FAILED`) only; **never** auto-delete `RUNNING`, `CANCELLING`, or `INTERRUPTED` tasks. If all `50` are non-terminal or `state/` hits `1 MB`, reject with **HTTP `429`**.
- **Per-Phase Cleanup:** After each Phase (even if testing stops early), preserve only minimal synthetic Governance evidence, prune `state/tasks.json` & `state/logs/`, verify `5761`/`5762` closed, restore `mcp_config.json` backup if Phase 2 ran, and unload extension if Phase 3 ran.

---

## 7. Execution Order & Owner Approvals

1. **Owner Approval 1** -> Implement test Broker + `broker-mcp` in `C:\PROJECT\broker-test` -> Execute **Phase 1 (`P1-01`..`P1-06`, 6 mandatory)** -> Governance report.
2. **Owner Approval 2** -> Register `broker-mcp` -> Execute **Phase 2 (`P2-01`..`P2-04`, 4 mandatory)** -> Governance report. *(Optional **`P2-05`** requires **Owner Approval 2b**.)*
3. **Owner Approval 3** -> Load mock-scoped MV3 extension in Edge -> Execute **Phase 3 (`P3-01`..`P3-06`, 6 mandatory)** -> Governance report.

---

## 8. Change Summary & Remaining Limitations (TASK-08.11)

- **Change summary:** Updated `TASK-08.10.md` in place (`TASK-08.11` & `TASK-08.12`) to enforce the 4-stage STOP evidence model, bind Phase 3 termination proof to `{ mockSessionId, taskId, executionGen, requestId }` via a proposed authenticated `GET /mock/status` check (failing closed on unreachable/mismatched/ambiguous responses), align `broker-mcp` tool names (unverified until `P1-04`), and reconcile test counts (`16` mandatory + `1` optional = `17` total).
- **Remaining limitations:** Antigravity Desktop lacks a documented programmatic cancellation API (`CancelConversation`), so Antigravity turn termination cannot be independently verified by an external Broker (tasks remain `CANCELLING` or expire to `INTERRUPTED`); all `broker-mcp` schemas and `GET /mock/status` remain unimplemented design proposals until Phases 1 and 3.
