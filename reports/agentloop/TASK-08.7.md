# TASK-08.7 — Verify Critical Runtime Assumptions Before Prototype

## 1. Executive Summary

Independent verification of the six unresolved technical assumptions from `TASK-08.6` establishes that **Option C is ready only for isolated component tests**, not yet for a full end-to-end autonomous prototype.

- **Verified:** Edge MV3 `30s` SW timeout + Chrome `116+` WebSocket keepalive, `chrome.alarms` `30s` minimum (`Chrome 120+`), `chrome.storage.session` isolation from webpage JS, `agentapi.bat` presence at `C:\Users\nguye\.gemini\antigravity\bin\agentapi.bat`, and `automation/SKILL.md` `"builtin": "schedule"` schema.
- **Unverified (Requires Isolated Runtime Test):** Whether a *new* `broker-mcp` `stdio` process launched by `language_server.exe` can access `127.0.0.1:5760`, and whether `"builtin": "schedule"` sidecars execute when Antigravity Desktop is closed, suspended, or logged out.
- **Protocol Correction:** Fixed `TASK-08.6`'s `DELIVERED_ACK` ambiguity by splitting delivery into `RECEIVED` -> `SUBMITTED` -> `STREAMING` -> `COMPLETED` with DOM marker reconciliation on crash.

No source code, configurations, MCP registrations, or services were modified or executed.

---

## 2. Findings & Verification Status (Areas 1–6)

### Area 1 — Antigravity MCP Process Isolation
- **Evidence:** `https://antigravity.google/docs/sandbox.md` documents that the Windows **terminal sandbox** (AppContainer process security environment) isolates *agent shell commands*. It does not document sandboxing `mcp_config.json` `stdio` servers.
- **Status:** **UNVERIFIED** — Using `agentloop-readonly` (`127.0.0.1:5757`) as proof for a separate `broker-mcp` (`127.0.0.1:5760`) is explicitly excluded; `broker-mcp` loopback reachability must be verified in an isolated component test.

### Area 2 — Edge MV3 State and Delivery
- **Evidence:** Chrome/Chromium MV3 documentation (`developer.chrome.com`):
  - Service workers terminate after `~30s` idle; Chrome/Edge `116+` resets the idle timer on active WebSocket traffic (`20s` ping/pong keeps WS alive).
  - `chrome.alarms` supports a **`30`-second minimum period** (`periodInMinutes: 0.5`) in Chrome/Edge `120+` and wakes suspended service workers.
- **State Ownership Model (VERIFIED):**
  - `chrome.storage.session` (RAM-only, `TRUSTED_CONTEXTS` default, isolated from `chatgpt.com` JS): **Owns Bearer token & active tab/task binding**.
  - Page `sessionStorage` (tab-scoped, survives reload, **readable by `chatgpt.com` JS**): **Owns non-secret `requestId` / `conversationId` checkpoint only**.
  - Content-script memory & SW memory: **Transient handles only** (lost on reload / `~30s` SW suspension).
- **Status:** **VERIFIED** (Chromium MV3 docs); **PARTIALLY VERIFIED** on target Edge build until tested.

### Area 3 — Delivery Acknowledgement Protocol
- **Correction to `TASK-08.6`:** A single `DELIVERED_ACK` before DOM submission cannot distinguish "received by extension" from "actually submitted to ChatGPT."
- **4-State Protocol (Design Proposal):**
  1. `RECEIVED` (`DELIVERED_ACK`): SW received `dispatch_prompt`.
  2. `SUBMITTED` (`SUBMITTED_ACK`): Content script injected `[[BROKER-REQ:<requestId>]]` + prompt, clicked Send, and observed user message count / `stop-button` in DOM.
  3. `STREAMING`: Generation active.
  4. `COMPLETED`: `stop-button` gone + `4s` stability + composer ready.
- **Crash recovery:** If a crash occurs between `RECEIVED` and `SUBMITTED`, Extension scans the ChatGPT DOM for `[[BROKER-REQ:<requestId>]]` before submitting, preventing duplicate ChatGPT turns.
- **Status:** **VERIFIED** (design logic; runtime DOM behavior **UNVERIFIED**).

