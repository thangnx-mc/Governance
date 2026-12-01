# TASK 04 — Windows Isolation & AgentLoop Security Assessment

## 1. Executive Summary

This assessment evaluates five isolation strategies (Options A–E) for testing `Antigravity Desktop -> MCP -> AgentLoop -> status response` on the current Windows host (`Microsoft Windows 11 Home Single Language`, Build `26300`).

**Key conclusion:** On this host, **Windows Sandbox and Hyper-V VM Management (`vmms`) are not available** because the OS is Windows 11 Home Single Language. Consequently, no built-in, zero-install Windows isolation boundary can prevent unrelated same-host processes from reaching AgentLoop's unauthenticated `127.0.0.1:5757` HTTP API while unmodified `src/daemon.js` is running.

- **If strict OS-level isolation from all unrelated local processes is mandatory**, runtime testing should be **postponed** until either an isolated VM/container is approved or `src/daemon.js` is patched to enforce authentication / disable mutation routes.
- **If the Owner accepts the residual same-host loopback risk for a brief, supervised manual test**, **Option A** (a minimal `stdio` MCP wrapper exposing only `agentloop_status`) provides the smallest practical boundary at the MCP layer, reinforced by keeping `bridge.js` stopped (`5758` closed) and keeping `codex`/`claude`/`agy` uninstalled so `spawnEngine()` cannot execute any agent.

No software was installed, no system configuration was changed, no service or agent was executed, and no existing source code was modified.

---

## 2. Environment Assessment

Read-only inspection of the local host and Governance repository established the following facts:

- **Operating System:** `Microsoft Windows 11 Home Single Language`, Version `10.0.26300` (`DisplayVersion: 26H2`, `UBR: 9974`, `64-bit`, `EditionID: CoreSingleLanguage`).
- **Windows Sandbox:** **Not available** (`C:\Windows\System32\WindowsSandbox.exe` does not exist; Windows Sandbox requires Windows 10/11 Pro, Enterprise, or Education).
- **Hyper-V:** `HvHost` service exists (`Running`, `Manual`), but `vmms` (Hyper-V Virtual Machine Management Service) is **absent**, consistent with Windows Home edition lacking full Hyper-V VM management.
- **Windows Defender Firewall:** Enabled (`True`) on all three profiles (`Domain`, `Private`, `Public`).
- **Installed Runtimes / Agent CLIs (from TASK 01):** `git` (`2.54.0.windows.1`) and `node` (`v24.16.0`) are installed; `codex`, `claude`, and `agy` are **not** found on `PATH`.
- **Governance Repository State:** Clean `main` branch (`## main...origin/main`) containing `README.md` and `reports/agentloop/TASK-03.md` (`TASK-01.md` and `TASK-02.md` do not exist as files in the repository).

---

## 3. Threat Model

Based on verified source inspection of `aiedwardyi/AgentLoop` (`src/daemon.js`, `src/tools.js`, `bridge.js`, `src/mcp-server.js`):

