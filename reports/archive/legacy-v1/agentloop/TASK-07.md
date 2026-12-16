# TASK-07 — AgentLoop Read-only Hardening Implementation Plan

## 1. Executive Summary

This document defines an implementation-ready, minimal, fail-closed plan to integrate AgentLoop with Antigravity Desktop on `Windows 11 Home` in a strictly local-only, read-only configuration.

Building on TASK-03 through TASK-06, this plan corrects five specific weaknesses identified in the initial TASK-05 design (most notably `src/store.js` stripping unrecognized keys in `loadConfig()`, dashboard HTML polling without auth headers, missing `Host`/`Origin` validation, `recoverRunningTasks()` state mutation on startup, and `agentloop_status` swallowing HTTP `401`/`403` errors).

**Readiness:** The design is **ready for implementation** in an isolated test clone (`C:\PROJECT\agentloop-test\AgentLoop`), **pending explicit Owner approval** for each execution stage. No source code, configuration, or system settings were modified, and no service was executed during this task.

---

## 2. Final Architecture

```text
Antigravity Desktop (Host)
   │  stdio (JSON-RPC 2.0: initialize, ping, tools/list, tools/call)
   │  env: AGENTLOOP_API_TOKEN (ephemeral per-session or test token)
   ▼
src/mcp-server.js  ──► src/tools.js (filtered: agentloop_status ONLY)
                          │  HTTP GET http://127.0.0.1:5757/api/state
                          │  Headers: Host: 127.0.0.1:5757, Authorization: Bearer <token>
                          ▼
                       src/daemon.js (127.0.0.1:5757, readOnly: true default)
                          ├── Allows: GET /api/state (authenticated)
                          ├── Blocks (403): /, /api/bridge, /api/log/*, all POST routes
                          └── Skips: fillSlots(), recoverRunningTasks(), bridge.js (5758 closed)
```

- **Local daemon:** `node src\daemon.js` bound exclusively to `127.0.0.1:5757`.
- **MCP transport:** `stdio` via `src/mcp-server.js` (zero network listener; `bridge.js` on `127.0.0.1:5758` stays stopped).
- **Exposed MCP surface:** `agentloop_status` only (`dispatch_task`, `start_loop`, and `send_message` removed from `tools/list` and rejected by `callTool()`).
- **External integrations:** No Cloudflare Tunnel (`cloudflared`), no `codex` CLI, and no `claude` CLI required or enabled.

---

## 3. Security Hardening & Corrections to TASK-05

### Corrections to TASK-05 Weaknesses
1. **`src/store.js` config whitelisting (Verified Source Fact):** `loadConfig()` (`src/store.js:46–72`) constructs a fixed object and drops unknown keys from `config.json`. Adding `"readOnly": true` to `config.json` alone would be ignored. **Fix:** Add `readOnly: loaded.readOnly !== false` to `defaults` and `loadConfig()` in `src/store.js` (fail-closed: `true` unless explicitly `false`).
2. **Dashboard UI vs. Bearer auth (Verified Source Fact):** `public/index.html` polls `/api/state` without an `Authorization` header, so requiring Bearer auth on `/api/state` breaks the browser UI anyway. **Fix:** In `readOnly` mode, disable `GET /`, `GET /index.html`, and `GET /api/log/*` (`403 Forbidden`), making the daemon a strict API-only status endpoint.
3. **Missing `Host` / `Origin` checks (Verified Source Fact):** `handleRequest()` (`src/daemon.js:2493`) does not validate `Host` or `Origin` headers, leaving localhost endpoints exposed to DNS rebinding or cross-origin browser requests. **Fix:** Reject any request with an `Origin` header or a `Host` header not matching `127.0.0.1:<port>` or `localhost:<port>` (`403 Forbidden`).
4. **Startup state mutation (`recoverRunningTasks`) (Verified Source Fact):** `start()` (`src/daemon.js:2820–2821`) calls `recoverBridgeHeartbeat()` and `recoverRunningTasks()`, which can move/modify files under `state/tasks/running`. **Fix:** In `readOnly` mode, skip `recoverRunningTasks()` and `fillSlots()` completely.
5. **Silent auth failure in `agentloop_status` (Verified Source Fact):** `src/tools.js:169` treats any non-`200` status as `statusSnapshot(null)` (`daemonAlive: false`), masking `401`/`403` errors. **Fix:** Return `toolFailure(...)` when `/api/state` returns `401` or `403`.

