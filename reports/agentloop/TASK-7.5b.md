# TASK 7.5b — Register and Verify AgentLoop Read-only MCP in Antigravity Desktop

## 1. Task Objective and Scope

Document the live registration, functional verification, and process lifecycle testing of the hardened read-only AgentLoop MCP launcher (`agentloop-readonly`) in Antigravity Desktop on Windows.

- **Target MCP name:** `agentloop-readonly`
- **Target configuration:** `C:\Users\nguye\.gemini\config\mcp_config.json`
- **AgentLoop workspace:** `C:\PROJECT\agentloop-test\AgentLoop` (local commit `d2a167f6417bf0619bf92e1a698e55a85710f310`)
- **Scope boundary:** Documentation-only finalization; no AgentLoop source code, runtime files, or Antigravity settings were modified during this reporting step.

---

## 2. Environment and Registration Details

- **Pre-change configuration:** `C:\Users\nguye\.gemini\config\mcp_config.json` existed as a `0`-byte empty file (`SHA-256: E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855`).
- **Backup created:** `C:\Users\nguye\.gemini\config\mcp_config.json.bak-task75b` (`0` bytes, `SHA-256: E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855`).
- **Registration entry written:**
  - `command`: `C:\Program Files\nodejs\node.exe`
  - `args`: `["C:\\PROJECT\\agentloop-test\\AgentLoop\\src\\mcp-launcher.js"]`
  - `cwd`: `C:\PROJECT\agentloop-test\AgentLoop`
  - No `env` block or `AGENTLOOP_API_TOKEN` stored in `mcp_config.json`.
- **Post-change configuration:** `601` bytes, `SHA-256: 842DB91FDCB6F14A9AAA82759505663CA2CEA7ADAC5FD35F1BB5C08EF6481B41`.
- **Activation observation:** Antigravity Desktop did not auto-load the newly registered MCP mid-session; a full application restart was required before `agentloop-readonly` appeared and connected.

---

## 3. MCP Tool Exposure and Functional Test

- **Tool exposure:** Antigravity Desktop exposed **exactly one tool** under `agentloop-readonly`: `agentloop_status` (lazy schema cached at `C:\Users\nguye\.gemini\antigravity\mcp\agentloop-readonly\agentloop_status.json`). No mutation tools (`dispatch_task`, `start_loop`, `send_message`) were exposed.
- **Initial `agentloop_status` call result:**
  ```json
  {
    "daemonAlive": true,
    "counts": { "pending": 0, "running": 0, "done": 0, "failed": 0 },
    "runningTasks": [],
    "recentResults": []
  }
  ```
- **Observed processes & ports during initial run:**
  - `mcp-launcher.js`: PID `8364` (Parent PID `31360`)
  - `daemon.js`: PID `20692` (Parent PID `8364`), listening on `127.0.0.1:5757`
  - `mcp-server.js`: PID `28432` (Parent PID `8364`)
  - Port `5758` (`bridge.js`): Closed.

---

## 4. Restart Verification

- **Action:** Triggered **More actions -> Restart** on `agentloop-readonly` in Antigravity Desktop.
- **Result:** MCP reconnected successfully, tool count remained `1` (`agentloop_status`), and a direct `call_mcp_tool` invocation returned:
  ```json
  {"daemonAlive":true,"counts":{"pending":0,"running":0,"done":0,"failed":0},"runningTasks":[],"recentResults":[]}
  ```
- **Lifecycle effect:** Restarting replaced the initial process tree (`8364` / `20692` / `28432`) with a new process tree (`23232` / `12272` / `20284`).

---

## 5. Disable Lifecycle Findings

After disabling `agentloop-readonly` in Antigravity Desktop:
- **MCP tool availability:** `agentloop-readonly` was removed from the agent's active MCP tool list.
- **MCP server & daemon process lifecycle (read-only PowerShell inspection):**
  - Port `5757` **remained LISTENING** at `127.0.0.1:5757` (OwningProcess: PID `12272`).
  - Port `5758` remained closed.
  - All three processes from the restarted session **remained running**:
    - `mcp-launcher.js`: PID `23232` (Parent PID `31360`)
    - `daemon.js`: PID `12272` (Parent PID `23232`)
    - `mcp-server.js`: PID `20284` (Parent PID `23232`)