| Threat Scenario | Root Cause in AgentLoop | Mitigation Coverage by Option |
| :--- | :--- | :--- |
| **1. Antigravity invokes an unintended mutation tool** (`dispatch_task`, `start_loop`, `send_message`) | `src/tools.js` (lines 98–152) exports all 4 tools unconditionally; `readOnlyHint` is advisory only. | **Option A & E** remove mutation tools from the MCP surface. **Option B & C** do not remove MCP tools. |
| **2. Another local process directly calls AgentLoop's HTTP API** (`POST /api/dispatch`, `POST /api/loop`, `GET /api/bridge`) | `src/daemon.js` (lines 2495–2554, 2835) binds `127.0.0.1:5757` with **no** authentication. | **Only Option D** (VM/Sandbox, unavailable natively on Home) or **Option E with daemon modification/isolation** blocks same-host loopback access. |
| **3. Another Windows user accesses the daemon** | Windows loopback (`127.0.0.1`) is shared across standard local user sessions unless blocked by WFP/AppContainer. | **Option D** (VM) isolates the stack; **Option C** (separate user) protects NTFS files (`state/`) but **not** `127.0.0.1:5757` TCP connections. |
| **4. An exposed MCP token is reused** | `GET /api/bridge` (`src/daemon.js` line 2507) returns plaintext `token` without auth; `bridge.js` accepts `?key=<token>`. | **Option A** (stdio, `bridge.js` stopped) never generates `state/mcp-token`. |
| **5. The MCP wrapper is compromised or misconfigured** | A misconfigured wrapper could forward `POST` calls or expose extra tools. | Minimized in **Option A** via a ~60-line read-only script with only `GET /api/state`; absent `codex`/`claude` prevents `spawnEngine()` execution. |
| **6. AgentLoop is stopped unexpectedly or left running after a test** | Unattended `daemon.js` leaves `127.0.0.1:5757` open to local processes. | Mitigated operationally by short-lived manual execution and immediate `Ctrl+C` shutdown + port check. |

---

## 4. Isolation Options Comparison

### Option A — Minimal `stdio` MCP Wrapper (Exposing Only `agentloop_status`)
1. **Security boundary:** Process/IPC boundary between Antigravity Desktop and a minimal Node.js `stdio` script that implements only `agentloop_status` -> `GET http://127.0.0.1:5757/api/state`.
2. **Protects against:** Antigravity Desktop calling `dispatch_task`, `start_loop`, or `send_message` via MCP; creation or exposure of `state/mcp-token` (`bridge.js` remains stopped).
3. **Does not protect against:** Any local process (or an agent executing local shell/HTTP commands) calling `http://127.0.0.1:5757` directly (`POST /api/dispatch`, `POST /api/loop`, `GET /api/bridge`).
4. **Required software/config:** Standalone ~60-line Node.js script (uses existing `Node.js v24.16.0`, zero dependencies) + MCP entry in Antigravity Desktop.
5. **Antigravity Desktop compatibility:** High (documented `stdio` MCP transport in `https://antigravity.google/docs/mcp.md`).
6. **Complexity & maintenance:** Very low.
7. **Rollback & recovery:** Stop `daemon.js`, remove MCP entry from Antigravity Desktop, delete test folder.

### Option B — Windows Firewall Restrictions
1. **Security boundary:** Windows Filtering Platform (WFP) packet filtering.
2. **Protects against:** External network traffic reaching local ports (already blocked because `daemon.js` and `bridge.js` bind to `127.0.0.1`).
3. **Does not protect against:** **Local process isolation.** Per Microsoft documentation, Windows Defender Firewall does not block `127.0.0.1` loopback traffic by default. Custom loopback rules (`wf.msc` / `New-NetFirewallRule`) filter by program path/IP/port—not per-session capability—cannot distinguish a trusted `node.exe` process from an untrusted `node.exe` script, require Administrator privileges, and do not protect `state/` files on disk.
4. **Required software/config:** Elevated firewall rule authoring (`wf.msc` / PowerShell Admin).
5. **Antigravity Desktop compatibility:** Indirect; does not restrict MCP tools.
6. **Complexity & maintenance:** Medium-high and brittle on Windows.
7. **Rollback & recovery:** Remove custom firewall rules.

### Option C — Separate Windows User Account
1. **Security boundary:** Windows NTFS ACLs and process/session security tokens.
2. **Protects against:** Cross-user file reads (e.g., `state/mcp-token` if ACL-restricted) and cross-user process memory/UI injection.
3. **Does not protect against:** **Cross-user `127.0.0.1` TCP connections.** On Windows, unprivileged Win32 desktop processes under different standard user accounts share the local TCP/IP loopback stack and can still connect to `127.0.0.1:5757` unless AppContainer/WFP isolation is applied. Also does not restrict MCP tools.
4. **Required software/config:** Administrator privileges to create/manage a local user account; cross-user `stdio` spawning from Antigravity Desktop is awkward.
5. **Antigravity Desktop compatibility:** Poor for `stdio` MCP across user boundaries.
6. **Complexity & maintenance:** High.
7. **Rollback & recovery:** Remove temporary user account and ACLs.

