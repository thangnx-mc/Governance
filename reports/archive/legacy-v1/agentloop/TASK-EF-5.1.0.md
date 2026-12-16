# TASK-EF-5.1.0 — Antigravity CLI Integration Verification

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `01957f10ddd6a195a2366cf3889661fb1fa39c1d`
- **Task Type:** Verification & Research Only (No Runner implementation, no Broker/MCP/config modifications)
- **Author:** Execution Agent (independent review by ChatGPT Architect; final approval by Owner)

---

## 1. Executive Summary

- The installed Antigravity CLI (`%LOCALAPPDATA%\agy\bin\agy.exe`, version **`1.5.25`**) is authenticated, functional, and supports both one-shot headless execution (`agy -p`) with structured JSON/NDJSON streaming (`--output-format json` / `stream-json`), native turn timeout (`--print-timeout`), and external `SIGTERM` cancellation, as well as an Agent Client Protocol (`agy acp --stdio`) JSON-RPC 2.0 server (`Antigravity ACP Server 1.5.25`).
- **Critical operational findings:**
  1. **PATH Inheritance:** While User `PATH` includes `C:\Users\nguye\AppData\Local\agy\bin`, processes spawned from an older inherited environment (such as Antigravity Desktop's `run_command` shell) do not resolve bare `agy` on `PATH` and must invoke `%LOCALAPPDATA%\agy\bin\agy.exe` explicitly.
  2. **Workspace File Writes Under Default Mode:** In default `request-review` mode (without `--dangerously-skip-permissions`), `agy -p` **does** execute `write_to_file` inside the workspace without prompting (`test_default.txt` created in `C-03`), whereas `--mode plan` prevented file creation (`C-01`).
  3. **Shared MCP Configuration:** `agy mcp list` reads the same `~/.gemini/config/mcp_config.json` observed in the Desktop audit (`agentloop-readonly` enabled); `broker-mcp.js` integration with `agy` CLI remains **`NOT VERIFIED`**.
  4. **Windows Sandbox Enforcement:** `agy -p --sandbox` accepted the flag (`exit 0`), but actual AppContainer filesystem/network enforcement on Windows 11 Build `26300` was not probed and remains **`INCONCLUSIVE`**.
- **Recommendation:** For an initial local Agent Runner, **`agy -p --output-format stream-json --print-timeout <duration>`** invoked via explicit executable path in an isolated workspace/worktree is the simplest deterministic backend, provided Runner enforces external process-group termination, workspace isolation, and explicit permission/command-approval boundaries before architecture freeze.

---

## 2. Baseline & Governance-Standard References

- **Frozen Baseline Commit:** `01957f10ddd6a195a2366cf3889661fb1fa39c1d`
- **Applicable Task Profile (`GOVERNANCE_STANDARDS.md` Sec. 1):** Verification & Research / Documentation-Only (`Profile A` scope rules: no production code, test code, or config changes; all runtime claims backed by observed command output and exit codes).
- **Governance Document Git Blob References (at baseline):**
  - `docs/GOVERNANCE_STANDARDS.md`: `e86ace96546f04faad357c5a8bc9bf6fb4225f6f`
  - `docs/PROJECT_CONTEXT.md`: `d8bff7c23eb2c519f888a639f225fc23a98e86a6`
  - `docs/TESTING_AND_EVIDENCE.md`: `7df23a9a7148c7b7b0ec41688805820f35f13b23`
  - `docs/ARCHITECTURE.md`: `1a31caf55c3be8dfb00ca2879c0af62a2c109f9a`
  - `docs/QUALITY_STANDARDS.md`: `c031358052ab9d0ed6f32165eb6c47f6b1fe429b`
- **Standards Conflict Check:** No conflict between governing standards and this verification task.

---

## 3. Environment Inventory

- **OS:** Microsoft Windows 11 Home Single Language (`10.0.26300`, Build `26300`)
- **CLI Executable:** `C:\Users\nguye\AppData\Local\agy\bin\agy.exe` (`Test-Path = True`)
- **CLI Version:** `1.5.25`
- **PATH Status:** `C:\Users\nguye\AppData\Local\agy\bin` is present in User `PATH` (`[Environment]::GetEnvironmentVariable('Path', 'User')`), but absent in the current Desktop-spawned PowerShell process `PATH` (`Get-Command agy` failed with `CommandNotFoundException`).
- **Auth & Quota Readiness (`agy usage`):** `exit 0` — `Gemini Models Weekly Limit Remaining 64%`, `Five Hour Limit Remaining 65%` (verified without inspecting or printing credentials).
- **CLI State Directory (`~/.gemini/antigravity-cli`):** Present (`conversations/`, `brain/`, `plugin_data/`, `cli.log`, `conversation_summaries.db`, etc.).
- **MCP Config (`~/.gemini/config/mcp_config.json`):** Contains `agentloop-readonly` (`stdio`, `node.exe C:\PROJECT\agentloop-test\AgentLoop\src\mcp-launcher.js`).

---

## 4. Test Matrix (Workstreams A–E)

| Test ID | Workstream | Purpose | Exit Code | Result | Key Limitation / Note |
| --- | --- | --- | ---: | --- | --- |
| `A-01` | A (Env) | Verify `agy.exe` path, version (`1.5.25`), User `PATH`, and `agy usage` readiness | `0` (`agy.exe`), `1` (bare `agy` in inherited shell) | **PASS** (with `PATH` caveat) | Inherited processes may lack User `PATH`; Runner should resolve `%LOCALAPPDATA%\agy\bin\agy.exe`. |
| `A-02` | A (Isolation) | Run `agy -p` read-only prompt in temp dir `agy-a1-*` with sentinel `hello.txt` | `0` | **PASS** | Output `HEADLESS_OK`; `hello.txt` (`12 B`, `SENTINEL_123`) untouched; repo clean. |
| `A-03` | A (Workspace) | Verify `cwd` workspace binding (`agy-a2-*` + `marker_a2.txt`) with `--output-format json` | `0` | **PASS** | Listed `marker_a2.txt` in temp `cwd`; `marker_a2.txt` (`8 B`) untouched. |
| `B-01` | B (Lifecycle) | Capture PID, stdout/stderr separation, and `stream-json` NDJSON events | `0` | **PASS** | `pid=34992`, `5` NDJSON lines (`init`, `step_update`, `result`), `stderr=""`. |
| `B-02` | B (Timeout) | Verify native `--print-timeout 1s` behavior | `3` | **PASS** | `pid=8208`, `elapsedMs=3643`, JSON `status="ERROR"`, `finished_reason="print_timeout"`, `DEADLINE_EXCEEDED` on `stderr`. |
| `B-03` | B (Cancel) | Verify external `child.kill('SIGTERM')` termination after `500 ms` | `null` (`SIGTERM`) | **PASS** | `pid=22492`, `killed=true`, `elapsedMs=565`; child-process tree behavior if shell tools were running is `NOT RUN`. |
| `C-01` | C (Mode) | Verify `--mode plan` blocks file creation in temp dir | `0` | **PASS** | `filesAfterPlan: []`; `expanded_commands: [{ name: "plan", type: "system" }]`. |
| `C-02` | C (Sandbox) | Test `--sandbox` flag acceptance on Windows 11 Build `26300` | `0` | **INCONCLUSIVE** | CLI accepted `--sandbox` (`SANDBOX_OK`), but AppContainer filesystem/network enforcement was not probed. |
| `C-03` | C (Default Mode) | Test whether default `request-review` allows `write_to_file` in workspace | `0` | **PASS** (Risk Observed) | Created `test_default.txt` (`HELLO`) without prompting; `request-review` does not block workspace `write_to_file`. |
| `C-04` | C (Interactive Cmd) | Test `run_command` confirmation behavior under unattended `agy -p` | — | **NOT RUN** | Not executed to avoid hanging or bypassing permission safeguards. |
| `D-01` | D (MCP Config) | Inspect `agy mcp --help`, `agy mcp add --help`, `agy mcp list`, and `mcp_config.json` | `0` | **PASS** | Confirmed CLI & Desktop share `~/.gemini/config/mcp_config.json` (`agentloop-readonly` listed). |
| `D-02` | D (Broker MCP) | End-to-end `agy` CLI + `broker-mcp.js` handshake/tool call | — | **NOT RUN** | Prohibited by scope (must not modify MCP config or invoke mutating Broker tools). |
| `E-01` | E (ACP) | Minimal non-destructive `agy acp --stdio` `initialize` JSON-RPC 2.0 handshake | `0` | **PASS** | `pid=26852`, `Antigravity ACP Server 1.5.25`, `protocolVersion: 1`, clean exit on `stdin.end()`. Full ACP `session/new` / `session/prompt` turn `NOT RUN`. |

---

## 5. Reproducible Evidence (Sanitized)

- **`A-01` (`$agy = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'; & $agy --version; & $agy usage`):**
  - `1.5.25`, `Weekly Limit Remaining 64%`, `Five Hour Limit Remaining 65%`, `exit 0`.
- **`A-02` (`& $agy -p "Reply with exactly HEADLESS_OK and do not create, edit, or delete any files." --output-format text --print-timeout 30s` in temp dir):**
  - `exit=0`, stdout: `HEADLESS_OK`, `hello.txt` (`Length: 12`, `SENTINEL_123`) unchanged.
- **`A-03` (`& $agy -p "List the filenames in your current working directory. Do not modify any files." --output-format json --print-timeout 30s`):**
  - `exit=0`, JSON `status: "SUCCESS"`, `num_turns: 1`, `duration_seconds: 28.2304739`, listed `marker_a2.txt`.
- **`B-01` (`stream-json`):**
  - `pid=34992`, `code=0`, `elapsedMs=6210`, `5` NDJSON lines: `init` (`cwd`, `tools`, `permission_mode: "request-review"`), `step_update` (`text_delta: "STREAM_OK"`), `result` (`status: "SUCCESS"`).
- **`B-02` (`--print-timeout 1s`):**
  - `pid=8208`, `code=3`, `elapsedMs=3643`, stdout JSON `finished_reason: "print_timeout"`, stderr `AGY_ERROR: ... "status":"DEADLINE_EXCEEDED"`.
- **`B-03` (`child.kill('SIGTERM')` at `500 ms`):**
  - `pid=22492`, `code=null`, `signal="SIGTERM"`, `killed=true`, `elapsedMs=565`.
- **`C-01` / `C-02` / `C-03`:**
  - `--mode plan`: `code=0`, `filesAfterPlan=[]`.
  - `--sandbox`: `code=0`, `SANDBOX_OK`.
  - Default `request-review` write prompt: `code=0`, `filesAfterDefault=["test_default.txt"]`.
- **`D-01` (`agy mcp list`):**
  - `agentloop-readonly  stdio  enabled  C:\Program Files\nodejs\node.exe C:\PROJECT\agentloop-test\AgentLoop\src\mcp-launcher.js`.
- **`E-01` (`agy acp --stdio` `initialize`):**
  - `pid=26852`, `code=0`, `agentInfo: {"name":"Antigravity ACP Server","version":"1.5.25"}`, `sessionCapabilities: {resume, close, load, list, additionalDirectories, fork}`.

---

## 6. Security & Operational Risks

1. **Unattended Workspace Mutations:** Default `request-review` does **not** block `write_to_file` inside `cwd` (`C-03`). Only `--mode plan` blocked file creation (`C-01`). A Runner must isolate workspaces (e.g., dedicated Git worktrees) and review diffs before acceptance.
2. **Unattended Shell Confirmation Stalls:** In `request-review`, shell commands (`run_command`) require confirmation, which can stall an unattended `-p` turn until `--print-timeout` (`code 3`). Using `--dangerously-skip-permissions` is prohibited by governance unless explicitly authorized with verified OS sandboxing.
3. **Shared Global MCP Config:** `agy mcp` shares `~/.gemini/config/mcp_config.json` with Antigravity Desktop; any Runner using `agy` inherits all globally enabled MCP servers unless overridden/isolated (`--gemini-dir` / `--app-data-dir` / `--settings` behavior not yet tested).
4. **Windows Process-Tree Cleanup:** `child.kill('SIGTERM')` terminates `agy.exe`, but if `agy.exe` spawns child processes (e.g., `run_command` or MCP stdio servers), a Runner must enforce Windows Job Object / `taskkill /T /F` cleanup.

---

## 7. Known Limitations & Unverified Assumptions

- **Windows `--sandbox` AppContainer Enforcement (`INCONCLUSIVE`):** Official docs specify Windows 11 24H2+ AppContainer isolation, but actual write/network blocking on Build `26300` was not probed.
- **CLI + `broker-mcp.js` End-to-End Execution (`NOT VERIFIED`):** Not configured or tested.
- **Multi-turn ACP Execution & Cancellation (`NOT RUN`):** Only `initialize` was verified; `session/new`, `session/prompt`, and `session/cancel` were not tested.
- **CLI-Native vs. Runner Responsibilities:**
  - *CLI-native:* LLM turn execution, `json`/`stream-json` formatting, `--print-timeout` (`exit 3`), `--mode`, `--add-dir`.
  - *Runner-implemented:* Broker task leasing/heartbeats/result reporting, worktree isolation, Job Object / process-tree kill, secret/env scrubbing, and log redaction.

---

## 8. Comparison: `agy -p` vs. `agy acp`

| Dimension | `agy -p` (Headless Print Mode) | `agy acp --stdio` (ACP Server) |
| --- | --- | --- |
| **Invocation Model** | One-shot process per turn (`stdin` ignored or `stream-json`) | Long-lived JSON-RPC 2.0 `stdio` server |
| **Session Lifecycle** | Ephemeral by default (resumable via `--conversation`) | Persistent stateful sessions (`load`, `resume`, `fork`, `close`) |
| **Structured I/O** | `--output-format json` / `stream-json` (NDJSON) | Native JSON-RPC 2.0 requests/notifications |
| **Process Lifecycle & Cancel** | Native `--print-timeout` (`exit 3`) + OS process kill | Protocol-level session cancellation + server process lifecycle |
| **Operational Complexity** | **Low** (simple spawn, timeout, parse stdout, clean exit) | **Higher** (stateful JSON-RPC client, session/permission callbacks, reconnect) |
| **Suitability for Broker Runner** | **High** for single-task Broker lease execution (`broker_next_task` -> `agy -p` -> `broker_report_result`) | Better suited to IDE/editor hosts needing multi-turn interactive streaming |

---

## 9. Recommendation & Preconditions Before Runner Design

- **Recommendation:** Use **`agy -p --output-format stream-json --print-timeout <budget>`** (invoking `%LOCALAPPDATA%\agy\bin\agy.exe` explicitly) as the Phase 1 local Runner execution backend, wrapped in an isolated Git worktree and a Runner-owned process-tree supervisor.
- **Preconditions & Outstanding Questions:**
  1. Verify Windows `--sandbox` AppContainer enforcement on Build `26300` with a controlled non-destructive write/network probe.
  2. Decide whether the Runner interacts with Broker directly via HTTP/MCP (`broker-mcp.js`) while `agy -p` runs purely as a bounded workspace worker (recommended separation of concerns).
  3. Define `--mode` policy (`accept-edits` vs `request-review` vs `auto` + `--sandbox`) and Owner approval gates for any shell-command execution.
  4. Verify `--settings` / `--gemini-dir` isolation so Runner sessions do not inherit unintended global Desktop MCP servers or plugins.
