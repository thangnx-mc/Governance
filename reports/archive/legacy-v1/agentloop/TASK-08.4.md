# TASK-08.4 — Design Minimal Option C Architecture

## 1. Executive Summary

This document specifies a minimal, design-only **Option C** architecture for supervised bidirectional communication between **ChatGPT Web (Free, Microsoft Edge, experimental account)**, a **standalone authenticated Local Broker**, **Antigravity Desktop**, and the existing **AgentLoop read-only MCP (`agentloop-readonly`)**.

- **Recommended Variant:** **Variant 1 (Edge MV3 Extension + Standalone Loopback Broker + Read-Only AgentLoop Adapter)**, keeping `agentloop-readonly` completely unmodified (`TASK-7.7` `CONDITIONAL PASS`).
- **Core Safeguards:** Scoped `https://chatgpt.com/*`-only MV3 extension, explicit single-conversation binding, `64 KB` payload cap, Bearer token paired into `chrome.storage.session` (never `localStorage` or webpage DOM), `DISCUSS / WORK / PAUSE / STOP` state machine, and `7`-day / `50`-task bounded metadata retention.
- **Policy Disclosure:** Automated prompt submission and response reading on ChatGPT Web carries **OpenAI Terms of Use** enforcement risk (rate limits, CAPTCHA, or account suspension), even on a separate experimental Free account.

No code, configurations, extensions, or services were created, modified, or executed.

---

## 2. Architecture Diagram

```mermaid
flowchart LR
    CG["ChatGPT Web Free<br/>(Edge, experimental tab)"] <-->|"DOM + [[BROKER-REQ:id]]"| EXT["Minimal Edge MV3 Extension<br/>(chatgpt.com + 127.0.0.1 only)"]
    EXT <-->|"HTTPS/WS 127.0.0.1:5760<br/>Bearer + Host/Origin + 64KB cap"| BRK["Standalone Local Broker<br/>(Task Queue, State Machine, Audit)"]
    AG["Antigravity Desktop"] <-->|"stdio MCP (unchanged)"| AL["agentloop-readonly<br/>(agentloop_status only)"]
    AG <-->|"Authenticated Local API / CLI<br/>(Supervised Approval Gate)"| BRK
```

---

## 3. Component Responsibilities

| Component | Ownership & Responsibilities | Explicit Boundaries |
| :--- | :--- | :--- |
| **Edge MV3 Extension** | Binds to one explicit `/c/<id>` tab; submits prompts; detects completion (`stop-button` + `4s` settle); returns bounded reply (`<= 64 KB`). | Only `https://chatgpt.com/*` and `http://127.0.0.1:5760/*`; no `cookies`, `history`, workspace scanning, or `GEMINI.md` edits. |
| **Standalone Local Broker** | Owns task queue, `taskId`/`requestId` correlation, `DISCUSS/WORK/PAUSE/STOP` state machine, Bearer auth, deduplication, and `64 KB` rotating audit logs. | Binds `127.0.0.1:5760` only; does not execute shell commands or modify `AgentLoop` source. |
| **`agentloop-readonly` MCP** | Continues serving `agentloop_status` over `stdio` (`TASK-7.7` baseline). | **Unchanged**; no write-capable MCP tools added. |
| **Antigravity Desktop** | Executes approved local tasks; reports results to Owner/Governance; interacts with Broker under Owner supervision. | Requires explicit Owner approval before `WORK` dispatches. |

---

## 4. Message Schemas and Sequence Diagram

### Message Schemas (Max `64 KB` / `65536` bytes per message, strict JSON)
- **Broker -> Extension (`dispatch_prompt`):**
  `{ "type": "dispatch_prompt", "taskId": "uuid", "requestId": "uuid", "conversationId": "c-...", "prompt": "string (<= 65536 bytes)", "mode": "WORK" }`
- **Extension -> Broker (`prompt_result`):**
  `{ "type": "prompt_result", "taskId": "uuid", "requestId": "uuid", "conversationId": "c-...", "status": "COMPLETED | FAILED | INTERRUPTED", "reply": "string (<= 65536 bytes)", "error": "string|null" }`

