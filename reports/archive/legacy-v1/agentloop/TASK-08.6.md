# TASK-08.6 — Validate End-to-End Trigger and Delivery

## 1. Executive Summary

This report resolves the remaining end-to-end trigger, delivery, and recovery gaps from `TASK-08.5` for a supervised **Option C** prototype, leaving `agentloop-readonly` completely unchanged.

- **Task Creation & Approval:** `DISCUSS` turns never create executable work. A task enters `AWAITING_APPROVAL` and transitions to `QUEUED` **only** after explicit Owner approval (`taskId` + `idempotencyKey` deduplication).
- **Broker -> Edge Extension Delivery:** **Hybrid WebSocket + HTTP Catch-up (`GET /ext/pending`)** in the MV3 Service Worker (`20s` heartbeat + `chrome.alarms` `1 min` wake + `sessionStorage` checkpointing), overcoming Edge MV3 `~30s` service-worker suspension.
- **Antigravity Pull Model:** A separate `broker-mcp` (`stdio`) child spawned by `language_server.exe` runs outside the terminal sandbox (verified by `agentloop-readonly` in `TASK-7.5b`/`7.6`) and reliably reaches `127.0.0.1:5760`. Without an active turn, Antigravity requires either an in-turn `schedule` / wait loop or a `"builtin": "schedule"` cron sidecar (`>= 1 min` minimum cadence, creating a new conversation per run).
- **Recommendation:** **Ready for a tightly scoped Phase 1–4 Prototype** (if Owner accepts OpenAI ToS risk on the experimental Free account and `>= 1 min` cron / active-session pull latency); otherwise retain **manual fallback**.

No code, configurations, MCP registrations, or services were modified or executed.

---

## 2. Task Creation, Approval, and Deduplication

| Mode / Gate | Behavior | Prevention of Unintended Execution |
| :--- | :--- | :--- |
| **`DISCUSS`** | ChatGPT <-> Owner/Antigravity exchange ideas; Broker stores nothing executable. | Broker rejects `WORK` dispatch unless `approvedByOwner === true`. |
| **`AWAITING_APPROVAL -> QUEUED`** | Owner explicitly approves a proposed task in Broker UI/CLI (or Governance). | `taskId` (UUIDv4) + `idempotencyKey = SHA256(conversationId + prompt + parentTaskId)`; duplicate returns `409 Conflict`. |
| **`PAUSE`** | Sets Broker `paused = true`; no new `QUEUED` tasks are dispatched. | Active `STREAMING` / `RUNNING` task finishes cleanly. |
| **`STOP`** | Sets `state = CANCELLING` (requested) -> `CANCELLED` (confirmed only after stop-button gone / turn exit). | Blocks further `broker_report_result` writes for that `taskId`. |

---

## 3. Broker -> Edge Extension Delivery (MV3 Lifecycle)

- **Why WebSocket alone is insufficient:** Chromium/Edge MV3 service workers suspend after `~30s` of inactivity.
- **Hybrid Delivery Mechanism:**
  1. **Primary:** MV3 Service Worker holds `ws://127.0.0.1:5760` with `20s` ping/pong keepalive (authenticated via Bearer token from `chrome.storage.session`).
  2. **Recovery / Catch-up:** On SW wake, `chrome.alarms` (`1 min`), or bound-tab focus, SW calls `GET http://127.0.0.1:5760/ext/pending` (Bearer) to pull any unacknowledged `dispatch_prompt` or `cancel_prompt`.
  3. **ACK & Idempotency:** Extension sends `DELIVERED_ACK` (`requestId`) before injecting `[[BROKER-REQ:<requestId>]]` into DOM, and checks `sessionStorage` + DOM markers to prevent duplicate submission.

---

## 4. Antigravity Pull Model & Wake-Up

