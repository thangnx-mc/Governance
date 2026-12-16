# ANTIGRAVITY-DESKTOP-LOCAL-INTEGRATION-AUDIT-01

- **Date:** `2026-12-06`
- **Auditor:** Execution Agent (read-only local inspection; no configuration, source, firewall, or service modified)
- **Target Product:** **Antigravity Desktop App** (`Antigravity.exe` `2.38.0`) on Windows 11
- **Governance Context:** `C:\PROJECT\Governance`, `C:\PROJECT\broker-test`, `C:\PROJECT\agentloop-test\AgentLoop`, Broker `127.0.0.1:5761`

---

## 1. Executive Summary

| Direction / Question | Verdict | Summary |
| --- | --- | --- |
| **Direction A:** Antigravity Desktop Agent → Local MCP Server | **`PASS`** (for configured `agentloop-readonly`) / **`NOT RUN`** (for unconfigured `broker-mcp.js`) | Antigravity Desktop `2.38.0` officially supports local `stdio` and remote `Streamable HTTP` MCP servers via `C:\Users\nguye\.gemini\config\mcp_config.json`. Live read-only call to `agentloop-readonly` (`agentloop_status`) **succeeded**. `broker-mcp.js` is not yet configured in `mcp_config.json` and was not added (read-only rule). |
| **Direction B:** Governance Broker → Antigravity Desktop Agent (external task submission & execution control) | **`UNSUPPORTED`** | No officially documented local API, CLI command, or IPC interface exists for an external local process (such as Governance Broker) to submit tasks to Antigravity Desktop App, track a created Desktop session, or retrieve final results. |

**Key Architectural Conclusion:** Support for Direction A (Antigravity Desktop as an MCP client) does **not** provide Direction B (external push control of Antigravity Desktop). Any Governance design that assumes Broker can programmatically "push" tasks into Antigravity Desktop without cloud relays or undocumented internal endpoints is **unsupported**.

---

## 2. Environment and Version

- **OS (`[OBSERVED]`):** `Microsoft Windows 11 Home Single Language`, Version `10.0.26300`, Build `26300`, `64-bit`.
- **Installed Antigravity Desktop Binary (`[OBSERVED]`):**
  - Path: `C:\Users\nguye\AppData\Local\Programs\antigravity\Antigravity.exe`
  - `ProductName`: `Antigravity`
  - `ProductVersion`: `2.38.0.0`
  - `FileVersion`: `2.38.0`
- **Associated Language Server Binary (`[OBSERVED]`):**
  - Path: `C:\Users\nguye\AppData\Local\Programs\antigravity\resources\bin\language_server.exe`
- **Antigravity CLI (`agy`) (`[OBSERVED]`):** Not installed / not on `PATH` (`Get-Command agy` returned no match).

---

## 3. Official Capability Findings

*(Sources: bundled official Antigravity skill references `antigravity_guide/SKILL.md`, `antigravity_guide/references/{app.md,cli.md}`, `agy-customizations/docs/{mcp_servers.md,hooks.md}`, `conversations/SKILL.md`, and `https://antigravity.google/docs/{mcp.md,hooks.md,cli/reference.md}`.)*

### 3.1 Product Surface Separation
- **Antigravity Desktop App (`2.38.0`, Electron):** Provides New Conversation, Projects, Scheduled Tasks (cron/timers), Skills & Customizations, Settings, and Chat Canvas (`/` slash commands, `@` mentions).
- **Antigravity CLI (`agy`):** Separate terminal client configured via `~/.gemini/antigravity-cli/settings.json`, supporting headless `agy -p` (`--output-format text|json|stream-json`) and `agy remote-control`. **CLI-only; not part of the Desktop App binary.**
- **Antigravity IDE / Python SDK (`antigravity-sdk-python`):** Separate IDE surface and Python SDK (`LocalAgentConfig`, `McpStdioServer`) for programmatic SDK agents, **not** an external controller for Antigravity Desktop GUI sessions.

### 3.2 Officially Documented MCP Support (Direction A)
- **Config Locations (`agy-customizations/docs/mcp_servers.md`):**
  - Global: `~/.gemini/config/mcp_config.json` (on this machine: `C:\Users\nguye\.gemini\config\mcp_config.json`).
  - Plugin-scoped: `plugins/<plugin_name>/mcp_config.json`.
