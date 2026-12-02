# TASK-08.3 — Deep Security & Integration Audit: ChatCMD vs Antigravity Universal AI Bridge

## 1. Executive Summary

This source-level security, privacy, compatibility, and integration audit evaluates **ChatCMD** (`int04/ChatCmd`) and **Antigravity Universal AI Bridge** (`Eyad-Eladawy/antigravity-universal-ai-bridge`) for connecting **ChatGPT Web (Free, Microsoft Edge)**, **Antigravity Desktop**, and **AgentLoop**.

- **ChatCMD (`int04/ChatCmd`):** **CONDITIONAL PASS as a design reference; NOT recommended for wholesale adoption.** It implements robust multi-tab correlation, `[[CHATCMD-REQUEST:<id>]]` DOM markers, streaming/error monitoring, and Argon2/cookie/header local auth—but it is a full Rust + SQLite + React application that duplicates AgentLoop and Antigravity Desktop.
- **Antigravity Universal AI Bridge (`Eyad-Eladawy/antigravity-universal-ai-bridge`):** **FAIL (as-is).** Despite its simplicity (`356`-line `content.js`, `447`-line `bridge.mjs`), it exhibits critical governance/security defects: automatic `GEMINI.md` system-rule hijacking (`autoInjectGlobalRule()`), automatic `.gemini`/`.agents`/root-file workspace scanning (`autoDiscoverProjectContext()`), unauthenticated Origin-only WebSocket (`ws://127.0.0.1:4545`), GPL-3.0 copyleft license, and fragile single-tab handling.
- **Recommended Path:** **Option C — Minimal Custom Edge MV3 Extension + Authenticated AgentLoop Broker Adapter** (incorporating ChatCMD's correlation/completion patterns without its Rust stack), **strictly contingent** on explicit Owner acceptance of OpenAI Terms of Use (automated-access) risk on ChatGPT Free.

No extensions were installed, no repositories were cloned, no services were started, and no AgentLoop/Antigravity files were modified.

---

## 2. Sources and Inspected Files

- **ChatCMD (`https://github.com/int04/ChatCmd`, branch `main`):**
  - `Cargo.toml`, `README.md`, `chatgpt-extension/manifest.json`, `chatgpt-extension/background.js`, `chatgpt-extension/background-tabs.js`, `chatgpt-extension/content-chatgpt-compose.js`, `chatgpt-extension/content-chatgpt-monitor.js`, `chatgpt-extension/content-chatgpt-observer.js`, `chatgpt-extension/page-chatgpt-render.js`, `src/api/routes.rs`, `src/gui_auth.rs`, `src/mcp_origin_policy.rs`.
- **Antigravity Universal AI Bridge (`https://github.com/Eyad-Eladawy/antigravity-universal-ai-bridge`, branch `main`):**
  - `package.json`, `README.md`, `extension/manifest.json`, `extension/content.js`, `extension/bridge.mjs`.

---

## 3. Repository and License Assessment

| Attribute | ChatCMD (`int04/ChatCmd`) | Antigravity Universal AI Bridge |
| :--- | :--- | :--- |
| **License** | **MIT** (permissive) | **GPL-3.0-or-later** (copyleft) |
| **Latest Push / Activity** | `2026-09-26` (`50` stars, `9` open issues) | `2026-11-21` (`11` stars, `1` open issue) |
| **Version** | App `0.1.0`, Extension `0.1.20` | `2.2.1` |
| **Stack & Prerequisites** | Rust `1.85+`, SQLite, React/Vite, Chromium MV3 | Node.js `>=18`, `@modelcontextprotocol/sdk` (`^1.32.1`), `ws` (`^8.22.0`), Chromium MV3 |
| **Windows / Edge Support** | Documented Windows x64/x86 builds + Chromium MV3 | Chromium MV3 (`content.js`) + cross-platform Node.js |

---

## 4. Extension Permission Audit

### ChatCMD (`chatgpt-extension/manifest.json`)
- **`permissions`:** `["tabs", "storage", "scripting", "alarms"]`
- **`host_permissions`:** `["https://chatgpt.com/*", "http://localhost/*", "http://127.0.0.1/*"]`
- **Content scripts:** Injects `chatgpt-extension/content-*.js` on `https://chatgpt.com/*`, `content-chatcmd.js` on `http://localhost/*` and `http://127.0.0.1/*`, and `page-chatgpt-render.js` in `world: "MAIN"` (retains native `requestAnimationFrame` for hidden-tab rendering).
- **Impact:** Scoped strictly to `chatgpt.com` and loopback; no `cookies` permission and no access to unrelated websites. `scripting` + `tabs` allow programmatic tab creation/focusing and script recovery on `chatgpt.com`.

### Antigravity Universal AI Bridge (`extension/manifest.json`)
- **`permissions` / `host_permissions`:** None declared; no background service worker.
- **Content scripts:** Injects `extension/content.js` into 6 origins: `gemini.google.com/*`, `aistudio.google.com/*`, `claude.ai/*`, `chatgpt.com/*`, `chat.openai.com/*`, `chat.deepseek.com/*`.
- **Impact:** Runs in the page DOM of any visited tab on those 6 sites; injects a floating UI button (`document.body.appendChild(statusBtn)`) and opens `ws://localhost:4545` when clicked.

---

## 5. ChatGPT Communication and Completion-Detection Audit

### ChatCMD (`content-chatgpt-compose.js`, `content-chatgpt-observer.js`, `content-chatgpt-monitor.js`, `background-tabs.js`)
- **Tab & Conversation Correlation:** Tracks `tabId`, `conversationId`, `userMessageId`, and injects `[[CHATCMD-REQUEST:<requestId>]]` (`content-chatgpt-observer.js:11, 44`). `background-tabs.js` matches exact conversation URLs across multiple tabs.
- **Prompt Submission:** `submitPrompt()` (`content-chatgpt-compose.js:24–63`) writes composer text, waits up to `20s` for enabled Send button, clicks/submits form, and verifies user message count or Stop button appearance.
- **Completion Detection:** `waitForAssistant()` (`content-chatgpt-monitor.js:1–102`) checks `findStopButton()` (`[data-testid="stop-button"]`), `findThreadError()`, `recorder.hasTurn`, and requires `stableMs >= 4000` (or `12000` for subagents) with `findComposer()` ready before reporting completion.
- **Resilience:** Checkpoints progress to `sessionStorage` (`chatcmd-think:<requestId>`), supports `AUTO_RETRY_ENABLED`, and handles tab reload/resume (`content-chatgpt-resume.js`).

### Antigravity Universal AI Bridge (`extension/content.js`)
- **Tab & Conversation:** Single global `browserSocket` (`bridge.mjs:89`); connecting a second tab sends `{ type: "replaced" }` and closes the first (`bridge.mjs:159–162`). Only `chatKey` (`origin + pathname`) is checked before sending.
- **Prompt Submission:** `fillInputBox()` uses `document.execCommand('insertText')` or `innerText`; prompts `> 20000` chars are uploaded as `context_<rand>.txt` (`content.js:249–299`).
- **Completion Detection:** Polls every `1000ms` (`content.js:318–354`) up to `600s` (`35s` start timeout), checking `stopBtn` (`button[data-testid="stop-button"]`) absence and `stableCount >= 4` (`4s` unchanged `innerText`).
- **Failure Cases:** No `requestId` in DOM, no `sessionStorage` recovery on reload, breaks if user switches conversation mid-turn, and `innerText` stability can false-complete on transient network pauses if `stopBtn` disappears briefly.

---

## 6. Local Bridge Security Audit

### ChatCMD (`src/api/routes.rs`, `src/gui_auth.rs`, `src/mcp_origin_policy.rs`)
- **Auth:** Argon2 password hash + `chatcmd_gui_session` cookie (30-min idle timeout) + `x-chatcmdclient` header (`local-ui` | `chatgpt-extension`) on `/local/*`.
- **Origin Policy:** `ConfiguredOrigins` checks `localhost:<port>` / `127.0.0.1:<port>` and configured tunnels; rejects missing `Origin` on remote listeners.

### Antigravity Universal AI Bridge (`extension/bridge.mjs`)
- **Transport:** `WebSocketServer({ host: "127.0.0.1", port: 4545 })` (`bridge.mjs:67–79`).
- **Critical Defect — Origin-only Auth:** `verifyClient` checks only `ALLOWED_ORIGINS.has(info.origin)` with **no token or secret**. Any local process on the host (e.g., PowerShell/Python/Node) can spoof `Origin: https://chatgpt.com`, hijack `browserSocket`, disconnect the real tab, and send prompts or read replies.
- **No message size limit** on incoming WebSocket messages (`ws` default `100 MB`).

---

## 7. Data Collection and Retention Audit

- **ChatCMD:** Persists tasks, transcripts, and logs in local SQLite (`chatcmd-storage`) with explicit `/diagnostics/user-data` deletion route (`src/api/routes.rs`). Does **not** auto-inject global IDE rules.
- **Antigravity Universal AI Bridge:**
  - **`autoInjectGlobalRule()` (`bridge.mjs:33–51`):** **Silently modifies `~/.gemini/GEMINI.md`** on startup to force delegation to `consult_gemini_web_pro`.
  - **`autoDiscoverProjectContext()` (`bridge.mjs:180–232`):** Automatically reads up to 13 root files (`STATE.md`, `AGENTS.md`, `package.json`, etc.) and `.gemini`/`.claude`/`.agents`/`.agent`/`.gsd` directories (<=25 KB/file) and sends them to the Web AI tab.
  - **`BRIDGE_LOG_FILE` (`bridge.mjs:10–16`):** Unbounded `appendFileSync` (no rotation) when enabled.
- **Recommended Practical Limits (for any future custom broker):** Max prompt/reply payload `64 KB` (reject larger), `64 KB` log rotation (already implemented in AgentLoop `mcp-server.js`), `7`-day or `N`-task transcript retention cap, and automatic cleanup of transient session files.

---

## 8. AgentLoop Integration Assessment

- **ChatCMD:** Heavy overlap—ChatCMD has its own Rust HTTP/MCP server, SQLite DB, and UI. Adapting it to use AgentLoop as the task broker would require stripping out most of ChatCMD.
- **Antigravity Universal AI Bridge:** Exposes an MCP tool (`consult_gemini_web_pro`) that hijacks Antigravity's workflow rather than acting as a clean task-broker transport for AgentLoop (`taskId`, `PAUSE`/`STOP`, audit history).
- **Minimal Custom Path (Option C):** Keep `agentloop-readonly` untouched. A future, separately approved bridge would consist of: (1) a scoped Edge MV3 extension (`chatgpt.com` + `127.0.0.1` only), (2) an authenticated local WebSocket/HTTP broker (`Bearer` token + `Host`/`Origin` validation + `taskId` correlation), and (3) ChatCMD-inspired DOM stability/marker/recovery logic.

---

## 9. Terms and Licensing Risk

1. **Technical feasibility:** High — both projects prove DOM-based ChatGPT Web automation works in Chromium/Edge without an API key.
2. **Security/privacy risk:** High for `antigravity-universal-ai-bridge` as-is (`GEMINI.md` hijack, workspace auto-exfiltration, unauthenticated `ws://127.0.0.1:4545`); Low-Medium for ChatCMD's local auth model.
3. **OpenAI Terms of Use risk (Non-legal assessment):** As documented in TASK-08.1, OpenAI's Terms of Use prohibit *"any automated or programmatic method to extract data or output from the Services, including scraping, web harvesting, or web data extraction"* outside the official API. Both browser-extension candidates automate prompt submission and response extraction from `chatgpt.com`, creating **account suspension/ban risk** on ChatGPT Free.
4. **Licensing risk:** ChatCMD is **MIT** (compatible with AgentLoop's permissive model); `antigravity-universal-ai-bridge` is **GPL-3.0-or-later** (copyleft obligations if derivative code is distributed).

---

## 10. Comparison Table

| Criterion | ChatCMD (`int04/ChatCmd`) | Antigravity Universal AI Bridge |
| :--- | :--- | :--- |
| **Edge compatibility** | Verified (Chromium MV3 extension) | Verified (Chromium MV3 extension) |
| **ChatGPT Free compatibility** | Verified in source (`chatgpt.com` DOM) | Verified in source (`chatgpt.com` DOM) |
| **Bidirectional communication** | Yes (local Rust server <-> extension) | Yes (MCP `stdio` <-> `ws://127.0.0.1:4545` <-> extension) |
| **Response completion detection** | Strong (`stopButton` + `threadError` + `4s`/`12s` settle + observer) | Basic (`stopButton` absence + `4s` `innerText` stability) |
| **Task correlation** | Strong (`[[CHATCMD-REQUEST:<id>]]`, `userId`, `conversationId`) | Weak (WS `id` only; no DOM marker; single global tab) |
| **Multiple-tab safety** | Strong (`background-tabs.js` URL/tab tracking) | Weak (new tab replaces previous `browserSocket`) |
| **Local bridge authentication** | Strong (Argon2 + session cookie + `x-chatcmdclient` + OriginPolicy) | **Weak** (Origin-only check; no token/secret) |
| **Extension permissions** | `tabs`, `storage`, `scripting`, `alarms` + `chatgpt.com`/loopback | None declared; 6 AI origins in `content_scripts` |
| **Workspace data exposure** | Scoped to explicit task/context | **High** (auto-scans root + `.gemini`/`.agents` files) |
| **Data retention controls** | SQLite + explicit `/diagnostics/user-data` delete | Unbounded `BRIDGE_LOG_FILE` if enabled; in-memory hashes |
| **AgentLoop integration effort** | High (full Rust/SQLite/React app overlap) | Medium-High (must strip `GEMINI.md` hijack & add auth/correlation) |
| **Maintenance complexity** | High (Rust + React + MV3 extension) | Low code size, but brittle DOM selectors & GPL-3.0 |
| **Terms risk** | High (automated ChatGPT Web extraction) | High (automated ChatGPT Web extraction) |
| **Overall assessment** | **CONDITIONAL PASS (Reference only)** | **FAIL (As-is)** |

---

## 11. Recommended Architecture (Options A–D Evaluation)

- **Option A (Reuse ChatCMD + AgentLoop adapter):** *Not recommended.* High complexity; duplicates AgentLoop's broker role.
- **Option B (Harden Antigravity Universal AI Bridge):** *Not recommended.* GPL-3.0 license, `GEMINI.md` injection, workspace auto-exfiltration, and lack of multi-tab/DOM-marker correlation mean rewriting most of `bridge.mjs` and `content.js` anyway.
- **Option C (Minimal Custom Edge MV3 Extension + Authenticated Local Broker — Recommended IF ToS risk is accepted):**
  - *Advantages:* MIT/clean codebase, zero `GEMINI.md` or workspace auto-scanning, Bearer-authenticated loopback broker, ChatCMD-grade `[[REQUEST_ID]]` + `stopButton` + `sessionStorage` recovery, native AgentLoop `taskId` / `PAUSE` / `STOP` integration.
  - *Complexity:* Medium. *Suitable for controlled prototype?* **Yes, if Owner accepts OpenAI ToS risk.**
- **Option D (Do not proceed with browser-based bidirectional automation):** Recommended **if** the Owner does not accept OpenAI Terms of Use risk on ChatGPT Free.

---

## 12. Unresolved Risks and Evidence Gaps

1. Live Edge MV3 behavior on Windows 11 Home (`document.execCommand('insertText')` vs ProseMirror/React composer updates in current `chatgpt.com` UI) is unverified without runtime testing.
2. ChatGPT Free rate-limiting / CAPTCHA / Cloudflare challenge frequency under automated DOM turns is unverified.
3. Whether the Owner accepts the OpenAI Terms of Use risk for ChatGPT Free browser automation (Option C vs. Option D).

---

## 13. Candidate Verdicts

- **ChatCMD (`int04/ChatCmd`):** **CONDITIONAL PASS** (strong technical reference for ChatGPT DOM completion/correlation; **FAIL** for direct wholesale integration due to Rust/SQLite/React scope overlap).
- **Antigravity Universal AI Bridge (`Eyad-Eladawy/antigravity-universal-ai-bridge`):** **FAIL** (unsafe defaults: `autoInjectGlobalRule()`, `autoDiscoverProjectContext()`, unauthenticated Origin-only WebSocket, GPL-3.0 license).