```mermaid
sequenceDiagram
    participant O as Owner
    participant AG as Antigravity Desktop
    participant B as Local Broker (127.0.0.1:5760)
    participant E as Edge MV3 Extension
    participant C as ChatGPT Web Tab

    O->>B: Approve task (mode=WORK)
    B->>E: dispatch_prompt (taskId, requestId, conversationId)
    E->>C: Insert [[BROKER-REQ:requestId]] + prompt, click Send
    C-->>E: Stream stops + 4s stable + composer ready
    E->>B: prompt_result (Bearer + taskId + reply <= 64KB)
    B-->>AG: Task result ready (audit logged)
```

---

## 5. Security and Threat Model

1. **Loopback & Transport:** Broker binds exclusively to `127.0.0.1:5760` (never `0.0.0.0`).
2. **Authentication & Pairing (Avoiding `localStorage`/Webpage Exposure):**
   - Broker generates a per-session 32-byte random hex token (`crypto.randomBytes(32)`) in memory.
   - Owner pastes the one-time pairing token into the **Extension Popup** (`chrome-extension://` origin, isolated from `chatgpt.com` page JS), which stores it in **`chrome.storage.session`** (RAM-only, cleared on browser exit).
   - Every Broker request requires `Authorization: Bearer <token>` (`crypto.timingSafeEqual`), `Host: 127.0.0.1:5760`, and `Origin` matching `chrome-extension://<id>` (or `https://chatgpt.com` only if sent from isolated content script, though routing via MV3 background service worker keeps `Origin: chrome-extension://<id>` and hides the token from `chatgpt.com` completely).
3. **Why Origin Validation Alone Is Insufficient:** Any local non-browser process can spoof `Origin` headers. Bearer auth + `Host` + `Origin` blocks browser CSRF/DNS-rebinding and unauthenticated local callers.
4. **Windows 11 Home Residual Risk:** Loopback binding and Bearer auth do **not** make the system completely secure—on single-user Windows 11 Home, other processes under the same OS user can still inspect user-owned memory/process environments.
5. **Input Validation, Replay & Rate Limiting:** Strict JSON schema validation, `64 KB` body limit (`413`), `requestId` deduplication (`409` on replay), max `1` active prompt + `6` requests/min, and parent-PID watchdog (`500 ms` `ESRCH` + `stdin` EOF).

---

## 6. Task Lifecycle and State Machine

```text
Modes: DISCUSS (no dispatch) | WORK (Owner-approved) | PAUSE (finish active, no new) | STOP (cancel active)

States: AWAITING_APPROVAL ──(Owner approves)──► QUEUED ──► DISPATCHED ──► STREAMING ──► COMPLETED
                                                   │            │              │
                                                   ▼            ▼              ▼
                                               CANCELLED   INTERRUPTED      FAILED
```

- **Duplicate prevention:** Unique `taskId` + `requestId` persisted atomically in Broker state before dispatch; duplicate `requestId` returns `409`.
- **Tab/Browser/Broker recovery:** Extension checkpoints active `requestId` + `conversationId` in `sessionStorage`; on reload/SW restart, Extension queries Broker `/tasks/<id>` to reconcile before retrying.
- **Audit trail:** Each task records `taskId`, `requestId`, `conversationId`, state transitions, timestamps, SHA-256 of prompt/reply, and Governance report/commit reference.

---

## 7. Data Governance and Storage Policy

| Data Class | Storage Location | Limit / Retention |
| :--- | :--- | :--- |
| **Bearer Token & Streaming Buffer** | RAM + `chrome.storage.session` | Transient; cleared on exit |
| **Task Metadata & Summaries** | Broker `state/tasks.json` | Max `50` tasks or `7` days; max `4 KB` summary; `64 KB` prompt/reply cap |
| **Diagnostic Logs** | Broker `state/logs/broker.log` | `64 KB` rotation (`broker.log.1`, max `128 KB`); **no tokens or raw prompts** |
| **Excluded Data** | Never collected | Cookies, credentials, workspace files, unrelated tabs/conversations |

- **Owner deletion:** Owner can inspect `state/` directly or delete `state/tasks.json` and `state/logs/` without affecting `AgentLoop` or `Governance`.

---

## 8. OpenAI Terms and Operational Risk