- **Supported Transports:**
  1. **Stdio (Local):** Spawns a local process (`command`, `args`, `env`) and communicates via `stdin`/`stdout` JSON-RPC.
  2. **Streamable HTTP (Remote):** Connects to `url` (or legacy `serverUrl`) per MCP `2025-03-26` Streamable HTTP. Legacy HTTP+SSE (`2024-11-05`) is **not** supported natively.
- **Discovery & Execution:** Language Server queries configured servers, injects tools into the agent toolset, and routes `call_mcp_tool` calls to the server.

### 3.3 Officially Documented Hooks (`hooks.json`)
- **Config Locations (`agy-customizations/docs/hooks.md`):** `.agents/hooks.json` (workspace) or `~/.gemini/config/hooks.json` (global).
- **Supported Events:** `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`.
- **Capability Boundary:** Hooks execute local shell commands/scripts **outbound from an already-running agent loop** (e.g., `Stop` could notify a local endpoint when a turn finishes). Hooks **cannot** accept inbound task submissions from an external process.

### 3.4 External Task Submission / Local API (Direction B)
- **Public External Desktop API:** **None documented.** Neither `app.md` nor `antigravity.google/docs` documents a local HTTP/REST/JSON-RPC API for external processes to create or control Antigravity Desktop conversations.
- **`ConversationService` (`conversations/SKILL.md`):** Documents Connect HTTP+JSON endpoints (`CreateConversation`, `ListConversations`, `GetConversation`, `UpdateConversation`, `DeleteConversation`) on `http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/<Method>` with `x-antigravity-csrf-token: $ANTIGRAVITY_CSRF_TOKEN`. However, this is explicitly scoped to **shell commands, scripts, plugins, and automations running inside an active Antigravity agent environment** (which inherit the ephemeral port and CSRF token) — **not** an external integration interface for Governance Broker.
- **Remote Control (`agy remote-control` / `/remote-control`):** **Cloud-mediated** via Google's browser/mobile relay infrastructure; incompatible with Governance's local-first constraint.

---

## 4. Local Machine Inspection Findings

*(All commands executed read-only; no ports were probed and no secret values were read or printed.)*

### 4.1 Processes (`[OBSERVED]`)
```powershell
Get-Process | Where-Object { $_.ProcessName -match 'antigravity|agy|language_server' } | Select-Object ProcessName, Id, Path
```
- `10` `Antigravity.exe` processes (`C:\Users\nguye\AppData\Local\Programs\antigravity\Antigravity.exe`, PIDs `4124`, `10780`, `11616`, `20640`, `23680`, `24596`, `25624`, `31912`, `37272`, `37616`).
- `1` `language_server.exe` process (`C:\Users\nguye\AppData\Local\Programs\antigravity\resources\bin\language_server.exe`, PID `23492`).

### 4.2 Listening TCP Ports (`[OBSERVED]`)
```powershell
$pids = (Get-Process | Where-Object { $_.ProcessName -match 'antigravity|agy|language_server' }).Id
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $pids -contains $_.OwningProcess } | Select-Object LocalAddress, LocalPort, OwningProcess
```
- `127.0.0.1:50829` — PID `37616` (`Antigravity.exe`)
- `127.0.0.1:50830` — PID `23492` (`language_server.exe`)
- `127.0.0.1:50831` — PID `23492` (`language_server.exe`)
- `127.0.0.1:51008` — PID `37272` (`Antigravity.exe`)
- `127.0.0.1:51010` — PID `23492` (`language_server.exe`)

*Note: Ownership by `Antigravity.exe` / `language_server.exe` proves these are local IPC/internal runtime sockets, **not** supported external APIs. None of these ports were probed.*

### 4.3 Local Configuration Files (`[OBSERVED]`)
- `C:\Users\nguye\.gemini\antigravity\mcp_config.json`: **Does not exist.**
- `C:\Users\nguye\.gemini\config\mcp_config.json`: **Exists.** Redacted schema inspection (keys/commands only, no secret values):
  ```json
  {
    "agentloop-readonly": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\PROJECT\\agentloop-test\\AgentLoop\\src\\mcp-launcher.js"],
      "envKeys": [],
      "headerKeys": []
    }
  }
  ```
