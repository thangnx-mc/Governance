# TASK-08.1 — Research Event-driven Two-way Communication Architecture

## 1. Executive Summary

**Direct Answer to Core Question:**
> **Can ChatGPT Web and Antigravity Desktop communicate autonomously in both directions without an API key and without the Owner acting as a message relay?**
> **Conditionally YES — via OpenAI's documented `MCP Events` webhook mechanism** (`events/list`, `events/subscribe`, `events/unsubscribe` with Standard Webhooks HMAC-SHA256 callbacks), **provided** the Owner's ChatGPT Web plan/workspace supports custom MCP connectors with `MCP Events` (Work chats / Developer Mode) and an authenticated HTTPS endpoint (e.g., Cloudflare Tunnel or lightweight cloud relay) bridges the local orchestrator to ChatGPT.
>
> **If `MCP Events` is NOT available on the Owner's ChatGPT tier:** No officially supported zero-API-key mechanism can push an unsolicited event to wake ChatGPT Web faster than **1 hour** (ChatGPT Scheduled Tasks). In that case, the **smallest policy-compliant compromise** is an **Event-Queue + Periodic/Single-Prompt Trigger** (hourly Scheduled Task or Owner typing "check status"), while a **scoped Browser Extension** is a technical-only fallback carrying OpenAI Terms of Use (automated-access) and session-security risks.

This is a research-only assessment. No source code, configuration, services, or system settings were modified or executed.

---

## 2. Current Architecture and Communication Bottleneck

### Current State (Verified from TASK-7.1 through TASK-7.7)
- **Antigravity Desktop <-> AgentLoop (`agentloop-readonly`):** Local `stdio` MCP (`src/mcp-launcher.js` -> `src/daemon.js` on `127.0.0.1:5757` + `src/mcp-server.js`) exposing only `agentloop_status`.
- **Governance (`thangnx-mc/Governance` on GitHub):** System of record for reports (`TASK-*.md`).

### Full Cycle Bottleneck Map
| Link | Current Status | Bottleneck / Missing Piece |
| :--- | :--- | :--- |
| **1. ChatGPT -> Antigravity** | **Manual relay** (Owner copies prompt) | ChatGPT Web runs in OpenAI's cloud and cannot reach `127.0.0.1` without an HTTPS MCP connector + a controlled Antigravity dispatch bridge (e.g., `ConversationService` or task queue). |
| **2. Antigravity executes task** | **Supported** | Antigravity Desktop executes tasks and can write structured reports/events locally or to GitHub. |
| **3. Antigravity -> ChatGPT** | **Manual relay** | Antigravity can write to a local broker or GitHub, **but standard MCP cannot push unsolicited messages to ChatGPT**. |
| **4. Completion event -> New ChatGPT Web turn** | **Missing (Primary Bottleneck)** | Standard MCP `tools/call` is strictly pull-based. Waking ChatGPT Web automatically requires **MCP Events** (signed webhook), **Scheduled Tasks** (>=1h), or **DOM automation** (ToS risk). |
| **5. ChatGPT review -> Next dispatch** | **Supported once awake** | Once a new ChatGPT turn runs, ChatGPT can call an MCP tool to dispatch the next task or request Owner approval. |

---

## 3. Research Methodology and Sources

- **Official OpenAI Documentation:**
  - MCP Events & Webhooks (`openai.com` — `events/list`, `events/subscribe`, `events/unsubscribe`, MCP `2026-07-28` draft, Standard Webhooks HMAC-SHA256, Work chats).
  - ChatGPT Custom MCP Connectors & Developer Mode (`help.openai.com` / `openai.com` — Plus, Pro, Business, Enterprise/Edu web support).
  - ChatGPT Scheduled Tasks (`help.openai.com` — active task caps by tier, **minimum 1-hour frequency**, project-file restrictions).
  - OpenAI Terms of Use (`openai.com/policies` — prohibition on automated/programmatic extraction or scraping outside the API).
- **Antigravity Documentation (Local Built-in Skill):**
  - `C:\Users\nguye\.gemini\antigravity\builtin\skills\conversations\SKILL.md` (`ConversationService/CreateConversation` over local Connect HTTP+JSON using `ANTIGRAVITY_LS_ADDRESS` and `x-antigravity-csrf-token`).
- **Prior Governance Reports:** `TASK-01` through `TASK-7.7`.

---

## 4. Architecture Alternatives Comparison

