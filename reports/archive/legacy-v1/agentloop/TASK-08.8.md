# TASK-08.8 — Isolated Test Plan for Phase 1–3

## 1. Executive Summary

This document defines an isolated, evidence-based test plan for **Phase 1 (Broker + `broker-mcp`)**, **Phase 2 (Antigravity Integration)**, and **Phase 3 (Edge MV3 Extension on a local mock page)**.

- **Strict Isolation:** Uses dedicated workspace `C:\PROJECT\broker-test` and dedicated loopback port `127.0.0.1:5761` (mock target page on `127.0.0.1:5762` for Phase 3), leaving `agentloop-readonly` (`5757`/`5758`), `C:\PROJECT\Governance`, and `chatgpt.com` completely untouched.
- **Planning-Only:** No code, configurations, MCP registrations, or tests were modified or executed in TASK-08.8.

---

## 2. Dependency Graph

```mermaid
flowchart LR
    P1["Phase 1: Broker + broker-mcp<br/>(P1-01 to P1-06)"] --> P2["Phase 2: Antigravity Pull & STOP<br/>(P2-01 to P2-05)"]
    P1 --> P3["Phase 3: Edge MV3 on Mock Page<br/>(P3-01 to P3-06)"]
```

- **Independent tracks:** Once Phase 1 passes, **Phase 2** and **Phase 3** can execute independently in any order. Within Phase 1, `P1-01` and `P1-02` precede `P1-03`–`P1-06`.

---

## 3. Phase 1–3 Test Matrix

### Phase 1 — Broker + `broker-mcp` (Local Harness, No Antigravity/Edge Required)
| ID | Preconditions | Steps | Expected Result & PASS/FAIL | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1-01** | Ports `5761` free; `C:\PROJECT\broker-test` created. | Start Broker on `127.0.0.1:5761`; check `Get-NetTCPConnection`; send `SIGINT`/EOF. | **PASS:** Listens only on `127.0.0.1:5761`, closes cleanly on exit. **FAIL:** Binds `0.0.0.0` or leaves orphan PID. | Netstat/PID log; stop process. | **Required** |
| **P1-02** | Broker running (`P1-01`) with ephemeral Bearer token. | Send no/bad token (`401`), bad `Host`/`Origin` (`403`), `>64 KB` body (`413`). | **PASS:** Exact `401`/`403`/`413` responses. **FAIL:** Any `2xx` on invalid request. | HTTP status log; none. | **Required** |
| **P1-03** | Broker running. | Submit `DISCUSS` (rejected), create `AWAITING_APPROVAL`, approve, pull, complete; replay same `taskId`. | **PASS:** Only approved task queues; replay returns `409`. **FAIL:** Unapproved dispatch or duplicate queue. | `state/tasks.json` snapshot; prune test task. | **Required** |
| **P1-04** | Broker running. | Spawn `broker-mcp` via `stdio`; run `initialize`, `tools/list`, `broker_next_task`, `broker_report_result`. | **PASS:** Valid JSON-RPC; only broker tools listed. **FAIL:** Non-JSON on stdout or missing tool. | JSON-RPC transcript; close `stdin`. | **Required** |
| **P1-05** | `P1-03` task in `DISPATCHED`. | Restart Broker; inspect `state/tasks.json`. | **PASS:** Task reconciles to `INTERRUPTED` (no auto-resend). **FAIL:** Silent re-dispatch or data loss. | Pre/post `tasks.json`; stop Broker. | **Required** |
| **P1-06** | Broker running. | Emit >64 KB of synthetic log events; grep `state/` for Bearer token. | **PASS:** `broker.log` rotates at `64 KB`; zero token matches. **FAIL:** Unbounded log or token leak. | File sizes + grep output; clear test logs. | **Required** |

### Phase 2 — Antigravity Integration (Requires Separate `broker-mcp` Registration)
| ID | Preconditions | Steps | Expected Result & PASS/FAIL | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P2-01** | `P1` passed; `broker-mcp` backed up & added to `mcp_config.json`; app restarted. | Call `broker_task_state` from Antigravity chat *(verifies `TASK-08.7` Area 1)*. | **PASS:** `broker-mcp` reaches `127.0.0.1:5761` outside sandbox. **FAIL:** Connection refused/blocked. | Tool JSON output; keep `agentloop-readonly` untouched. | **Required** |
| **P2-02** | `P2-01` passed; 1 synthetic approved task queued. | Call `broker_next_task`, then `broker_report_result` with synthetic summary. | **PASS:** Task transitions `QUEUED -> RUNNING -> COMPLETED`. **FAIL:** State mismatch or error. | `tasks.json` + tool output; prune task. | **Required** |
| **P2-03** | `P2-02` passed. | Set Broker `PAUSE`; queue task (verify not pulled). Set `STOP` (`CANCELLING`), verify `broker_report_result` rejected. | **PASS:** `PAUSE` blocks new pull; `STOP` blocks result write. **FAIL:** Pulls while paused or accepts cancelled write. | Broker HTTP/MCP log; reset flags. | **Required** |
| **P2-04** | `P2-02` passed. | Pull task, simulate interrupted turn without reporting; call `broker_next_task` again. | **PASS:** Does not duplicate-deliver `RUNNING` task. **FAIL:** Second pull receives same task. | `tasks.json`; mark test task closed. | **Required** |
| **P2-05** | `P2-01` passed; optional `"builtin": "schedule"` sidecar enabled. | Observe cron trigger when Antigravity is idle vs. closed *(verifies `TASK-08.7` Area 4)*. | **PASS:** Document actual behavior (idle vs. closed). **FAIL:** Uncontrolled conversation spawn. | Sidecar log + conversation list; disable/delete sidecar. | **Required** |