### Hardening Controls Summary
- **Fail-closed read-only mode:** `readOnly` defaults to `true` even if `config.json` is missing or omits the key.
- **HTTP route allowlist:** When `readOnly` is `true`, only `GET /api/state` is permitted; all other routes (`GET /api/bridge`, `GET /api/log/*`, `POST /api/dispatch`, `POST /api/loop`, `POST /api/bridge/start`, `POST /api/bridge/stop`, `POST /api/cancel`, `POST /api/message`, `POST /api/answer`, and unknown paths) return `403 Forbidden` before body parsing.
- **Authentication strategy:** `Authorization: Bearer <token>` validated with `crypto.timingSafeEqual()` on `/api/*`. Token is read from `process.env.AGENTLOOP_API_TOKEN` (ephemeral per-session) or generated in-memory/file (`state/daemon-token`, `0o600`) if unset; **never** returned by any HTTP endpoint and **never** accepted in `?key=` query parameters.
- **Windows 11 Home limitation (Explicit Assumption/Constraint):** Because Windows 11 Home lacks Windows Sandbox and Hyper-V `vmms` (TASK-04), same-user processes on the host can still read files/env belonging to that same OS user. The Bearer token + `Origin`/`Host` checks block unauthenticated local HTTP callers, browser CSRF, and accidental mutations, while `readOnly` mode prevents `daemon.js` from executing any task or spawning any engine even if reached.

---

## 4. Third-Party Services Baseline (from TASK-06)

- **Approved providers baseline:** OpenAI (`codex`), Anthropic (`claude`), Cloudflare (`cloudflared`), and GitHub (CI / repo hosting). No other external provider is present or permitted.
- **Stage-by-stage necessity:**
  - *Stage 1–4 (Patch, Unit Tests, `stdio` MCP, Read-only Functional Test):* **None** of OpenAI, Anthropic, or Cloudflare are needed or enabled. GitHub is used only for the initial `git clone` of AgentLoop (and Governance report pushes).
  - *Optional `bridge.js` / `cloudflared` / `codex` / `claude`:* Explicitly **disabled / uninstalled** throughout all stages of the read-only test.

---

## 5. Implementation Sequence (Independent Tasks)

### Task 7.1 — Source Patch in Isolated Clone
- **Scope:** Apply the minimal fail-closed hardening patch inside `C:\PROJECT\agentloop-test\AgentLoop` (after cloning).
- **Files affected:** `config.json`, `src/store.js`, `src/daemon.js`, `src/tools.js`.
- **Risks:** Breaking existing upstream unit tests that expect `readOnly: false` behavior when `config.json` is absent. (*Mitigation:* Test harness can pass explicit `readOnly: false` in test-only configs, or run security gate tests against the default `readOnly: true`.)
- **Acceptance criteria:** `git diff` is minimal and localized; `readOnly` defaults to `true`; `GET /api/bridge` and all `POST` routes return `403`; unauthenticated `GET /api/state` returns `401`.
- **Rollback:** `git -C C:\PROJECT\agentloop-test\AgentLoop checkout -- .`
- **Owner approval required:** **Yes** (cloning and editing in `C:\PROJECT\agentloop-test`).

### Task 7.2 — Unit Tests for Security Gates
- **Scope:** Add/run Node.js automated tests verifying `401` (no/bad token), `403` (mutation routes, `/api/bridge`, `Origin` header, bad `Host`), fail-closed default when `config.json` omits `readOnly`, `fillSlots()` suppression, and `tools.js` filtering to `agentloop_status`.
- **Files affected:** `test/security.test.js` (new test file in isolated clone).
- **Risks:** Existing upstream tests may need `readOnly: false` fixture if tested alongside.
- **Acceptance criteria:** All security gate assertions pass under `node test/security.test.js`.
- **Rollback:** Delete `test/security.test.js`.
- **Owner approval required:** **Yes** (executing `node` tests).

### Task 7.3 — MCP `stdio` Integration Smoke Test (CLI/Local)
- **Scope:** Start hardened `node src\daemon.js` temporarily with an ephemeral `AGENTLOOP_API_TOKEN` and test `src/mcp-server.js` over `stdio` via piped JSON-RPC (`initialize`, `tools/list`, `tools/call` for `agentloop_status` and rejected `dispatch_task`).
- **Files affected:** None (runtime test only).
- **Risks:** Token mismatch if env var is not inherited; port `5757` conflict.
- **Acceptance criteria:** `tools/list` returns only `agentloop_status`; `agentloop_status` returns `daemonAlive: true`; `dispatch_task` returns `isError: true`.
- **Rollback:** Stop `daemon.js` (`Ctrl+C`).
- **Owner approval required:** **Yes** (starting `daemon.js` and `mcp-server.js`).