| # | Approach | Send to ChatGPT? | Receive ChatGPT? | Auto-trigger New Turn? | Works on ChatGPT Web? | No API Key? | No DOM Access? | Extra Software / Infra | Windows 11 Home? | Unattended? | Disconnect / Restart Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Standard MCP + Local Event Broker** | Only via tool response | Yes (via `tools/call`) | **No** (pull-only) | Yes (with HTTPS tunnel) | Yes | Yes | HTTPS tunnel | Yes | **No** (stalls waiting for turn) | Broker queues events until manual turn |
| **2** | **MCP Events (`events/subscribe`) + HTTPS Broker** | **Yes** (signed webhook) | Yes (via `tools/call`) | **Yes** (webhook wakes subscribed chat) | **Yes** (Work chats / supported tiers) | **Yes** | **Yes** | HTTPS endpoint (Cloudflare Tunnel / relay) | Yes | **Yes** | Broker retries webhooks; queue persists on disk |
| **3** | **Local HTTP/WS Event Bus + Task Queue** | No (cloud cannot reach `127.0.0.1`) | No | **No** | No | Yes | Yes | Local broker | Yes | **No** | Queue persists locally; no ChatGPT wakeup |
| **4** | **ChatGPT Scheduled Tasks + Custom MCP** | On hourly poll | Yes (via `tools/call`) | **Hourly only** (>=1h min) | Yes | Yes | Yes | HTTPS tunnel | Yes | **Slow** (1h latency/turn) | Resumes on next hourly tick |
| **5** | **Browser Extension (DOM Automation)** | Yes (DOM input) | Yes (DOM read) | **Yes** (clicks Send) | Yes | Yes | **No** (DOM access) | Custom Chrome extension | Yes | Yes (if browser open) | Breaks if tab closed, logged out, or DOM changes |
| **6** | **Desktop UI Automation / Computer Use** | Yes (keystrokes) | Yes (OCR/screen) | **Yes** | Yes | Yes | Indirect | UI automation tool | Yes | Fragile | Hijacks mouse/keyboard; fails on lock screen |
| **7** | **Clipboard / GitHub Inbox Handoff** | No | No | **No** | Manual | Yes | Yes | None / GitHub | Yes | **No** | Durable state, manual relay required |

---

## 5. Event-Trigger Feasibility Analysis

1. **Can ChatGPT receive unsolicited external events?**
   - **Standard MCP:** **No.** Standard MCP is request/response initiated by ChatGPT during an active turn.
   - **MCP Events (`2026-07-28` draft):** **Yes.** When a remote MCP server advertises `"events": {}`, ChatGPT calls `events/subscribe` with a callback URL and signing secret. Outbound HMAC-SHA256 signed webhooks wake the subscribed chat and trigger a new turn without polling.
2. **Is a local event queue + polling sufficient?**
   - **No**, unless paired with a trigger mechanism (MCP Events webhook, >=1h Scheduled Task, or a browser extension), because ChatGPT Web will not poll a queue on its own between turns.
3. **Unsupported assumptions to avoid:**
   - Do **not** assume `agentloop-readonly` (`stdio` MCP) can notify ChatGPT Web—ChatGPT Web cannot connect to local `stdio` servers directly.
   - Do **not** assume `MCP Events` is enabled on every free/consumer ChatGPT plan without verifying the Owner's specific ChatGPT account/workspace.

---

## 6. Security and Governance Assessment

| Dimension | Assessment (Primary: MCP Events + Broker vs. Fallback: Browser Extension) |
| :--- | :--- |
| **Data exposure & 3rd-party transit** | **MCP Events:** Task metadata/summaries transit the HTTPS tunnel (Cloudflare) and OpenAI's webhook callback. Minimize payloads (send task IDs/summaries, keep raw code local or in Governance GitHub). **Extension:** Same ChatGPT Web transit + local extension bridge. |
| **Authentication & authorization** | **MCP Events:** OAuth/Bearer auth on the remote MCP endpoint + HMAC-SHA256 (`webhook-id`, `webhook-timestamp`, `webhook-signature`) on callbacks. Local broker must require auth and never expose `agentloop-readonly` mutations. |
| **Localhost security** | Local broker (`127.0.0.1`) must enforce Bearer auth, `Host`/`Origin` validation, and strict schema validation (no arbitrary shell execution). |
| **Browser session & OpenAI ToS** | **MCP Events:** Fully compliant, zero DOM scraping, zero session-cookie access. **Browser Extension:** **High ToS/account risk**—OpenAI Terms of Use prohibit automated/programmatic extraction of output from ChatGPT Web outside the API. |
| **Prompt injection** | Reports/errors returned by Antigravity or external repos could contain untrusted text. Wrap task outputs in strict JSON schemas (`taskId`, `status`, `summary`, `artifactUrl`) and require **explicit Owner approval** before high-impact actions. |
| **Task identity & duplicate dispatch** | Every task must carry a UUID `taskId` and idempotency key; broker rejects duplicate `taskId` dispatches and tracks state transitions atomically. |
| **Audit logs & pause/stop** | Persist bounded append-only task/event logs in Governance/broker; support an immediate local **PAUSE / KILL-SWITCH** flag that halts new dispatches and unsubscribes webhooks. |

---

## 7. Recommended Architecture (Primary: MCP Events + Local Orchestration Broker)

