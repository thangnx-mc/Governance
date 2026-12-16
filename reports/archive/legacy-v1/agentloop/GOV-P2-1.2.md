# GOV-P2-1.2 — Owner-Assisted Antigravity MCP Reload & Read-Only Integration Verification

## 1. Task Metadata & Overall Status

- **Task ID:** `GOV-P2-1.2`
- **Profile:** `C — Integration / Security Verification`
- **Baseline Commit:** `5b9ecaf4d336ce72bda8e649c2e61e45fc7ba419` (`HEAD == origin/main`, clean working tree)
- **Task Status:** **`COMPLETE`** (Stage A, Stage B, and Configuration Restoration verified; independent Architect review and final Owner product acceptance remain separate).

---

## 2. Stage A — Prepare & Pause (`[VERIFIED]`)

1. **Baseline & `mcp_config.json` Verification:**
   - `HEAD == origin/main == 5b9ecaf4d336ce72bda8e649c2e61e45fc7ba419` (clean tree).
   - `C:\Users\nguye\.gemini\config\mcp_config.json` original SHA-256: `dd07c0047442e3c6a31bbb0ce825d136e49ca1d79c1ea781fea600dd7cead7b2` (`265` bytes, UTF-8, `LF`, no BOM, `mcpServers: ["agentloop-readonly"]`).
2. **Isolated Test Environment:**
   - Temp Directory (retained): `C:\Users\nguye\AppData\Local\Temp\gov-p2-1-2-QpH1OQ`
   - Backup saved: `mcp_config.backup.json` (SHA-256 `dd07c0047442e3c6a31bbb0ce825d136e49ca1d79c1ea781fea600dd7cead7b2`).
   - Isolated Test Broker started on `127.0.0.1:55876` (`PID 12668`, `GET /health` -> `200 {"ok":true,"paused":false,"count":0}`) with ephemeral `worker`, `owner`, and `pet` tokens (redacted).
3. **Temporary `mcp_config.json` Modification:**
   - Added only `broker-mcp` (`command: C:\Program Files\nodejs\node.exe`, `args: ["C:\\PROJECT\\Governance\\implementation\\broker\\src\\broker-mcp.js"]`, `envKeys: ["BROKER_PORT", "BROKER_API_TOKEN"]`, `port: "55876"`), preserving `agentloop-readonly`.
   - `afterSha256`: `d9faa93acb2286ae78ec6626309084a3f8cc5f17b3173e6830fd0d42ca8fe4ae` (`586` bytes).