### Option D — Windows Sandbox or Virtual Machine
1. **Security boundary:** Hypervisor-isolated kernel, filesystem, process table, and network stack (`127.0.0.1` inside VM is isolated from host `127.0.0.1`).
2. **Protects against:** Host processes reaching AgentLoop's `127.0.0.1:5757` API; AgentLoop accessing host files (`C:\PROJECT\Governance`).
3. **Does not protect against / Host blocker:** **Unavailable natively on this machine** (`Windows 11 Home Single Language` lacks `WindowsSandbox.exe` and Hyper-V `vmms`). Even with a third-party VM, Antigravity Desktop on the host cannot directly use `stdio` inside the guest without a cross-boundary bridge.
4. **Required software/config:** Upgrading Windows to Pro/Enterprise or installing third-party virtualization (prohibited under current rules).
5. **Antigravity Desktop compatibility:** Low without an authenticated cross-VM bridge.
6. **Complexity & maintenance:** High.
7. **Rollback & recovery:** Destroy/revert VM snapshot.

### Option E — Hardened Local Wrapper or API Redesign
1. **Security boundary:** Authenticated read-only service or modified daemon that removes/gates mutation routes.
2. **Protects against:** Unintended mutations at the wrapper/API layer—**only if** the original unauthenticated `127.0.0.1:5757` daemon is either patched or isolated so it cannot be called directly.
3. **Does not protect against:** If unmodified `daemon.js` still listens on `127.0.0.1:5757`, local processes can bypass the hardened wrapper completely.
4. **Required software/config:** Either a new authenticated wrapper + isolating `daemon.js` (blocked on Windows Home without VM), or patching `src/daemon.js` (diverges from upstream AgentLoop).
5. **Antigravity Desktop compatibility:** High if exposed as `stdio` MCP.
6. **Complexity & maintenance:** Medium to high.
7. **Rollback & recovery:** Revert wrapper/patches and stop service.

---

## 5. Security Limitations

1. **No native OS container/VM isolation on Windows 11 Home:** Without Windows Sandbox or Hyper-V `vmms`, same-host processes share the loopback interface (`127.0.0.1`).
2. **Unauthenticated `127.0.0.1:5757` in upstream AgentLoop:** `src/daemon.js` has no token check, origin check, or read-only mode.
3. **Hiding MCP tools != API security:** Even when `dispatch_task`, `start_loop`, and `send_message` are omitted from MCP (`Option A`), `POST /api/dispatch` and `POST /api/loop` remain reachable on `127.0.0.1:5757` by any local process.
4. **Mitigating factor on this host:** Because `codex`, `claude`, and `agy` are not installed, `spawnEngine()` (`src/daemon.js` lines 121–125) fails immediately if a task or loop is ever queued, preventing actual agent execution—though `store.enqueueTask()` / `seedLoopFiles()` could still write state files if `POST /api/dispatch` or `POST /api/loop` were called locally.

---

## 6. Recommended Architecture

**Conditional Recommendation:**