```text
ChatGPT Web (Work / Developer Mode + MCP Events)
   │  ▲
   │  │ 1. tools/call (dispatch_task / get_result) over HTTPS
   │  │ 4. Signed HMAC-SHA256 Webhook (events/subscribe callback) -> wakes ChatGPT turn
   ▼  │
Authenticated HTTPS Relay / Cloudflare Tunnel (strictly /mcp only, zero local shell)
   │
   ▼
Local Event Broker (127.0.0.1, authenticated, idempotent task queue + state machine)
   │  ▲
   │  │ 2. Triggers Antigravity turn (ConversationService / CreateConversation)
   │  │ 3. Antigravity posts completion/clarification event to Local Event Broker
   ▼  │
Antigravity Desktop (Executes task -> updates Governance / reports -> notifies Broker)
```

- **Why this is best:** Uses OpenAI's official event-driven MCP mechanism, requires **no OpenAI API key**, avoids **DOM scraping / ToS violations**, and preserves **true unattended two-way wakeup**.
- **Separation from `agentloop-readonly`:** Keep `agentloop-readonly` strictly read-only (`agentloop_status`). Build the Event Broker as a separate, explicitly approved component with its own state machine and kill-switch.

---

## 8. Fallback Architecture (If `MCP Events` Is Unavailable on Owner's Tier)

1. **Policy-Compliant Fallback (Recommended if no `MCP Events`):**
   - **Local Event Broker + GitHub/Queue + ChatGPT Scheduled Tasks (hourly) or Single-Prompt Check:** Broker queues completed Antigravity reports; ChatGPT checks `get_pending_results` on an hourly Scheduled Task or when the Owner types a single "next" prompt. Zero ToS risk, zero browser automation.
2. **Technical Fallback (Last Resort, Explicit Owner ToS Risk Acceptance Required):**
   - **Minimal Scoped Chrome Extension (`chatgpt.com` only) + Localhost Broker:** Polls `127.0.0.1` broker for `TASK_COMPLETED` / `NEEDS_CLARIFICATION` events and submits a structured prompt into the active ChatGPT Web tab, returning ChatGPT's next instruction to the broker. **Not recommended** unless `MCP Events` is unavailable and the Owner explicitly accepts OpenAI Terms of Use enforcement risk.

---

## 9. Minimum Viable Prototype (Design Only — Not Implemented)

1. **Local Event Broker (Node.js, zero deps):**
   - In-memory/JSON task queue (`QUEUED -> RUNNING -> COMPLETED | NEEDS_INPUT | FAILED`) with UUID `taskId` deduplication and `PAUSE` switch.
   - Exposes MCP tools (`submit_task`, `get_task_result`, `list_tasks`) and MCP Events (`events/list`, `events/subscribe`, `events/unsubscribe`).
2. **Webhook Sender:** Signs `task.completed` / `task.needs_input` payloads using Standard Webhooks HMAC-SHA256 and POSTs to ChatGPT's subscribed callback URL.
3. **Antigravity Bridge:** Small helper script called by Antigravity at task end to POST `{ taskId, status, summary, reportPath }` to the Local Event Broker.

---

## 10. Incremental Implementation Roadmap (Requires Separate Approvals)

1. **Phase 1 — Tier & Capability Verification:** Owner checks whether their ChatGPT Web account/workspace supports Developer Mode / Work chats and `MCP Events` (`events/subscribe`).
2. **Phase 2 — Local Event Broker + State Machine (Offline):** Build and unit-test `submit_task`, `taskId` deduplication, HMAC-SHA256 webhook signing, and `PAUSE` kill-switch locally.
3. **Phase 3 — Antigravity `ConversationService` Trigger Test:** Verify local broker -> `CreateConversation` -> Antigravity completion -> broker callback locally without ChatGPT.
4. **Phase 4 — End-to-End ChatGPT Web Test (Scoped):** Connect via authenticated HTTPS tunnel, run one non-destructive test task (e.g., read-only repo summary), and verify automatic ChatGPT wakeup.

---

## 11. Unknowns and Required Owner Decisions

1. **ChatGPT Tier & `MCP Events` Availability (Unknown):** Does the Owner's ChatGPT Web subscription/workspace support custom MCP connectors with `MCP Events` (`events/subscribe`)?
2. **HTTPS Tunnel / Relay Approval:** Is the Owner willing to run an authenticated Cloudflare Tunnel (or small hosted relay) scoped strictly to the Event Broker's `/mcp` endpoint?
3. **Fallback Preference:** If `MCP Events` is unavailable, does the Owner prefer the **policy-compliant hourly/single-prompt queue** or accept the **ToS risk of a browser extension**?

---

## 12. Final Recommendation

- **Primary choice:** **MCP Events (`events/subscribe` + HMAC-SHA256 webhook) + Local Event Broker + Antigravity `ConversationService`**, because it is the **only** architecture that solves autonomous two-way wakeup on ChatGPT Web **without an API key and without violating OpenAI's automated-access Terms of Use**.
- **Immediate next step:** Verify whether the Owner's ChatGPT Web account supports `MCP Events` before authorizing any prototype implementation.