- **Loopback Access:** `broker-mcp` (`stdio` MCP configured in `mcp_config.json`) runs as a child of `language_server.exe` outside the terminal sandbox (confirmed by `agentloop-readonly` in `TASK-7.5b`/`7.6`), so it can call `http://127.0.0.1:5760` reliably.
- **Obtaining Work Without an Active Turn:**
  - *Method A (Active Supervised Session — Recommended):* Keep one Antigravity conversation open; use `schedule` (`DurationSeconds` / `* * * * *`) or Owner prompt to call `broker_next_task`.
  - *Method B (Cron Sidecar — `automation/SKILL.md`):* `"builtin": "schedule"` (`>= 1 min` cron) launches `agentapi new-conversation` to call `broker_next_task`. **Limitation:** `>= 1 min` minimum latency and creates a new conversation on each tick.
- **Remaining Manual Intervention:** Initial Owner `WORK` approval, starting/restarting Antigravity if closed, and confirming any high-impact local actions.

---

## 5. End-to-End Trigger & Delivery Sequence

```mermaid
sequenceDiagram
    participant O as Owner
    participant B as Broker (127.0.0.1:5760)
    participant E as Edge MV3 Extension
    participant CG as ChatGPT Web (Edge)
    participant M as broker-mcp (stdio)
    participant AG as Antigravity Desktop

    O->>B: 1. Approve task (AWAITING_APPROVAL -> QUEUED)
    B->>E: 2. dispatch_prompt (WS or GET /ext/pending)
    E-->>B: 3. DELIVERED_ACK (requestId)
    E->>CG: 4. Submit [[BROKER-REQ:requestId]] + prompt -> wakes ChatGPT turn
    CG-->>E: 5. stop-button gone + 4s stable + composer ready
    E->>B: 6. prompt_result (COMPLETED, bounded summary)
    AG->>M: 7. broker_next_task (active turn or >=1m schedule)
    M->>B: 8. GET /tasks/next (Bearer)
    B-->>AG: 9. Task payload (state -> RUNNING)
    AG->>AG: 10. Execute approved task -> write Governance report
    AG->>M: 11. broker_report_result (taskId, status, reportPath, summary)
    M->>B: 12. POST /tasks/:id/result -> queues review prompt
    B->>E: 13. dispatch_prompt (review result to ChatGPT Web)
    E->>CG: 14. Submit -> wakes next ChatGPT review turn
```

---

## 6. Failure and Recovery Matrix (Requested vs. Acknowledged vs. Confirmed)

| Failure Scenario | State & Recovery Behavior |
| :--- | :--- |
| **Edge closes or SW suspends** | Active `requestId` stays in `sessionStorage` + Broker `state/tasks.json`; on reopen/wake, SW calls `GET /ext/pending` and reconciles DOM before retrying. |
| **Broker restarts** | Reloads `state/tasks.json`. Any task in `DISPATCHED` (no `DELIVERED_ACK`) moves to `INTERRUPTED`—never silently auto-re-sent without idempotency/Owner check. |
| **Antigravity is inactive** | Completed ChatGPT results remain `QUEUED` in Broker until Antigravity's next `broker_next_task` pull or Owner turn. |
| **Task delivered twice** | Broker rejects duplicate `requestId` (`409`); Extension checks `sessionStorage` + `[[BROKER-REQ:<id>]]` in DOM before clicking Send. |
| **ChatGPT / Antigravity timeout** | Extension reports `FAILED` after `180s`–`600s` (no infinite retries); Broker marks `FAILED` and awaits Owner review. |

---

## 7. Recommendation

- **Recommendation:** **Proceed to a tightly scoped Phase 1–4 Prototype (Redesign Applied)** using the Hybrid WS + HTTP catch-up Edge extension and `broker-mcp` pull model—**only** if the Owner accepts OpenAI ToS risk on the experimental Free account and `>= 1 min` / active-turn Antigravity pull latency. Otherwise, retain **manual fallback** (`agentloop-readonly` only).