- **If strict isolation from all unrelated local host processes is required before any runtime test:** **Postpone runtime testing** until a third-party VM/container is approved or `src/daemon.js` is patched to disable mutation routes.
- **If a brief, supervised manual test on a trusted single-user host is acceptable:** Use **Option A (Minimal `stdio` MCP Wrapper)** with the following strict boundaries:
  - **Where AgentLoop runs:** `C:\PROJECT\agentloop-test\AgentLoop` (`node src\daemon.js`), isolated from `C:\PROJECT\Governance`.
  - **Where the read-only MCP wrapper runs:** `C:\PROJECT\agentloop-test\readonly-mcp.js`, spawned as a `stdio` child process by Antigravity Desktop.
  - **Network interfaces & ports:** Only `127.0.0.1:5757` (AgentLoop daemon) for the duration of the test. Port `5758` (`bridge.js`) stays closed. No external tunnels.
  - **Authentication:** OS process boundary for `stdio` MCP; no `state/mcp-token` generated.
  - **Permitted operations:** `agentloop_status` -> `GET http://127.0.0.1:5757/api/state`.
  - **Technically inaccessible operations (via MCP):** `dispatch_task`, `start_loop`, and `send_message` (not implemented in `readonly-mcp.js`).
  - **Secrets protection:** `bridge.js` never started; no tokens created or stored in Antigravity config.
  - **Stop & recovery:** Terminate `node src\daemon.js` with `Ctrl+C`, verify port `5757` is closed, and remove the MCP entry from Antigravity Desktop.

---

## 7. Proposed Experiment (Not Executed; Requires Owner Approval)

1. **Preconditions:** Ports `5757` and `5758` are free; `codex`/`claude`/`agy` remain uninstalled; `C:\PROJECT\Governance` is clean and untouched.
2. **Components to create (inside `C:\PROJECT\agentloop-test` only):**
   - Clone `https://github.com/aiedwardyi/AgentLoop.git` into `C:\PROJECT\agentloop-test\AgentLoop`.
   - Create `C:\PROJECT\agentloop-test\readonly-mcp.js` implementing JSON-RPC 2.0 `stdio` with only `agentloop_status`.
3. **Test sequence:**
   1. Start `node C:\PROJECT\agentloop-test\AgentLoop\src\daemon.js` manually in a terminal.
   2. Register `readonly-mcp.js` in Antigravity Desktop (**Customizations -> MCP Servers**).
   3. Confirm only `agentloop_status` is listed.
   4. Invoke `agentloop_status` once from an Antigravity Desktop chat.
   5. Stop `daemon.js` immediately (`Ctrl+C`).
4. **Expected results:** `agentloop_status` returns `daemonAlive: true` and zeroed task counts (`pending: 0, running: 0, done: 0, failed: 0`).
5. **Failure conditions:** Daemon fails to bind `127.0.0.1:5757`, Antigravity Desktop fails `stdio` MCP handshake, or any tool other than `agentloop_status` is exposed.
6. **Cleanup & rollback:** Stop `daemon.js`, remove the `readonly-mcp.js` entry from Antigravity Desktop **Customizations -> MCP Servers**, and remove only `C:\PROJECT\agentloop-test` (never touching `C:\PROJECT\Governance`).

---

## 8. Required Owner Approvals

Before any runtime test proceeds, Owner approval is required for:
1. Accepting the residual same-host `127.0.0.1:5757` loopback exposure during the brief manual test (or choosing to postpone runtime testing).
2. Cloning `AgentLoop` into `C:\PROJECT\agentloop-test\AgentLoop`.
3. Creating `C:\PROJECT\agentloop-test\readonly-mcp.js` and registering it in Antigravity Desktop **Customizations -> MCP Servers**.
4. Running `node src\daemon.js` temporarily for the single `agentloop_status` check.

---

## 9. Unresolved Questions

1. Whether `node src\daemon.js` starts and serves `GET /api/state` cleanly on `Windows 11 Home Single Language (Build 26300)` with `Node.js v24.16.0` and no `codex`/`claude` installed.
2. Whether Antigravity Desktop's `stdio` MCP client on Windows completes `initialize` -> `notifications/initialized` -> `tools/list` -> `tools/call` cleanly with `readonly-mcp.js`.
3. Whether the Owner prefers to accept the short-lived same-host loopback risk with `codex`/`claude` absent, or postpone runtime testing until stronger isolation is available.

---

## 10. Investigation Integrity Statement

- No software, dependencies, plugins, or MCP servers were installed or updated.
- No Windows Firewall, network, user account, registry, or system configuration was modified.
- No AgentLoop service, daemon, bridge, or agent engine was executed.
- No existing source code or repository files were modified.