### Phase 3 — Edge MV3 Extension (Local Mock Page `http://127.0.0.1:5762`, NO `chatgpt.com`)
| ID | Preconditions | Steps | Expected Result & PASS/FAIL | Evidence & Cleanup | Approval |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P3-01** | `P1` passed; mock HTML page on `127.0.0.1:5762`. | Load unpacked MV3 extension in Edge (`edge://extensions`); verify permissions exclude `chatgpt.com` for Phase 3. | **PASS:** Loads cleanly, scoped to `127.0.0.1:5761–5762`. **FAIL:** Broad host permissions. | `manifest.json` + Edge extensions screenshot; unload after Phase 3. | **Required** |
| **P3-02** | `P3-01` passed. | Pair Bearer token via Popup into `chrome.storage.session`; run script on mock page trying to read token. | **PASS:** Token stored in RAM; webpage JS cannot read it. **FAIL:** Token visible in page `sessionStorage`/DOM. | DevTools console check; clear session. | **Required** |
| **P3-03** | `P3-02` passed. | Connect WS (`20s` ping); terminate/suspend SW in `edge://serviceworker-internals`; trigger `chrome.alarms` (`30s`). | **PASS:** SW wakes on alarm and calls `GET /ext/pending`. **FAIL:** Missed pending task after SW sleep. | SW log + Broker access log; none. | **Required** |
| **P3-04** | `P3-03` passed. | Dispatch synthetic task to mock page; verify `RECEIVED -> SUBMITTED -> COMPLETED` transitions. | **PASS:** Mock DOM receives `[[BROKER-REQ:<id>]]` and returns reply. **FAIL:** Missing ACK state. | Broker `tasks.json` + mock DOM log; reset mock. | **Required** |
| **P3-05** | `P3-04` passed. | Inject `[[BROKER-REQ:<id>]]` into mock DOM, simulate crash before `SUBMITTED_ACK`, reload page. | **PASS:** Extension detects DOM marker and avoids duplicate send. **FAIL:** Sends prompt twice. | Mock DOM message count (`=== 1`); reset. | **Required** |
| **P3-06** | `P3-02` passed. | Close and reopen Edge; check `chrome.storage.session`; restart Broker. | **PASS:** Session token cleared on Edge exit; requires re-pair. **FAIL:** Token persists across browser restart. | Storage inspection; unload extension. | **Required** |

---

## 4. Security and Data-Retention Controls

- **Ports:** `127.0.0.1:5761` (Test Broker), `127.0.0.1:5762` (Phase 3 Mock Page). Ports `5757`/`5758` (`agentloop-readonly`) remain untouched.
- **Credentials:** Ephemeral 32-byte random hex token generated per test run; never reused from `agentloop-readonly` or committed.
- **Payloads & Retention:** Synthetic strings only (`<= 64 KB`); `broker.log` rotates at `64 KB`; `C:\PROJECT\broker-test\state` deleted only at final Phase 3 teardown after saving Governance report.
- **Rollback:** Stop Broker (`Ctrl+C`), unload extension from `edge://extensions`, restore `mcp_config.json` backup if Phase 2 ran, disable any test sidecar, verify `5761`/`5762` closed and `5757`/`5758` unaffected.

---

## 5. Required Owner Approvals

Separate explicit Owner approval is required before:
1. Implementing the test Broker + `broker-mcp` in `C:\PROJECT\broker-test` and executing **Phase 1**.
2. Backing up `mcp_config.json`, registering `broker-mcp` (and optionally a test schedule sidecar), restarting Antigravity, and executing **Phase 2**.
3. Creating the mock-scoped MV3 extension, loading it in Microsoft Edge, and executing **Phase 3**.

---

## 6. Risks & Unresolved Assumptions

1. **Documented vs. Unverified:** `broker-mcp` reachability to `127.0.0.1:5761` (`P2-01`) and `"builtin": "schedule"` behavior when Antigravity is closed/logged out (`P2-05`) are **unverified** until Phase 2 runs.
2. **Phase 3 Scope Boundary:** Phase 3 tests MV3 transport/state/recovery on a local mock page only; real `chatgpt.com` DOM selectors and OpenAI ToS risk remain out of scope until Phase 4.

---

## 7. Final Recommendation on Prototype Execution Order

Execute strictly in order: **Phase 1 (`P1-01`..`P1-06`) -> Phase 2 (`P2-01`..`P2-05`) -> Phase 3 (`P3-01`..`P3-06`)**, with a Governance checkpoint after each phase before requesting approval for the next.