### Area 4 — Antigravity Wake-Up Mechanism
- **Evidence:** `automation/SKILL.md:10–29, 160–190` documents `"builtin": "schedule"` sidecars (`~/.gemini/config/sidecars/<id>/sidecar.json`, `"restart_policy": "always"`, `"args": ["CRON_TZ=<zone> <cron>", "agentapi", "new-conversation", "--", "<prompt>"]`). `Get-Command agentapi` confirmed `C:\Users\nguye\.gemini\antigravity\bin\agentapi.bat` exists locally.
- **Status:**
  - `agentapi.bat` presence & `"builtin": "schedule"` syntax: **VERIFIED**.
  - Whether cron sidecars run when Antigravity Desktop is **closed, suspended, or logged out**: **UNVERIFIED** (not documented in `automation/SKILL.md`).

### Area 5 — ChatGPT Task / Result Flow
- **Evidence:** `TASK-08.3` / `TASK-08.4` / OpenAI Terms of Use.
- **Manual Owner steps:** (1) Approving `WORK` tasks (`AWAITING_APPROVAL -> QUEUED`), (2) pairing the Bearer token in Extension Popup, (3) binding the experimental `/c/<id>` tab, and (4) enabling any scheduled sidecar.
- **Terms Risk:** Receiving ChatGPT's response via the Edge MV3 extension **requires automated extraction of ChatGPT Web output**, retaining the full **OpenAI Terms of Use** enforcement risk.
- **Status:** **VERIFIED**.

### Area 6 — STOP Semantics
- **4 Distinct States:**
  1. `CANCEL_REQUESTED` (`CANCELLING` set in Broker).
  2. `CANCEL_ACK` (Extension / `broker-mcp` observed `CANCELLING`).
  3. `EXECUTION_STOPPED` (`stop-button` gone in ChatGPT / Antigravity turn exited).
  4. `CANCEL_CONFIRMED` (`CANCELLED` persisted in Broker).
- **If Antigravity cannot interrupt an active turn:** Because `ConversationService` has no documented `CancelConversation` API (`TASK-08.5`), Broker blocks `broker_report_result` writes for that `taskId` while the turn finishes cooperatively on `broker_task_state` or Owner clicks **Stop** in Antigravity UI.
- **Status:** **VERIFIED** (from `conversations/SKILL.md`).

---

## 3. Verification Summary Table

| Claim / Area | Status |
| :--- | :--- |
| `broker-mcp` (`127.0.0.1:5760`) bypasses terminal sandbox | **UNVERIFIED** |
| Edge MV3 WS keepalive (`20s`), `chrome.alarms` (`30s`), `chrome.storage.session` | **VERIFIED** (docs) / **PARTIALLY VERIFIED** (Edge runtime) |
| 4-state `RECEIVED -> SUBMITTED -> STREAMING -> COMPLETED` recovery | **VERIFIED** (design) / **UNVERIFIED** (DOM runtime) |
| `agentapi.bat` & `"builtin": "schedule"` syntax | **VERIFIED** |
| Cron sidecar execution when Antigravity is closed/logged out | **UNVERIFIED** |
| ChatGPT extraction retains OpenAI Terms risk | **VERIFIED** |
| STOP 4-state semantics & lack of `CancelConversation` | **VERIFIED** |

---

## 4. Final Recommendation

- **Verdict:** **Ready only for isolated component tests** — **NOT yet ready** for a full end-to-end autonomous prototype.
- **Recommended isolated tests (require separate Owner approval):**
  1. Verify `broker-mcp` `127.0.0.1:5760` reachability and `"builtin": "schedule"` / `agentapi.bat` behavior when Antigravity is idle/closed.
  2. Verify MV3 `chrome.storage.session` + `chrome.alarms` + WS `20s` keepalive in Edge without touching `chatgpt.com`, **before** any ChatGPT DOM prototype (and only if Owner accepts OpenAI ToS risk).