- **Terms of Use Risk:** OpenAI's Terms of Use prohibit automated/programmatic extraction of data or output from ChatGPT Web outside the official API. Using DOM automation (or OCR/screenshots) **does not avoid this policy restriction**, and using a separate experimental Free account **does not eliminate** account enforcement risk (rate limits, CAPTCHAs, or account suspension/ban).
- **Not Covered by This Design:** Bypassing CAPTCHAs/anti-bot challenges, multi-account rotation, or unattended autonomous code execution without Owner approval.

---

## 9. Architecture Variant Comparison

| Criterion | Variant 1: Edge Ext + Standalone Broker (Recommended) | Variant 2: Edge Ext + AgentLoop-Integrated Adapter | Variant 3: No Browser Automation (Manual ChatGPT) |
| :--- | :--- | :--- | :--- |
| **Security isolation** | **High** (isolated from `agentloop-readonly`) | Medium (modifies audited `AgentLoop` daemon) | **Highest** (no DOM automation surface) |
| **Complexity & maintenance** | Medium (small standalone Node.js broker + MV3 ext) | Medium-High (merges into `AgentLoop` codebase) | Low |
| **Compatibility w/ Free account** | Yes (DOM-based, subject to ToS risk) | Yes (DOM-based, subject to ToS risk) | Yes (zero ToS risk) |
| **Lifecycle reliability** | Good (independent restart/rollback) | Coupled to `agentloop-readonly` lifecycle | Manual relay required |

---

## 10. Recommended Architecture

**Recommend Variant 1** (Edge MV3 Extension + Standalone `127.0.0.1:5760` Local Broker + unchanged `agentloop-readonly` MCP) **if** the Owner accepts OpenAI ToS risk on the experimental Free account; otherwise retain **Variant 3**.

---

## 11. Phased Prototype / Test Plan (Design Only — Not Executed)

1. **Phase 1 — Static Validation:** Verify manifest permissions (`chatgpt.com` + `127.0.0.1` only) and Broker schema/auth code. *(Owner approval required)*
2. **Phase 2 — Extension-to-Broker Connectivity:** Pair token via Popup (`chrome.storage.session`), verify WebSocket/HTTP health check. *(Owner approval required)*
3. **Phase 3 — Auth & Rejection Tests:** Verify `401` (no/bad token), `403` (bad Host/Origin), `413` (>64 KB), `409` (replay). *(Owner approval required)*
4. **Phase 4 — Single Harmless Message:** Send `"Reply with OK"` in bound experimental `/c/<id>` tab; verify reply. *(Owner approval required)*
5. **Phase 5 — Completion & Duplicate Detection:** Verify `stop-button` + `4s` settle and duplicate `requestId` rejection. *(Owner approval required)*
6. **Phase 6 — AgentLoop Status Correlation:** Confirm `agentloop-readonly` remains `agentloop_status`-only alongside Broker. *(Owner approval required)*
7. **Phase 7 — Pause / Stop & Restart Recovery:** Test `PAUSE`, `STOP`, and tab reload reconciliation. *(Owner approval required)*
8. **Phase 8 — Data Retention & Cleanup:** Verify `64 KB` log rotation, no tokens on disk, and clean rollback. *(Owner approval required)*
9. **Phase 9 — Final Security Review:** Audit all logs, diffs, and Governance report before any broader use. *(Owner approval required)*

*Rollback for all phases:* Unload extension from `edge://extensions`, stop Broker (`Ctrl+C`), remove temporary test directory; `agentloop-readonly` and `Governance` remain untouched.

---

## 12. Unresolved Questions and Owner Decisions

1. Does the Owner accept OpenAI Terms of Use risk on an experimental ChatGPT Free account to proceed to a Phase 1–4 prototype, or prefer Variant 3?
2. Does the Owner prefer Extension Popup pairing (`chrome.storage.session`, zero Registry changes) over Windows Native Messaging (`HKCU` Registry entry)?
3. Should the prototype store brief `<= 4 KB` reply summaries or full bounded `<= 64 KB` replies in `state/tasks.json`?

---

## 13. Actions Requiring Separate Owner Approval

1. Creating the standalone Broker and Edge MV3 extension source directory.
2. Loading the unpacked extension into Microsoft Edge (`edge://extensions`).
3. Starting the Broker process on `127.0.0.1:5760` and pairing it with the experimental ChatGPT Free tab.
4. Executing Phases 1–9 of the test plan.