- `C:\Users\nguye\.gemini\antigravity\mcp\agentloop-readonly\agentloop_status.json`:
  ```json
  {"name":"agentloop_status","description":"Read the current AgentLoop status.","parameters":{"additionalProperties":false,"properties":{},"type":"object"}}
  ```
- `C:\Users\nguye\.gemini\config\hooks.json`: **Does not exist** (no hooks configured).

---

## 5. Test A Results (Antigravity Desktop → Governance MCP Server)

### 5.1 Configured Local MCP Server (`agentloop-readonly`) — **`PASS`**
- **Server:** `agentloop-readonly` (`stdio` transport via `node.exe` running `C:\PROJECT\agentloop-test\AgentLoop\src\mcp-launcher.js`).
- **Tool Called:** `agentloop_status` (read-only, empty arguments `{}`).
- **Timestamp:** `2026-12-06T22:25:57+07:00` → `2026-12-06T22:25:59+07:00`.
- **Observed Response:**
  ```json
  {"daemonAlive":true,"counts":{"pending":0,"running":0,"done":0,"failed":0},"runningTasks":[],"recentResults":[]}
  ```
- **Result:** Proves Antigravity Desktop `2.38.0` actively discovers and executes local `stdio` MCP tools against the local AgentLoop daemon.

### 5.2 Governance Broker MCP Server (`broker-mcp.js`) — **`NOT RUN` (Config Not Present)**
- `C:\PROJECT\Governance\implementation\broker\src\broker-mcp.js` (exposing `broker_task_state`, `broker_next_task`, etc. against `127.0.0.1:5761`) is **not** configured in `C:\Users\nguye\.gemini\config\mcp_config.json`. Per Audit Rule 6, config was **not** modified.
- **Minimal Reversible Setup Required (Pending Owner Authorization):**
  1. Back up `C:\Users\nguye\.gemini\config\mcp_config.json`.
  2. Add a `broker-readonly` (or `broker-mcp`) `stdio` entry under `mcpServers` pointing `command` to `C:\\Program Files\\nodejs\\node.exe`, `args` to `["C:\\PROJECT\\Governance\\implementation\\broker\\src\\broker-mcp.js"]` (or `C:\\PROJECT\\broker-test\\src\\broker-mcp.js`), and `env` with `BROKER_URL` (`http://127.0.0.1:5761`) and a test `BROKER_API_TOKEN`.
  3. Restart/refresh MCP in Antigravity Desktop and invoke `broker_task_state` (read-only).
  4. **Rollback:** Restore the backup `mcp_config.json` and remove the test entry.
  - **Risk:** Adding `broker-mcp.js` exposes write tools (`broker_next_task`, `broker_report_result`) unless scoped or gated by Agent tool approval.

---

## 6. Test B Results (Governance → Antigravity Desktop Agent)

| Candidate Mechanism | Classification | Evidence & Rationale |
| --- | --- | --- |
| Direct external local HTTP/IPC task-submission API on Antigravity Desktop `2.38.0` | **`Not documented / unsupported`** | No public local API exists in official Desktop documentation (`app.md`, `antigravity.google/docs`). Listening ports (`50829`–`51010`) are unexposed internal runtime ports. |
| `ConversationService` (`http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/...`) | **`Not documented / unsupported`** (for external Broker callers) | Documented only inside `conversations/SKILL.md` for agent-spawned scripts/plugins that inherit ephemeral `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN`. Not an external API for standalone processes. |
| Antigravity CLI (`agy -p`, `agy --remote-control`) | **`CLI-only or IDE-only`** (`agy -p`) / **`Officially supported but cloud-mediated`** (`remote-control`) | `agy` is a separate CLI surface (not installed on this machine, not the Desktop App). Remote Control uses Google cloud relay infrastructure, violating Governance's local-first constraint. |
| Antigravity Lifecycle Hooks (`hooks.json`) | **`Officially supported and local`** (outbound notifications only) / **`Not documented / unsupported`** (for inbound task submission) | Hooks (`SessionStart`, `PreToolUse`, `PostToolUse`, `Stop`) run local commands *from* an active agent session; they cannot inject new tasks into Antigravity Desktop. |
| Antigravity Python SDK (`antigravity-sdk-python`) | **`CLI-only or IDE-only`** (separate SDK runtime) | Runs standalone SDK agents (`LocalAgentConfig`), does not control Antigravity Desktop App GUI sessions. |
| Pull-based MCP polling (Antigravity agent calling `broker_next_task`) | **`Officially supported and local`** (Direction A pull, **not** Direction B push) | Supported via `stdio` MCP (`Test A`), but requires an active Antigravity Desktop conversation or Scheduled Task to initiate polling; Broker cannot push tasks to Desktop. |