- **Conclusion:** Disabling the MCP entry in Antigravity Desktop hides/unloads the tool from the agent interface, **but does not immediately terminate the `stdio` launcher or its child processes**. Disable is **not** a process cleanup mechanism.

---

## 6. Full Application Exit Cleanup Findings

- **Action:** The Owner exited Antigravity Desktop completely, waited, and ran read-only PowerShell checks:
  - `Get-NetTCPConnection` filtered for ports `5757` and `5758`.
  - `Get-CimInstance Win32_Process` filtered for `mcp-launcher.js`, `daemon.js`, and `mcp-server.js`.
- **Result:** Neither command returned any matching port listener or process.
- **Conclusion:** **Full Antigravity Desktop application exit** is the verified cleanup path that terminated the launcher, `daemon.js`, and `mcp-server.js`, and closed port `5757`.

---

## 7. Reopen / Re-enable Observation

- **Action:** The Owner reopened Antigravity Desktop (`agentloop-readonly` remained Disabled) and then re-enabled it.
- **Observed UI state:** The Owner reported that `agentloop-readonly` appeared normal after re-enabling.
- **Evidence limitation:** **No new `agentloop_status` call and no fresh PID/port inspection** were supplied after this final re-enable; runtime tool execution and PIDs after re-enable are **not verified**.

---

## 8. Security and Data Lifecycle Observations

- **Token security:** `AGENTLOOP_API_TOKEN` remained ephemeral in memory; `mcp_config.json` contains no token or `env` block, and neither `state/mcp-token` nor `state/bridge.json` was created.
- **State directory after Disable (`C:\PROJECT\agentloop-test\AgentLoop\state`):**
  - `daemon.json`: `114` bytes
  - `logs/mcp.log`: `363` bytes
  - **Total:** `477` bytes (up from `411` bytes before TASK 7.5b; bounded `64 KB` log rotation intact; no task or result files created).
- **Backup file retained:** `C:\Users\nguye\.gemini\config\mcp_config.json.bak-task75b` remains on disk for safe rollback if needed.

---

## 9. Acceptance Criteria Matrix

| Criterion | Status | Notes |
| :--- | :--- | :--- |
| Antigravity Desktop recognizes `agentloop-readonly` | **PASS** | Required full app restart on initial registration. |
| Exactly one read-only tool exposed (`agentloop_status`) | **PASS** | Verified in both initial and post-Restart runs. |
| `agentloop_status` works from Antigravity Desktop | **PASS** | Verified before and after **Restart**. |
| No mutation capability exposed | **PASS** | Only `agentloop_status` registered. |
| Token remains ephemeral | **PASS** | No token in `mcp_config.json`, `state/mcp-token`, or logs. |
| Process cleanup verified across lifecycle | **PARTIAL** | **Full app exit** cleaned up all processes and closed `5757`; **Disable** left launcher/daemon/MCP running. |
| No uncontrolled data growth | **PASS** | `state/` grew by `66` bytes (`411` -> `477` bytes); `64 KB` log rotation preserved. |
| Post-reopen re-enable functional & PID/port check | **NOT VERIFIED** | UI appeared normal, but no post-re-enable `agentloop_status` or PID/port check was run. |
| Original configuration restorable & no unrelated changes | **PASS** | Backup `mcp_config.json.bak-task75b` preserved; AgentLoop source unmodified. |

---

## 10. Remaining Limitations and Risks

1. **Disable does not stop background processes:** Toggling **Disable** on `agentloop-readonly` leaves `127.0.0.1:5757` and `mcp-launcher.js` running until Antigravity Desktop exits completely.
2. **Initial registration requires full app restart:** Editing `mcp_config.json` while Antigravity Desktop is open did not hot-load the new server.
3. **Post-re-enable state unverified:** Runtime behavior after reopening and re-enabling `agentloop-readonly` lacks a fresh `agentloop_status` / PID check.
4. **Same-user Windows 11 Home boundary:** As documented in TASK-04 through TASK-07, same-OS-user local processes share user-level access on Windows 11 Home.

---

## 11. Final Assessment

**Partial / Conditionally Successful Integration:** `agentloop-readonly` integrates cleanly with Antigravity Desktop over `stdio` with an ephemeral token, exposes strictly `agentloop_status`, survives **More actions -> Restart**, and cleans up completely upon **full Antigravity Desktop exit**. Operators must note that **Disable** only hides the tool from the agent without terminating the underlying `mcp-launcher.js` / `daemon.js` processes until the application exits.
