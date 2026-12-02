# TASK-08.5 — Resolve Antigravity <-> Broker Integration Gaps

## 1. Executive Summary

This report resolves the remaining Antigravity Desktop <-> Local Broker integration gaps in `TASK-08.4` based on verified Antigravity documentation (`conversations/SKILL.md`, `docs/mcp.md`).

- **Key Finding 1 (Antigravity -> Broker):** Direct `localhost` HTTP calls from Antigravity's terminal sandbox can be blocked (`conversations/SKILL.md:43–46`). The only documented, sandbox-clean mechanism for Antigravity Desktop to exchange structured data with a local Broker is a **separate, narrowly scoped `stdio` MCP adapter** (`broker-mcp`), leaving `agentloop-readonly` completely untouched.
- **Key Finding 2 (Broker -> Antigravity):** Antigravity's documented `ConversationService` (`conversations/SKILL.md:50–194`) exposes `CreateConversation`, `ListConversations`, `GetConversation`, `UpdateConversation`, and `DeleteConversation` using per-session shell env vars (`ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`). It has **no documented `SendMessage` or `CancelConversation` endpoint**, and those env vars are not exposed to an external standalone Broker. Therefore, **Antigravity pulls tasks from Broker via `broker-mcp`** (within an active/scheduled turn), rather than Broker pushing unsolicited turns into Antigravity.
- **Recommendation:** **Redesign the Broker <-> Antigravity link in `TASK-08.4` to use a separate `broker-mcp` `stdio` adapter (pull model)** before any prototype is authorized, or retain **manual Owner-triggered Antigravity turns** if `mcp_config.json` must remain single-server (`agentloop-readonly` only).

No code, configurations, MCP registrations, or services were modified or executed.

---

## 2. Verified Facts vs. Unsupported Assumptions

### Verified Facts (with Evidence)
1. **`agentloop-readonly` is read-only:** Exposes only `agentloop_status` (`TASK-7.7`).
2. **Antigravity `stdio` MCP is supported:** `mcp_config.json` supports multiple `stdio` servers (`docs/mcp.md`).
3. **Antigravity `ConversationService` surface (`conversations/SKILL.md:14–194`):**
   - Documents `CreateConversation`, `ListConversations`, `GetConversation`, `UpdateConversation`, `DeleteConversation`.
   - `GetConversation` reports `state.runState` (`RUN_STATE_IDLE | RUN_STATE_RUNNING | RUN_STATE_CANCELLING`).
   - Terminal sandbox may block `localhost` HTTP calls (`Port ... not allowed for HTTP` / `403`).
4. **No `SendMessage` / `CancelConversation` in `ConversationService`:** Neither method is documented in `conversations/SKILL.md`.

### Unsupported Assumptions Removed from `TASK-08.4`
- *Removed assumption:* An external standalone Broker can push tasks into an existing Antigravity conversation over `127.0.0.1` without an active Antigravity turn or `broker-mcp` pull.
- *Removed assumption:* Antigravity Desktop can call `http://127.0.0.1:5760` directly from shell commands without sandbox blocks.

---

## 3. Antigravity <-> Broker Communication & End-to-End Flow

### Mechanism
- **Antigravity <-> Broker:** A separate `stdio` MCP server (`broker-mcp`, **not** `agentloop-readonly`) exposing narrow tools:
  - `broker_next_task` (reads next `QUEUED` / `APPROVED` task from Broker).
  - `broker_report_result` (submits completion summary + `reportPath` to Broker).
  - `broker_task_state` (checks if `CANCELLING` was requested).

### End-to-End Sequence
```mermaid
sequenceDiagram
    participant O as Owner
    participant CG as ChatGPT Web (Edge)
    participant E as Edge MV3 Extension
    participant B as Local Broker (127.0.0.1:5760)
    participant M as broker-mcp (stdio)
    participant AG as Antigravity Desktop

    O->>B: Approve WORK mode for taskId
    B->>E: dispatch_prompt (taskId, requestId, conversationId)
    E->>CG: Submit [[BROKER-REQ:requestId]] + prompt
    CG-->>E: Response complete (stop-button gone + 4s stable)
    E->>B: prompt_result (Bearer + taskId + bounded summary)
    AG->>M: broker_next_task (active/scheduled turn)
    M->>B: GET /tasks/next (Bearer)
    B-->>AG: Task payload
    AG->>AG: Execute approved task -> write Governance report
    AG->>M: broker_report_result (taskId, status, reportPath, summary)
    M->>B: POST /tasks/:id/result (Bearer)
    B->>E: dispatch_prompt (review request to ChatGPT Web)
    E->>CG: Submit -> initiates new ChatGPT Web turn automatically
```

- **ChatGPT turn initiation:** Automated by Edge MV3 Extension clicking Send on the bound `/c/<id>` tab (subject to OpenAI ToS risk).
- **Antigravity turn initiation:** Performed within an active Antigravity conversation (calling `broker_next_task` / waiting) or `/schedule`; external Broker -> Antigravity push is **not** supported without Owner/UI turn initiation.

---

## 4. STOP Semantics (Request vs. Confirmed Cancellation)

| Target | Cancellation Request (`CANCELLING`) | Confirmed Cancellation (`CANCELLED`) |
| :--- | :--- | :--- |
| **ChatGPT Web (Edge)** | Broker sets `state = CANCELLING`, sends `cancel_prompt` to Extension; Extension clicks `button[data-testid="stop-button"]`. | Confirmed only after `stop-button` disappears and composer returns to ready state; Extension reports `CANCELLED` to Broker. |
| **Antigravity Desktop** | Broker sets `state = CANCELLING` and rejects `broker_report_result` writes for that `taskId`; `broker_task_state` returns `CANCELLING`. | **No documented `CancelConversation` API** in `ConversationService`. Confirmed only when the active turn exits cleanly or the Owner clicks **Stop** in Antigravity UI. |

---

## 5. Data Governance (Non-Duplicative, Bounded)

| Store | Exact Contents | Max Size & Retention | Deletion / Recovery |
| :--- | :--- | :--- | :--- |
| **RAM / `chrome.storage.session`** | Broker Bearer token, active `requestId`, transient `<= 64 KB` prompt/reply buffer | Cleared on process/browser exit | Automatic on exit |
| **`state/tasks.json`** | `taskId`, `requestId`, `conversationId`, `state`, timestamps, `promptSha256`, `replySha256`, `summary` (`<= 4 KB`), `reportPath` | Max `50` tasks or `7` days; **no full prompt/reply duplication** after completion | Owner deletes `state/tasks.json` or prunes by `taskId` |
| **`state/logs/broker.log`** | State transitions and error codes only (no tokens, no prompt/reply text) | `64 KB` rotation (`broker.log.1`, max `128 KB`) | Owner deletes `state/logs/` |

---

## 6. Revised Architecture & Recommendation

- **Blockers before any real prototype:**
  1. Adding a second `stdio` MCP (`broker-mcp`) requires Owner approval and a full Antigravity Desktop restart (`TASK-7.5b` finding).
  2. OpenAI Terms of Use risk for ChatGPT Free DOM automation (`TASK-08.3` / `TASK-08.4`).
  3. Lack of external `SendMessage` / `CancelConversation` in `ConversationService` means Antigravity turns remain pull-based (`broker-mcp` / `/schedule` / Owner turn).
- **Clear Recommendation:** **Redesign `TASK-08.4`'s Broker <-> Antigravity link to use `broker-mcp` (pull model)** if proceeding to a prototype; otherwise **use manual fallback** (retaining `agentloop-readonly` only and avoiding DOM automation).
