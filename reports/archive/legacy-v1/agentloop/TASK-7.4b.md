# TASK 7.4b — Ephemeral MCP Launcher & Data Lifecycle Controls

## 1. Files Created or Modified (`C:\PROJECT\agentloop-test\AgentLoop`)

- **Created `src/mcp-launcher.js`:** Minimal Node.js built-in-only `stdio` launcher (`node:child_process`, `node:crypto`, `node:http`, `node:path`) that manages an ephemeral-token `daemon.js` + `mcp-server.js` session.
- **Modified `src/mcp-server.js`:** Added a `64 KB` size check in `log()` (`maxLogBytes = 64 * 1024`) rotating `state/logs/mcp.log` to `state/logs/mcp.log.1` to prevent unbounded log growth.
- **Created `test/launcher.test.js`:** End-to-end local test suite verifying ephemeral token generation, `stdio` MCP handshake, `agentloop_status`, blocked mutations, child-failure cleanup, repeated start/stop cycles, and zero token persistence.

---

## 2. Launcher Architecture & Process Lifecycle

```text
Caller (stdin/stdout)
   │  JSON-RPC 2.0 (stdout strictly reserved for mcp-server.js)
   ▼
src/mcp-launcher.js (generates 32-byte random hex token in memory)
   ├── 1. Spawns src/daemon.js (env: AGENTLOOP_API_TOKEN, stdio: ignore/pipe/pipe)
   │      └── Waits for authenticated GET http://127.0.0.1:5757/api/state -> 200
   ├── 2. Spawns src/mcp-server.js (env: AGENTLOOP_API_TOKEN, stdio: pipe/pipe/pipe)
   │      └── Pipes stdin -> mcp.stdin, mcp.stdout -> stdout; daemon/mcp logs -> stderr
   └── 3. On stdin EOF, SIGINT, SIGTERM, child error, or exit:
          └── Terminates exact tracked child PIDs (taskkill /pid <pid> /T /F on Windows)
```

---

## 3. Token Handling & Security Properties

- **In-memory only:** `crypto.randomBytes(32).toString('hex')` is generated per launcher invocation and passed solely via `childEnv.AGENTLOOP_API_TOKEN`.
- **No persistence or leakage:** Never written to `mcp_config.json`, `state/mcp-token`, `state/logs/mcp.log`, `stdout`, or CLI arguments; `redact()` scrubs the token from any forwarded `stderr`/`daemon` output.
- **Read-only enforcement:** `daemon.js` and `mcp-server.js` inherit `config.json` (`readOnly: true`); `bridge.js` (`5758`) is never started.

---

## 4. Tests Performed & Results

- **`node test/launcher.test.js` — PASSED (`launcher.test.js: all assertions passed`):**
  1. Full MCP session via `mcp-launcher.js`: `initialize`, `notifications/initialized`, `tools/list` (`["agentloop_status"]` only), `agentloop_status` (`daemonAlive: true`), and `dispatch_task` / `start_loop` / `send_message` rejected (`isError: true`).
  2. Verified `state/mcp-token` and `state/bridge.json` do not exist and no 64-char hex token appears in `state/logs/mcp.log` or `stderr`.
  3. Simulated `mcp-server.js` startup failure (`process.exit(2)` in isolated temp script): launcher exited non-zero and terminated `daemon.js` (port `5757` closed).
  4. Two additional repeated start/stop cycles: all `agentloop_status` calls succeeded and ports `5757`/`5758` closed cleanly after each cycle.
- **`node test/security.test.js` — PASSED (`security.test.js: all assertions passed`).**

---

## 5. Process & Port Status After Cleanup

- **Listening ports (`Get-NetTCPConnection -LocalPort 5757,5758 -State Listen`):** Both `5757` and `5758` are closed.
- **Task-created processes:** All launcher, daemon, and MCP child processes exited cleanly after each cycle; no unrelated processes were terminated.

---

## 6. Data Inventory & Disk Usage Before / After

- **Before (`state/`):** `state\daemon.json` (`114` bytes), `state\logs\mcp.log` (`66` bytes) -> **`180` bytes total** (plus empty `tasks/{pending,running,done}`, `results/`).
- **During / After 4 launcher cycles (`state/`):** `state\daemon.json` (`114` bytes, overwritten in-place), `state\logs\mcp.log` (`165` bytes, +`99` bytes for 3 `started` lines) -> **`279` bytes total**.
- **Bounded growth:** `mcp.log` rotates at `64 KB` (`mcp.log.1`, max ~`128 KB` total); `daemon.json` is overwritten atomically in-place. Temp directory used for the simulated failure test was removed immediately in `finally`.

---

## 7. Persistent Files Intentionally Retained

- `state\daemon.json` (`114` bytes): Operational heartbeat file from the last daemon run (PID is dead; overwritten on next run; retained because `taskkill /T /F` on Windows bypasses JS `SIGTERM` handlers).
- `state\logs\mcp.log` (`165` bytes): Bounded diagnostic lifecycle log (`started` timestamps only; no tokens or prompts).

---

## 8. Remaining Risks & Unverified Behavior

- **Unverified with Antigravity Desktop:** Not yet registered in `C:\Users\nguye\.gemini\config\mcp_config.json` or tested live from Antigravity Desktop chat (pending Task 7.5).
- **Windows parent-kill edge case:** If Antigravity Desktop kills `mcp-launcher.js` directly with `TerminateProcess` without closing `stdin` or sending `SIGINT`, `daemon.js` could be orphaned (would require a Windows Job Object or stdin-parent watchdog if observed in Task 7.5).

---

## 9. Git Commit Information

- **AgentLoop (`C:\PROJECT\agentloop-test\AgentLoop`, local only, not pushed upstream):**
  - Baseline: `d08729814b9d55f74dcfa0d63996f4aa20edd9a7`
  - Implementation commit: `ff8a033480f9e38afa5f804834107e4490617913` (`feat(mcp): add ephemeral-token stdio launcher and bounded mcp.log`)
- **Governance (`C:\PROJECT\Governance`):** `TASK-7.4b.md` committed and pushed to `origin/main`.
