# TASK 7.7 — AgentLoop Read-only Integration Final Security Review

## 1. Executive Summary

An independent, read-only security review of `C:\PROJECT\agentloop-test\AgentLoop` (commit `d2a167f6417bf0619bf92e1a698e55a85710f310`) and Governance reports `TASK-7.1` through `TASK-7.6` confirms that the read-only `agentloop-readonly` MCP integration is **CONDITIONAL PASS** for continued **supervised, local-only, read-only use** with Antigravity Desktop on Windows 11 Home.

- **Critical / High findings:** **0**.
- **Core controls verified in source:** Fail-closed `readOnly: true` default (`src/store.js`), Bearer token + `Host`/`Origin` validation + `GET /api/state`-only allowlist (`src/daemon.js`), `[agentloop_status]`-only MCP exposure (`src/tools.js`), ephemeral 32-byte in-memory token + dual parent-`stdin`/PID watchdog (`src/mcp-launcher.js`), and `bridge.js` startup refusal.
- **Key conditions & limitations:** Toggling **Disable** in Antigravity Desktop hides the tool from the agent without terminating the `mcp-launcher.js` / `daemon.js` processes (full Antigravity Desktop exit is required for process cleanup); `bridge.js`'s standalone guard was verified by static inspection only; and network isolation was verified via point-in-time PowerShell snapshots rather than continuous packet capture.

No source code, tests, configuration, or system settings were modified, and no processes were started or stopped during this review.

---

## 2. Reviewed Commits and Files

- **AgentLoop (`C:\PROJECT\agentloop-test\AgentLoop`):**
  - Branch `main`, clean working tree, commit `d2a167f6417bf0619bf92e1a698e55a85710f310` (4 local commits ahead of upstream `f3cdcd096888eaa71588342435771dc3d4dc4c41`: `306fa99`, `d087298`, `ff8a033`, `d2a167f`).
  - Inspected files: `config.json`, `src/store.js`, `src/daemon.js`, `src/tools.js`, `src/mcp-server.js`, `src/mcp-launcher.js`, `bridge.js`, `test/security.test.js`, `test/launcher.test.js`, and `state/` (`daemon.json` 113 bytes, `logs/mcp.log` 396 bytes).
- **Governance (`C:\PROJECT\Governance`):**
  - Branch `main`, clean working tree; reviewed `TASK-7.1` through `TASK-7.6`.

---

## 3. Source-Level Findings

| Control | Source Evidence | Status |
| :--- | :--- | :--- |
| **`readOnly` defaults to `true`** | `config.json:3`, `src/store.js:40, 58` (`typeof loaded.readOnly === 'boolean' ? loaded.readOnly : defaults.readOnly`) | **Verified** |
| **Only authenticated `GET /api/state` allowed** | `src/daemon.js:2553–2570` (`handleRequest` returns `403` for all other routes/methods in `readOnly`) | **Verified** |
| **Bearer + `Host`/`Origin` fail closed** | `src/daemon.js:124–153, 2554–2565` (`127.0.0.1:<port>`/`localhost:<port>`, rejects `Origin`, `crypto.timingSafeEqual`) | **Verified** |
| **MCP exposes only `agentloop_status`** | `src/tools.js:176–178, 191` (`tools` filtered, `callTool` rejects all other names) | **Verified** |
| **Bridge & worker execution blocked** | `src/daemon.js:169, 377, 1744, 2886, 2905`; `bridge.js:293–297` | **Verified** |
| **Shutdown skips `stopBridge()` & task mutations** | `src/daemon.js:2733–2745` (`if (!isReadOnly())`) | **Verified** |
| **Ephemeral token & `stdio` watchdog** | `src/mcp-launcher.js:108–150` (`crypto.randomBytes(32)`, env-only, `redact()`, `AGENTLOOP_WATCH_PARENT_STDIN=1`, `AGENTLOOP_PARENT_PID`); `src/daemon.js:2945–2966` | **Verified** |
| **No mismatches with TASK-7.1–7.6 reports** | All source behavior matches prior reports | **Verified** |

---

## 4. Test Coverage Assessment (Static Inspection; No Tests Executed in TASK-7.7)

- **Covered and previously executed (at commit `d2a167f` in TASK-7.4c):**
  - `test/security.test.js`: Missing/non-boolean/malformed config defaults, `401` (unset/wrong token), `403` (15 blocked routes/methods + bad `Host` + `Origin`), `bridgeMayBeRunning()` fail-closed checks, `start()` refusal, `stop()` skipping `stopBridge()`, `startBridge()`/`fillSlots()`, MCP tool allowlist, and `401`/`403` error surfacing.
  - `test/launcher.test.js`: Normal MCP session, `agentloop_status`, blocked mutations, simulated MCP startup failure cleanup, abrupt `SIGKILL` (`TerminateProcess`) cleanup, repeated cycles, and token non-persistence.
- **Not executed / static-only:**
  - `bridge.js` standalone `start()` guard (`bridge.js:293–297`): verified by static inspection only.
  - Upstream `npm test` / `e2e.test.js`: not executed (outside read-only scope; requires `readOnly: false` and engine fixtures).

---

## 5. Runtime & Network Evidence Assessment