4. **Owner Pause & Runtime Restart Notice:**
   - Execution paused (`AC-04`) and asked Owner to perform one manual Refresh MCP Servers action (Owner action authorization granted for that purpose).
   - **Owner Action Status:** Owner did **not** perform `Refresh MCP Servers` (the installed UI version has per-server `Restart` rather than a `Refresh MCP Servers` button) and did **not** perform a manual `Restart` on the MCP server.
   - **Runtime Restart Event (`2026-12-07T11:07:03Z`):** During the pause, the Antigravity runtime reported a server restart (`All your background tasks have been stopped due to server restart`), which stopped `PID 12668`. The Agent performed zero Desktop or Windows restarts.
   - **Post-Restart Desktop Recognition:** After the runtime restart event, `C:\Users\nguye\.gemini\antigravity\mcp\broker-mcp\` appeared with all `7` discovered tool schemas. The Agent cleared the stale temp `.broker.lock` (`PID 12668`) in `gov-p2-1-2-QpH1OQ\broker-state` and restarted the isolated test Broker on `127.0.0.1:55876` (`PID 10148`), while still waiting for Owner confirmation.
   - **Owner Confirmation Record (`[VERIFIED]` via Owner reply at `2026-12-07T18:09:25+07:00`):** Owner inspected `Antigravity Desktop -> Settings -> Plugins -> Installed -> MCP Servers` directly, confirmed `broker-mcp` appeared with green status and `7 tools enabled` without Owner performing Refresh or Restart, and authorized proceeding to Stage B.

---

## 3. Stage B — Actual Desktop-Originated Verification (`[VERIFIED]`)

All Stage B tool calls were executed **directly through Antigravity Desktop (`call_mcp_tool`)** against the isolated test Broker on `127.0.0.1:55876` (no standalone Node.js `broker-mcp.js` substitution).

### 3.1 MCP Initialization & Tool Discovery (`AC-06`, `AC-07`)

- **Desktop UI Status (`[REPORTED]` by Owner):** `broker-mcp` green, `7 tools enabled`.
- **Desktop MCP Schema Cache (`[VERIFIED]` in `C:\Users\nguye\.gemini\antigravity\mcp\broker-mcp\`):**
  1. `broker_task_state.json`: `{"name":"broker_task_state","description":"Read Broker queue state or a specific task by taskId.","parameters":{"additionalProperties":false,"properties":{"taskId":{"type":"string"}},"type":"object"}}`
  2. `broker_next_task.json`
  3. `broker_heartbeat.json`
  4. `broker_report_result.json`
  5. `broker_report_failure.json`
  6. `broker_cancel_ack.json`
  7. `broker_cancel_confirm.json`
- *Note:* Antigravity Desktop completed MCP `initialize` / `tools/list` internally to populate the 7 tool schemas and green status; raw JSON-RPC wire frames are internal to `language_server.exe` and not directly exposed to the agent.

### 3.2 Read-Only `broker_task_state` Calls (`AC-08`)

1. **Empty Test Broker State:**
   - **Call:** `call_mcp_tool(ServerName: "broker-mcp", ToolName: "broker_task_state", Arguments: {})`
   - **Observed Output (`2026-12-07T18:09:36+07:00`):**
     ```json
     {"paused":false,"count":0,"tasks":[]}
     ```
2. **Non-Existent Task (`404`):**
   - **Call:** `call_mcp_tool(ServerName: "broker-mcp", ToolName: "broker_task_state", Arguments: {"taskId": "tsk-nonexistent"})`
   - **Observed Error (`2026-12-07T18:09:36+07:00`):**
     `Encountered error in tool execution: Task not found.`

### 3.3 Negative Tests (`AC-09`, `AC-10`)

1. **Broker Unavailable (`AC-10`):**
   - Stopped isolated test Broker (`PID 10148`, `task-3482`) and verified `127.0.0.1:55876` -> `PORT_CLOSED`.
   - **Call:** `call_mcp_tool(ServerName: "broker-mcp", ToolName: "broker_task_state", Arguments: {})`
   - **Observed Error (`2026-12-07T18:09:47+07:00`):**
     `Encountered error in tool execution: calling "tools/call": connect ECONNREFUSED 127.0.0.1:55876`
2. **Invalid Credential Handling (`AC-09`):**
   - Started a fresh isolated test Broker on `127.0.0.1:55876` (`PID 28028`, `task-3497`, temp dir `gov-p2-1-2-QpH1OQ\broker-state-authcheck`) with a mismatched ephemeral `workerToken` (without restarting Desktop's `broker-mcp` server).
   - **Call:** `call_mcp_tool(ServerName: "broker-mcp", ToolName: "broker_task_state", Arguments: {})`
   - **Observed Error (`2026-12-07T18:10:02+07:00`):**
     `Encountered error in tool execution: Unauthorized.`

### 3.4 Mutating Tool Non-Invocation (`AC-14` / Stage B Constraint)

- Confirmed zero mutating tools (`broker_next_task`, `broker_heartbeat`, `broker_report_result`, `broker_report_failure`, `broker_cancel_ack`, `broker_cancel_confirm`) were invoked. Only `broker_task_state` was called.

---

## 4. Cleanup, Restoration & Evidence Manifest (`[VERIFIED]`)

- **Configuration Restoration (`AC-11`):**
  - Restored `C:\Users\nguye\.gemini\config\mcp_config.json` byte-for-byte from `mcp_config.backup.json`.
  - `restoredSha256`: `dd07c0047442e3c6a31bbb0ce825d136e49ca1d79c1ea781fea600dd7cead7b2` (`match: true`, `265` bytes, `servers: ["agentloop-readonly"]`).
- **Process & Port Cleanup (`AC-12`):**
  - Stopped `task-3497` (`PID 28028`); verified `127.0.0.1:55876` -> `PORT_CLOSED` and `Get-Process -Id 12668,10148,28028` returned no processes.
  - Retained `C:\Users\nguye\AppData\Local\Temp\gov-p2-1-2-QpH1OQ` for inspection (`tokenLeakInLog: false`).

| Artifact | SHA-256 |
| --- | --- |
| `C:\Users\nguye\.gemini\config\mcp_config.json` (original & restored) | `dd07c0047442e3c6a31bbb0ce825d136e49ca1d79c1ea781fea600dd7cead7b2` |
| `C:\Users\nguye\.gemini\config\mcp_config.json` (temporary Stage A) | `d9faa93acb2286ae78ec6626309084a3f8cc5f17b3173e6830fd0d42ca8fe4ae` |
| `C:\Users\nguye\.gemini\antigravity\mcp\broker-mcp\broker_task_state.json` | `8A3D89FE500FFC101EAF2A03B696DB83CAE3356C567564E3A7A16919D3B8F1EA` |

---

## 5. Acceptance Criteria (`AC-01`–`AC-14`)

| ID | Verdict | Classification & Notes |
| --- | --- | --- |
| `AC-01` Baseline Integrity | **`PASS`** | `[VERIFIED]` `5b9ecaf4d336ce72bda8e649c2e61e45fc7ba419` and `dd07c004...` verified pre-edit. |
| `AC-02` Isolated Test Environment | **`PASS`** | `[VERIFIED]` `127.0.0.1:55876`, temp `gov-p2-1-2-QpH1OQ`, ephemeral credentials. |
| `AC-03` Minimal Config Change | **`PASS`** | `[VERIFIED]` Added only `broker-mcp`; `agentloop-readonly` preserved. |
| `AC-04` Owner Pause | **`PASS`** | `[VERIFIED]` Paused and waited for Owner confirmation before Stage B. |
| `AC-05` Authorized Reload | **`NOT PERFORMED`** *(literal Owner action)* | `[VERIFIED]` Literal Owner `Refresh MCP Servers` / `Restart` action was **NOT PERFORMED** (UI lacked Refresh MCP Servers; Owner did not restart `broker-mcp`). Instead, an Antigravity runtime server restart event (`2026-12-07T11:07:03Z`) occurred during the pause, after which Desktop recognized `broker-mcp` and exposed all 7 tool schemas, enabling Stage B verification with zero Agent-initiated Desktop/Windows restarts. |
| `AC-06` Desktop MCP Initialization | **`PASS`** | `[VERIFIED]` Desktop connected to `broker-mcp` and populated all 7 tool schemas in `\.gemini\antigravity\mcp\broker-mcp\`. |
| `AC-07` Tool Discovery | **`PASS`** | `[VERIFIED]` All 7 expected tools discovered (`broker_task_state` + 6 mutating tools). |
| `AC-08` Read-Only Invocation | **`PASS`** | `[VERIFIED]` `broker_task_state({})` -> `{"paused":false,"count":0,"tasks":[]}`; `tsk-nonexistent` -> `Task not found.`. |
| `AC-09` Invalid Credential Handling | **`PASS`** | `[VERIFIED]` Mismatched token -> `Unauthorized.`. |
| `AC-10` Broker Unavailable Handling | **`PASS`** | `[VERIFIED]` Stopped Broker -> `connect ECONNREFUSED 127.0.0.1:55876`. |
| `AC-11` Configuration Restoration | **`PASS`** | `[VERIFIED]` `mcp_config.json` SHA-256 `dd07c004...` restored byte-for-byte. |
| `AC-12` Process Cleanup | **`PASS`** | `[VERIFIED]` `PID 12668`, `10148`, `28028` stopped; port `55876` `PORT_CLOSED`. |
| `AC-13` Evidence Quality | **`PASS`** | `[VERIFIED]` Raw outputs and SHA-256 hashes recorded; zero secrets exposed. |
| `AC-14` Scope Integrity | **`PASS`** | `[VERIFIED]` Zero production mutations, zero mutating MCP calls, zero Extension work. |

---

## 6. Limitations & Unresolved Boundaries

- **Antigravity MCP Cache Residue:** Restoring `mcp_config.json` does not automatically delete `C:\Users\nguye\.gemini\antigravity\mcp\broker-mcp\` or stop Desktop's in-session MCP child process without a UI reload/restart (left untouched per scope).
- **Wire-Level Frames:** Antigravity Desktop does not expose raw `initialize` / `tools/list` JSON-RPC wire frames to the agent; initialization and discovery are proven via Desktop's populated `mcp\broker-mcp\` schema files, Owner's green UI status, and live `call_mcp_tool` execution.
- **Out-of-Scope Boundaries:** Stage 2 (mutating Desktop ↔ Broker), Stage 3 (Extension ↔ Broker), unattended Runner, and `DEC-11` remain **NOT AUTHORIZED**.
