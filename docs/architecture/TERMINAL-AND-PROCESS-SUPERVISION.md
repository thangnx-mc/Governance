# Governance — Terminal & Process Supervision

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `9. Execution Gateway`, `10. Terminal & Process Supervision`

---

## 1. Execution & Supervision Architecture

All command and shell executions (CMD, PowerShell, build/test runners, CLI-based agents) flow through **Execution Gateway (`9`) → Terminal & Process Supervision (`10`)**:
1. **Policy & Allowlist Check:** Execution Gateway validates the requested command profile / executable, arguments, working directory (must be inside the session's confined project root or assigned Git worktree), and timeout against Permission Engine (`16`).
2. **Process Creation & Job Object Assignment:** Supervisor spawns the child process suspended or immediately assigns it to a dedicated **Windows Job Object** configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
3. **ConPTY / Pipe Multiplexing:** Captures `stdout` and `stderr` asynchronously (with ANSI/UTF-8 support for interactive terminal panels and clean plain-text logs for evidence), tagging every chunk with `sessionId`, `processId`, `stream`, and `timestampUtc`.
4. **Timeout & Cancellation:** Enforces `maxDurationMs` (default bounded per profile). On timeout or user/Orchestrator cancel, Supervisor terminates the entire Job Object process tree and records `TIMED_OUT` or `CANCELLED`.
5. **Cleanup Guarantee:** Closing Governance or ending a session closes Job Object handles, guaranteeing zero orphan `cmd.exe`, `powershell.exe`, `node.exe`, or `dotnet.exe` processes.

---

## 2. Process Telemetry Contract

Every supervised execution emits and persists:
- `executionId`, `correlationId`, `sessionId`, `role`
- `shell` (`cmd` | `powershell` | `direct_process`), `command`, `args`, `workingDirectory`
- `pid`, `status` (`QUEUED` | `RUNNING` | `EXITED` | `TIMED_OUT` | `CANCELLED` | `SPAWN_FAILED`)
- `startedAtUtc`, `endedAtUtc`, `durationMs`, `exitCode`
- `stdoutBytes`, `stderrBytes`, `truncated` (bounded scrollback/evidence capture)

---

## 3. Hard Safety Invariants

- **No Unrestricted Remote Shell:** Neither MCP Mode A nor Mode B may pass arbitrary unvalidated shell strings directly to `cmd /c` or `powershell -Command` without an approved command profile or explicit Owner approval.
- **No Secret Environment Leakage:** Child processes receive a sanitized environment allowlist; Governance API keys, OAuth signing secrets, and DPAPI tokens are stripped.
