# TASK 7.4c — Windows Process Lifecycle & Orphan Prevention

## 1. Executive Summary

Implemented and verified a zero-dependency Windows orphan-prevention mechanism in `C:\PROJECT\agentloop-test\AgentLoop` (commit `d2a167f6417bf0619bf92e1a698e55a85710f310`).

- **Solution chosen:** Dual Node.js built-in watchdog combining **parent `stdin` pipe EOF detection** (`AGENTLOOP_WATCH_PARENT_STDIN=1`) and a **500 ms parent-PID liveness check** (`AGENTLOOP_PARENT_PID` via `process.kill(parentPid, 0)`).
- **Why this works on Windows without native dependencies:** When Windows terminates `src/mcp-launcher.js` abruptly via `TerminateProcess` (`SIGKILL`), the OS kernel immediately closes all pipe handles owned by the launcher, delivering `end`/`close` to `daemon.js` `process.stdin` and `mcp-server.js` `process.stdin`, triggering clean `stop()` shutdown—without Win32 Job Objects, native addons, or elevated permissions.
- **All tests passed:** Both `node test/launcher.test.js` (including simulated `SIGKILL` abrupt launcher termination) and `node test/security.test.js` passed; ports `5757` and `5758` closed cleanly after every test.

---

## 2. Options Comparison (Windows Built-in vs. Native)

| Option | Abrupt Parent Kill (`TerminateProcess`) | Descendant Cleanup | Native Dependencies | Compatibility |
| :--- | :--- | :--- | :--- | :--- |
| **Windows Job Objects (`KILL_ON_JOB_CLOSE`)** | Kernel-enforced | Automatic for job tree | **Requires native addon / P/Invoke** | Not available in Node.js built-ins |
| **Node.js `SIGTERM` / `SIGINT` handlers only** | **Fails on Windows** (`TerminateProcess` bypasses JS handlers) | Manual | None | Insufficient alone |
| **Parent `stdin` pipe EOF + `AGENTLOOP_PARENT_PID` watchdog (Chosen)** | **Handled** (OS closes pipe handles on `TerminateProcess` + 500 ms `ESRCH` fallback) | `mcp-server.js` + `daemon.js` both exit cleanly | **None (built-in Node.js only)** | Full compatibility with `stdio` MCP |

---

## 3. Files Modified (`C:\PROJECT\agentloop-test\AgentLoop`)

- **`src/mcp-launcher.js`:** Spawns `daemon.js` with `stdio: ['pipe', 'pipe', 'pipe']`, passes `AGENTLOOP_PARENT_PID` and `AGENTLOOP_WATCH_PARENT_STDIN=1`, and closes `daemonChild.stdin` in `cleanup()` before `terminateChild()`.
- **`src/daemon.js`:** Added opt-in `process.stdin` `end`/`close` listener (`AGENTLOOP_WATCH_PARENT_STDIN === '1'`) and `500 ms` `process.kill(parentPid, 0)` interval (`AGENTLOOP_PARENT_PID`, `.unref()`'d), both triggering idempotent `stop()` and cleared in `stop()`.
- **`test/launcher.test.js`:** Added abrupt-termination test (`abrupt.child.kill('SIGKILL')` after `agentloop_status`) verifying port `5757` closes automatically.

---

## 4. Tests Executed & Results

- **`node test/launcher.test.js` — PASSED (`launcher.test.js: all assertions passed`):**
  - Normal MCP shutdown (`stdin.end()`), MCP startup failure (`process.exit(2)`), launcher `stdin` EOF, **simulated abrupt launcher termination (`SIGKILL` / `TerminateProcess`)**, and 2 repeated start/stop cycles.
  - Verified ports `5757` and `5758` closed after every scenario, zero token persistence (`state/mcp-token` and `state/bridge.json` absent; no 64-char hex token in `mcp.log` or `stderr`), and no unrelated processes terminated.
- **`node test/security.test.js` — PASSED (`security.test.js: all assertions passed`).**

*Distinction:* Abrupt termination was verified using a controlled Node.js test harness (`child.kill('SIGKILL')`); live termination behavior by **Antigravity Desktop** itself has not yet been tested (pending Task 7.5).

---

## 5. Data Lifecycle & Disk Usage

- **Before (`state/`):** `279` bytes (`state\daemon.json` `114` bytes, `state\logs\mcp.log` `165` bytes).
- **After 5 additional launcher sessions (`state/`):** `411` bytes (`state\daemon.json` `114` bytes, `state\logs\mcp.log` `297` bytes).
- **`64 KB` log rotation (`mcp.log` -> `mcp.log.1`) preserved**, no prompts or tokens stored, and temporary test dir removed in `finally`.

---

## 6. Git Commit Information

- **AgentLoop (`C:\PROJECT\agentloop-test\AgentLoop`, local only, not pushed upstream):**
  - Baseline: `ff8a033480f9e38afa5f804834107e4490617913`
  - Commit: `d2a167f6417bf0619bf92e1a698e55a85710f310` (`feat(lifecycle): prevent orphan daemon via parent stdin and PID watchdog`)
- **Governance (`C:\PROJECT\Governance`):** `TASK-7.4c.md` committed and pushed to `origin/main`.