- **Verified by local harness (`TASK-7.3`, `TASK-7.4b`, `TASK-7.4c`):** Ephemeral token, `401`/`403` enforcement, MCP `stdio` JSON-RPC, `64 KB` log rotation, and abrupt `SIGKILL` cleanup.
- **Verified in Antigravity Desktop (`TASK-7.5b`, `TASK-7.6`):** Initial registration (after app restart), **More actions -> Restart**, single `agentloop_status` tool exposure, live `daemonAlive: true` response, and full cleanup on **Antigravity Desktop exit**.
- **Point-in-time only (`TASK-7.6`):** `Get-NetTCPConnection` and `Get-NetUDPEndpoint` snapshots at `14:00:04` and `14:00:26` confirmed only `127.0.0.1:5757` (`Listen`) and `127.0.0.1:55460 -> 127.0.0.1:5757` (`TimeWait`), with port `5758` closed and zero UDP endpoints. Continuous packet capture / ETW DNS tracing was not performed.
- **Unverified (`TASK-7.5b`):** Post-reopen re-enable was visually confirmed in UI only without a fresh `agentloop_status` call or PID/port check.

---

## 6. Data Lifecycle Assessment

- **Current `state/` contents (`509` bytes total):** `state\daemon.json` (`113` bytes, overwritten atomically in-place) and `state\logs\mcp.log` (`396` bytes, `64 KB` rotation to `mcp.log.1` in `src/mcp-server.js:12–27`).
- **No sensitive persistence:** No `state/mcp-token`, no `state/bridge.json`, no task/result files, and no `AGENTLOOP_API_TOKEN` in `mcp_config.json` or logs.
- **Cleanup hygiene:** Launcher creates no temp files; operational metadata (`daemon.json`, `mcp.log`) is bounded.

---

## 7. Threat Model & Risk Classification

| # | Threat / Risk | Severity | Evidence & Assessment |
| :--- | :--- | :--- | :--- |
| 1 | **Other local processes calling `127.0.0.1:5757`** | **Low** | Blocked by `AGENTLOOP_API_TOKEN` (`401`) and `readOnly: true` (`403` on all mutations); cannot execute engines. |
| 2 | **Same-user OS process access on Windows 11 Home** | **Medium** | Windows 11 Home lacks Sandbox/Hyper-V `vmms`; same-user processes can inspect user-owned env/files, accepted for single-user read-only use. |
| 3 | **Token exposure in config/logs/env** | **Low** | Ephemeral 32-byte token is in-memory/env only, scrubbed by `redact()`, never written to `mcp_config.json` or `mcp.log`. |
| 4 | **DNS rebinding / browser CSRF** | **Low** | `isAllowedHost()` + `Origin` rejection (`403`) + Bearer auth (`401`) block browser-originated requests. |
| 5 | **Unexpected bridge / tunnel activation** | **Low** | `startBridge()` returns `false`, `POST /api/bridge/start` returns `403`, `daemon.js` refuses startup if `bridgeMayBeRunning()`, `bridge.js` exits `1`. |
| 6 | **Abrupt launcher termination / orphan daemon** | **Low** | Mitigated by `AGENTLOOP_WATCH_PARENT_STDIN=1` + `500 ms` `AGENTLOOP_PARENT_PID` watchdog and verified under `SIGKILL` and full app exit. |
| 7 | **Antigravity Desktop `Disable` leaves processes running** | **Medium** | Verified in `TASK-7.5b`: `Disable` hides the tool but leaves `mcp-launcher.js` / `daemon.js` (`127.0.0.1:5757`) running until full Antigravity exit. |
| 8 | **Short-lived outbound traffic between snapshots** | **Informational** | `TASK-7.6` used point-in-time `Get-NetTCPConnection` snapshots; zero third-party npm deps and static audit (`TASK-06`) show no external runtime calls. |
| 9 | **Source/config drift after `d2a167f`** | **Low** | Mitigated by Governance audit trail and clean git status; verify commit SHA before future sessions. |

---

## 8. Unverified Assumptions & Limitations

1. Standalone execution of `bridge.js` in `readOnly: true` mode (verified statically, not executed).
2. Continuous packet-level / ETW DNS monitoring (not performed on Windows 11 Home).
3. Functional `agentloop_status` & PID/port state specifically after the final reopen/re-enable step in `TASK-7.5b`.

---

## 9. Final Recommendation

- **Overall Security Status:** **CONDITIONAL PASS**
- **Continued supervised read-only use:** **Reasonable and approved** under the current `readOnly: true` configuration with Antigravity Desktop, provided the Owner understands that **exiting Antigravity Desktop completely** (not merely clicking **Disable**) is required to stop `127.0.0.1:5757`.
- **Mandatory fixes before any future write-capable integration:**
  1. Strong OS-level isolation (Windows Pro Sandbox / Hyper-V VM) before enabling any `readOnly: false` or engine CLI execution.
  2. Explicit Owner re-approval and dedicated threat-model review before enabling `dispatch_task`, `start_loop`, `send_message`, or `bridge.js`.

---

## 10. Recommended Next Steps

1. Retain `C:\Users\nguye\.gemini\config\mcp_config.json.bak-task75b` while testing continues, or restore it when finished with read-only evaluation.
2. When closing a read-only evaluation session, exit Antigravity Desktop completely if you want `127.0.0.1:5757` closed immediately.
3. Do not enable `readOnly: false` or install `codex`/`claude` without a separate security design and Owner approval.
