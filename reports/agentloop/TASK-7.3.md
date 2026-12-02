# TASK 7.3 — Local Runtime & MCP stdio Smoke Test

## 1. Executive Summary

The local runtime and MCP `stdio` smoke test for `C:\PROJECT\agentloop-test\AgentLoop` **passed all acceptance criteria**.

- **Daemon (`src/daemon.js`):** Started cleanly in `readOnly: true` mode on `127.0.0.1:5757` with an ephemeral in-memory `AGENTLOOP_API_TOKEN`, accepted authenticated `GET /api/state` (`200`), rejected unauthenticated `GET /api/state` (`401`), and rejected `POST /api/dispatch` and `GET /api/bridge` (`403`).
- **MCP `stdio` (`src/mcp-server.js`):** Completed `initialize` (`2025-06-18`) and `notifications/initialized`, exposed only `agentloop_status` in `tools/list`, returned live `daemonAlive: true` state via `tools/call`, rejected `dispatch_task`, `start_loop`, and `send_message`, and surfaced `Unauthorized.` (`isError: true`) when tested with an invalid token.
- **Bridge & execution:** Port `5758` remained closed throughout, no `bridge.js` or coding engine was started, and no tasks were executed.

---

## 2. Environment & Baseline

- **Repository:** `C:\PROJECT\agentloop-test\AgentLoop`
- **Commit:** `d08729814b9d55f74dcfa0d63996f4aa20edd9a7` (ahead 2 of `origin/main`, clean working tree; implementation commit `306fa99f364c6d61442200a6fd6c4bf5fa4cf782` + regression tests `d087298`).
- **Configuration:** `config.json` with `"readOnly": true`, `"dashboardPort": 5757`.
- **Runtime:** `Node.js v24.16.0` on `Microsoft Windows 11 Home Single Language`. No `codex`, `claude`, or `agy` CLI installed.
- **Process IDs observed (all exited cleanly before report):**
  - `src/daemon.js`: PID `22640`
  - `src/mcp-server.js` (valid token): PID `20764`
  - `src/mcp-server.js` (invalid token): PID `29520`

---

## 3. HTTP & MCP JSON-RPC Test Results

### Phase B — Daemon HTTP Checks (`127.0.0.1:5757`)
| Check | Result |
| :--- | :--- |
| `GET /api/state` (unauthenticated) | `401 Unauthorized` |
| `GET /api/state` (`Authorization: Bearer <ephemeral>`) | `200 OK` (`daemon.alive: true`) |
| `POST /api/dispatch` (authenticated) | `403 Forbidden` |
| `GET /api/bridge` (authenticated) | `403 Forbidden` |

### Phase C — MCP `stdio` JSON-RPC 2.0 Checks
| Method / Tool | Result |
| :--- | :--- |
| `initialize` (`id: 1`, `2025-06-18`) | Succeeded (`serverInfo.name: "agentloop"`) |
| `notifications/initialized` | Accepted (notification) |
| `tools/list` (`id: 2`) | Returned `["agentloop_status"]` (1 tool only) |
| `tools/call` `agentloop_status` (`id: 3`, valid token) | Succeeded (`daemonAlive: true`, counts all `0`, `runningTasks: []`, `recentResults: []`) |
| `tools/call` `dispatch_task` (`id: 4`) | Rejected (`isError: true`, `"Tool is disabled in read-only mode."`) |
| `tools/call` `start_loop` (`id: 5`) | Rejected (`isError: true`, `"Tool is disabled in read-only mode."`) |
| `tools/call` `send_message` (`id: 6`) | Rejected (`isError: true`, `"Tool is disabled in read-only mode."`) |
| `tools/call` `agentloop_status` (invalid token, PID `29520`) | Surfaced auth error (`isError: true`, `"Unauthorized."`) |
| `stdout` / `stderr` hygiene | `nonJsonLines: []`, `stderr: ""` on both MCP sessions |

---

## 4. Port Observations & Cleanup Verification

| Stage | Port `5757` (`daemon`) | Port `5758` (`bridge`) |
| :--- | :--- | :--- |
| **Before (Phase A)** | Closed | Closed |
| **During (Phase B/C)** | Open (`127.0.0.1:5757`) | Closed |
| **After (Phase D)** | Closed | Closed |

- **Process cleanup:** `mcp-server.js` (PIDs `20764`, `29520`) exited with code `0` on `stdin.end()`. `daemon.js` (PID `22640`) exited on `daemon.kill()` (`signal: SIGTERM`). `Get-Process` confirmed none of the three PIDs remain active.
- **State inspection:** `state/` contains only empty `tasks/{pending,running,done}`, `results/`, `logs/mcp.log`, and `daemon.json` (leftover because Windows `TerminateProcess`/`SIGTERM` bypasses JS signal handlers; PID `22640` is dead). No `state/mcp-token`, no `state/bridge.json`, and no task/result files were created.
- **Temporary test runner:** Deleted from scratch directory after execution; `AgentLoop` git working tree remains clean (`## main...origin/main [ahead 2]`).
