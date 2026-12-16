# TASK 7.6 — Windows Runtime Network Observation

## 1. Objective and Scope

Perform a read-only runtime network observation of the hardened `agentloop-readonly` MCP integration on Windows using built-in PowerShell inspection commands (`Get-CimInstance Win32_Process`, `Get-NetTCPConnection`, `Get-NetUDPEndpoint`, `Get-Process`).

No source code, configuration, firewall rules, or running processes were modified, and no task dispatch, loop execution, or external network probes occurred.

---

## 2. Environment and Observation Time

- **Host OS:** `Microsoft Windows 11 Home Single Language` (`Build 26300`)
- **AgentLoop Workspace:** `C:\PROJECT\agentloop-test\AgentLoop` (`d2a167f6417bf0619bf92e1a698e55a85710f310`)
- **Observation 1 (Idle):** `2026-12-02T14:00:04.8911055+07:00`
- **Status Invocation (`agentloop_status`):** Between `14:00:14` and `14:00:16+07:00`
- **Observation 2 (Post-Call):** `2026-12-02T14:00:26.1291967+07:00`

---

## 3. Process Tree

Observed at `2026-12-02T14:00:04.8911055+07:00`:

| Role | Process Name | PID | Parent PID | Start Time | Executable / Script |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Antigravity Language Server** | `language_server.exe` | `9628` | `10824` | `12/2/2026 1:45:59 PM` | Antigravity `resources\bin\language_server.exe` |
| **MCP Launcher** | `node.exe` | `18160` | `9628` | `12/2/2026 1:46:01 PM` | `C:\PROJECT\agentloop-test\AgentLoop\src\mcp-launcher.js` |
| **AgentLoop Daemon** | `node.exe` | `7384` | `18160` | `12/2/2026 1:46:01 PM` | `C:\PROJECT\agentloop-test\AgentLoop\src\daemon.js` |
| **MCP stdio Server** | `node.exe` | `21404` | `18160` | `12/2/2026 1:46:01 PM` | `C:\PROJECT\agentloop-test\AgentLoop\src\mcp-server.js` |

---

## 4. TCP Listeners

Observed in both idle (`14:00:04`) and post-call (`14:00:26`) snapshots:

| Local Address | Local Port | State | Owning PID | Process |
| :--- | :--- | :--- | :--- | :--- |
| `127.0.0.1` | `5757` | `Listen` | `7384` | `node` (`src/daemon.js`) |
| `127.0.0.1` | `5758` | **Not listening** | — | `bridge.js` closed |

No other TCP listeners were owned by PIDs `18160`, `7384`, or `21404`.

---

## 5. TCP Connections During Idle

At `2026-12-02T14:00:04.8911055+07:00`, `Get-NetTCPConnection` filtered for `OwningProcess` in `{18160, 7384, 21404}` (`State -ne 'Listen'`) returned **zero** active TCP connections.

---

## 6. TCP Connections After Status Invocation

Invoked `agentloop_status` via `agentloop-readonly`:
```json
{"daemonAlive":true,"counts":{"pending":0,"running":0,"done":0,"failed":0},"runningTasks":[],"recentResults":[]}
```

Observed immediately after at `2026-12-02T14:00:26.1291967+07:00`:

| Local Address | Local Port | Remote Address | Remote Port | State | Owning PID |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `127.0.0.1` | `55460` | `127.0.0.1` | `5757` | `TimeWait` | `0` (closed socket in OS `TIME_WAIT`) |

No active or `TimeWait` connections to any non-loopback `RemoteAddress` were observed for PIDs `18160`, `7384`, or `21404`.

---

## 7. UDP Endpoints

In both idle (`14:00:04`) and post-call (`14:00:26`) snapshots, `Get-NetUDPEndpoint` filtered for `OwningProcess` in `{18160, 7384, 21404}` returned **zero** UDP endpoints.

---

## 8. External Endpoint Assessment

- **AgentLoop process tree (`18160`, `7384`, `21404`):** Zero external TCP connections or UDP endpoints were observed in either snapshot.
- **Antigravity Desktop / `language_server.exe` (`9628`):** System-wide Antigravity connections were intentionally excluded from AgentLoop attribution; no connection on `5757` or `5758` was external.

---

## 9. Comparison with Expected Architecture

| Expected Component / Behavior | Observed State | Status |
| :--- | :--- | :--- |
| Antigravity -> `stdio` `mcp-launcher.js` -> `mcp-server.js` | `9628` -> `18160` -> `21404` (`stdio`) | **PASS** |
| `daemon.js` bound exclusively to `127.0.0.1:5757` | `127.0.0.1:5757` (`Listen`, PID `7384`) | **PASS** |
| Bridge port `5758` remains closed | Not listening | **PASS** |
| Status call uses loopback `127.0.0.1:5757` only | `127.0.0.1:55460 -> 127.0.0.1:5757` (`TimeWait`) | **PASS** |
| No Cloudflare Tunnel / Codex / Claude / external endpoints | None observed in snapshots | **PASS** (snapshot-scoped) |

---

## 10. Findings, Limitations, and Residual Risks

- **Limitation (Snapshot vs. Continuous Capture):** `Get-NetTCPConnection` and `Get-NetUDPEndpoint` provide point-in-time kernel socket snapshots at `14:00:04` and `14:00:26`, not continuous packet-level capture or ETW DNS tracing. A short-lived outbound connection that opened and closed entirely between snapshots without leaving a socket would not be captured by this method alone.
- **Residual risk:** As noted in TASK-7.5b, `agentloop-readonly` remains running on `127.0.0.1:5757` until Antigravity Desktop exits completely.

---

## 11. Acceptance Criteria Matrix

| Criterion | Status |
| :--- | :--- |
| Process tree identified (`language_server.exe`, launcher, daemon, MCP server) | **PASS** |
| Ports `5757` and `5758` inspected | **PASS** |
| TCP connections inspected during idle and after `agentloop_status` | **PASS** |
| Relevant UDP endpoints inspected | **PASS** |
| External connections attributed carefully | **PASS** |
| Continuous packet/DNS capture beyond point-in-time snapshots | **NOT VERIFIED** |
| No system configuration or source files modified | **PASS** |

---

## 12. Final Assessment

**PASS (Snapshot-Verified Localhost-Only Behavior):** All observed AgentLoop listeners (`127.0.0.1:5757`) and post-call socket state (`127.0.0.1:55460 -> 127.0.0.1:5757` `TimeWait`) match the expected localhost-only architecture, with port `5758` closed, zero UDP endpoints, and zero non-loopback connections observed.