### Task 7.4 — Antigravity Desktop Connection
- **Scope:** Register `node C:\PROJECT\agentloop-test\AgentLoop\src\mcp-server.js` in Antigravity Desktop (**Customizations -> MCP Servers**) with `AGENTLOOP_API_TOKEN`.
- **Files affected:** Antigravity Desktop MCP configuration only.
- **Risks:** Antigravity Desktop `stdio` config may not support passing custom env vars on Windows (unresolved question from TASK-05).
- **Acceptance criteria:** Antigravity Desktop connects and displays only `agentloop_status` (1 tool).
- **Rollback:** Remove the MCP server entry from Antigravity Desktop.
- **Owner approval required:** **Yes**.

### Task 7.5 — Read-Only Functional Test
- **Scope:** From Antigravity Desktop chat, invoke `agentloop_status` once while hardened `daemon.js` is running.
- **Files affected:** None.
- **Risks:** Daemon left running after test.
- **Acceptance criteria:** Chat receives `daemonAlive: true` and zeroed counts; `daemon.js` is stopped immediately after.
- **Rollback:** Stop `daemon.js` (`Ctrl+C`) and remove MCP entry.
- **Owner approval required:** **Yes**.

### Task 7.6 — Runtime Network Observation
- **Scope:** Execute the Windows 11 Home network verification procedure (Section 6) before, during, and after Task 7.5.
- **Files affected:** None (read-only OS inspection).
- **Risks:** Transient background OS traffic unrelated to Node.js.
- **Acceptance criteria:** Only `127.0.0.1:5757` listening; zero outbound TCP connections from `node.exe`; zero new DNS entries from AgentLoop.
- **Rollback:** N/A (read-only).
- **Owner approval required:** **Yes**.

### Task 7.7 — Final Security Review
- **Scope:** Review test outputs, `git diff` in `AgentLoop`, and network observation logs; record results in Governance.
- **Files affected:** New Governance report (when executed).
- **Risks:** Incomplete evidence if logs are not captured.
- **Acceptance criteria:** All security gates and network checks verified and documented.
- **Rollback:** Remove `C:\PROJECT\agentloop-test` if no longer needed (leaving `C:\PROJECT\Governance` intact).
- **Owner approval required:** **Yes**.

---

## 6. Runtime Network Verification Method (Windows 11 Home — Not Executed)

1. **Listening ports & owning processes (before & during test):**
   ```powershell
   Get-NetTCPConnection -State Listen | Select-Object LocalAddress, LocalPort, OwningProcess, @{N='Process';E={(Get-Process -Id $_.OwningProcess -EA SilentlyContinue).ProcessName}} | Sort-Object LocalPort
   ```
   *Expected:* Only `127.0.0.1:5757` owned by `node` (and **no** listener on `5758` or `0.0.0.0`).
2. **Outbound / active TCP connections for `node.exe` PIDs:**
   ```powershell
   $pids = (Get-Process node -EA SilentlyContinue).Id
   Get-NetTCPConnection | Where-Object { $pids -contains $_.OwningProcess -and $_.State -ne 'Listen' } | Select-Object LocalAddress, LocalPort, RemoteAddress, RemotePort, State, OwningProcess
   ```
   *Expected:* Only loopback `127.0.0.1` connections between `mcp-server.js` and `daemon.js`; zero external `RemoteAddress` IPs.
3. **Observable DNS cache delta:**
   Snapshot `Get-DnsClientCache | Select-Object Entry, Name, Data` immediately before starting `daemon.js` and immediately after Task 7.5, and diff the results. *(Note: `Get-DnsClientCache` observes Windows DNS Client cache entries only; it is sufficient to detect standard Node.js/OS hostname lookups on Windows 11 Home without third-party packet sniffers.)*

---

## 7. Final Decision

- **Recommended architecture:** Hardened `src/daemon.js` (`127.0.0.1:5757`, `readOnly: true` default, Bearer token + `Host`/`Origin` validation, `fillSlots()`/`recoverRunningTasks()` disabled) + `src/mcp-server.js` (`stdio`) + `src/tools.js` filtered to `agentloop_status` only, with `bridge.js` (`5758`) and external CLIs disabled.
- **Implementation order:** `7.1 Source patch -> 7.2 Security unit tests -> 7.3 Local stdio smoke test -> 7.4 Antigravity Desktop registration -> 7.5 Functional test -> 7.6 Network observation -> 7.7 Final security review`.
- **Remaining risks:** Same-OS-user processes on `Windows 11 Home` share user-level filesystem/environment access (OS limitation, mitigated by short-lived test execution and `readOnly: true` preventing any task execution).
- **Actions requiring Owner approval:** Cloning `AgentLoop` into `C:\PROJECT\agentloop-test\AgentLoop`, applying the hardening patch, running `node` tests and `daemon.js`, registering `src/mcp-server.js` in Antigravity Desktop, and running the network observation commands.
- **Readiness:** **Ready for implementation** once the Owner approves starting Task 7.1.