**Test B Overall Result:** **`UNSUPPORTED`** — No officially supported, local mechanism exists for Governance Broker to externally submit a task to Antigravity Desktop App, obtain a session ID, monitor progress, and retrieve completion results.

---

## 7. Architecture Implications

1. **No Direct Broker → Desktop Push:** Governance Broker cannot treat Antigravity Desktop `2.38.0` as a headless worker daemon with an external HTTP/RPC task-submission API.
2. **Pull-Based Worker Model or Alternative Execution Surface:**
   - **Option 1 (Keep Antigravity Desktop, Pull-Only):** An Owner-started Antigravity Desktop conversation or Desktop Scheduled Task polls Governance Broker via Direction A (`stdio` MCP `broker_next_task` / `broker_report_result`), optionally paired with a local `hooks.json` `Stop` hook for completion diagnostics.
   - **Option 2 (External Orchestrated Worker):** If Governance Broker must *push/spawn* coding tasks autonomously, Broker must invoke a supported headless execution surface (e.g., `agy -p` CLI if installed and Owner-approved, or the AgentLoop daemon) rather than Antigravity Desktop GUI.
3. **Browser Extension Boundary Preserved:** The browser Extension bridges ChatGPT Web ↔ Governance Broker (`127.0.0.1:5761`) only and must not attempt to drive Antigravity Desktop directly.

---

## 8. Unsupported Assumptions That Must Not Be Carried Into Implementation

- **DO NOT assume** `mcp_config.json` (Direction A) enables Governance Broker to push tasks into Antigravity Desktop (Direction B).
- **DO NOT assume** `127.0.0.1:50829`–`51010` (`Antigravity.exe` / `language_server.exe`) are stable, supported, or unauthenticated external APIs.
- **DO NOT assume** `ConversationService` (`ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN`) is available to external standalone processes outside the Antigravity agent environment.
- **DO NOT assume** `agy` CLI (`agy -p`) is installed or equivalent to controlling Antigravity Desktop GUI sessions.
- **DO NOT use** Google Remote Control as a local-first integration path (it is cloud-mediated).

---

## 9. Recommended Next Experiment (Pending Owner Authorization)

- **Experiment A (Direction A — Broker MCP Verification):** With Owner authorization, temporarily add `broker-mcp.js` (`C:\PROJECT\Governance\implementation\broker\src\broker-mcp.js`) to `C:\Users\nguye\.gemini\config\mcp_config.json`, run Broker on `127.0.0.1:5761`, have Antigravity Desktop execute `broker_task_state` (read-only), verify Broker logs, and roll back `mcp_config.json`.
- **Owner Architecture Decision Required:** Decide whether Governance's coding-agent execution model uses (1) **Antigravity Desktop pull-only** via `broker-mcp.js`, or (2) a **headless CLI/daemon runner** (separate from Desktop App) for Broker-pushed tasks.

---

## 10. Evidence and Limitations

- **Directly Observed (`[OBSERVED]`):** Windows 11 Build `26300`, `Antigravity.exe` `2.38.0.0`, 10 `Antigravity.exe` + 1 `language_server.exe` PIDs, 5 listening `127.0.0.1` ports, `C:\Users\nguye\.gemini\config\mcp_config.json` schema (`agentloop-readonly`), absence of `agy` on `PATH` and absence of `hooks.json`, and live `agentloop_status` MCP response (`daemonAlive: true`).
- **Documented Facts (`[DOCUMENTED]`):** Bundled `antigravity-guide`, `agy-customizations`, and `conversations` skill references plus official `antigravity.google/docs` search results.
- **Limitations:** No live `broker-mcp.js` tool call was executed because `mcp_config.json` was not modified; `Antigravity.exe` / `language_server.exe` internal ports were not probed; `agy` CLI was not installed on this machine to test CLI-only behavior.
