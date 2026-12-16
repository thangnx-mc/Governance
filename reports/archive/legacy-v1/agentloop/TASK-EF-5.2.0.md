# TASK-EF-5.2.0 — Local Agent Runner Architecture & Security Design

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Frozen Baseline Commit:** `1e1771478ad3d86b5270d8bb474fc15d84ccf6bc`
- **Task Profile:** `Profile C — Architecture / Security Design` (**DESIGN ONLY — No implementation, no config changes, no Owner approval implied**)
- **Governing Document Blob References (at baseline):**
  - `docs/GOVERNANCE_STANDARDS.md`: `e86ace96546f04faad357c5a8bc9bf6fb4225f6f`
  - `docs/PROJECT_CONTEXT.md`: `d8bff7c23eb2c519f888a639f225fc23a98e86a6`
  - `docs/ARCHITECTURE.md`: `1a31caf55c3be8dfb00ca2879c0af62a2c109f9a`
  - `docs/TESTING_AND_EVIDENCE.md`: `7df23a9a7148c7b7b0ec41688805820f35f13b23`
  - `docs/QUALITY_STANDARDS.md`: `c031358052ab9d0ed6f32165eb6c47f6b1fe429b`

---

## 1. Executive Summary

This document proposes a local, Windows-native **Agent Runner** (`[PROPOSED]`) that bridges **Governance Broker** (`127.0.0.1:5761`) and **Antigravity CLI (`%LOCALAPPDATA%\agy\bin\agy.exe`, `1.5.25`)** without replacing Antigravity Desktop or weakening Broker centrality.

- **Primary Execution Backend:** One-shot **`agy -p --output-format stream-json --print-timeout <budget>`** invoked via explicit executable path inside an isolated **Git worktree** under a **Windows Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), rather than `agy acp --stdio` (whose multi-turn lifecycle remains `[NOT VERIFIED]`).
- **Broker Integration:** Direct loopback REST (`127.0.0.1:5761`, `worker` role `BROKER_API_TOKEN`, no `Origin` header) using existing `broker.js` endpoints (`GET /tasks/next`, `POST /tasks/:id/heartbeat`, `POST /tasks/:id/result`, `POST /tasks/:id/cancel-ack`, `GET /events`), keeping `agy` purely as a bounded workspace worker without Broker tokens or `broker-mcp.js` access.
- **Security Reality Check (`TASK-EF-5.1.0.md`):** Because default `request-review` permits workspace `write_to_file` (`C-03`), `--mode plan` blocks file creation (`C-01`), and Windows `--sandbox` AppContainer enforcement is `[INCONCLUSIVE]` (`C-02`), unattended execution cannot rely on `--sandbox` or `request-review` alone. Phase 1 Runner therefore proposes a **Restricted Execution Profile**: isolated Git worktree, `--mode accept-edits` or `request-review` (never `--dangerously-skip-permissions`), explicit Owner review/merge gate before landing changes to `main`, and **no** unattended shell execution until Windows AppContainer `--sandbox` and command-approval gates are verified.

---

## 2. Component Architecture Diagram

```text
  Owner (Browser / Owner Console 127.0.0.1:5762 [Read-Only])
     │  (inspects tasks, events, attention, Runner health)
     ▼
  Governance Broker (127.0.0.1:5761)  [AUTHORITATIVE STATE & PERMISSION BOUNDARY]
     │  ▲  Loopback HTTP (worker Bearer token, Host: 127.0.0.1:5761, NO Origin)
     │  │  GET /tasks/next, POST /tasks/:id/{heartbeat,result,cancel-ack}, GET /events
     ▼  │
  Local Agent Runner (127.0.0.1 / Windows background process) [PROPOSED]
     ├──► Runner Lock & State (%LOCALAPPDATA%\GovernanceRunner\runner.lock)
     ├──► Git Worktree Manager (git worktree add/status/diff; NEVER touches main)
     └──► Windows Job Object Supervisor
             └──► agy.exe -p --output-format stream-json --print-timeout <ms>
                    (cwd = isolated worktree; NO BROKER_API_TOKEN in env)

  Antigravity Desktop (Interactive UI) ──► Independent; untouched by Runner
```

---

## 3. Sequence Diagrams (Normal, Failure, Timeout, Cancellation)

### 3.1 Normal Execution
```text
Runner                   Broker (store.js)           Git Worktree         agy.exe (-p)
  │─── GET /tasks/next ─────►│                          │                    │
  │◄── 200 {task, gen=1} ────│ (QUEUED->RUNNING,120s)   │                    │
  │─── git worktree add ───────────────────────────────►│                    │
  │─── spawn inside Job Object (no Broker tokens) ──────────────────────────►│
  │◄── stream-json (init, step_update, result) ──────────────────────────────│
  │─── POST /tasks/:id/heartbeat {gen=1} (every 30s) ──►│                    │
  │─── collect git status/diff & exit=0 ───────────────►│                    │
  │─── POST /tasks/:id/result {gen=1, summary} ────────►│ (RUNNING->COMPLETED)
```

### 3.2 Failure / Timeout / Cancellation
- **Failure (`exit != 0` or malformed output):** Runner kills Job Object, preserves worktree + logs for Owner inspection, and stops heartbeating so Broker `expireStaleLeases()` transitions `RUNNING -> INTERRUPTED` (or uses a future `POST /tasks/:id/fail` endpoint if authorized), opening Owner Attention. Runner **never** calls `reportResult()` on failure (because `store.js:1150` transitions `RUNNING -> COMPLETED`).
- **Timeout (`--print-timeout` `exit 3` or Runner wall-clock guard):** Runner terminates Job Object (`TerminateJobObject`), preserves partial diff/logs, stops heartbeating (`RUNNING -> INTERRUPTED` on lease expiry), and logs `runner_timeout`.
- **Cancellation (`CANCELLING` observed via `GET /tasks/:id` or `GET /events`):** Runner terminates Job Object (`TerminateJobObject`), verifies zero active processes in Job Object, calls `POST /tasks/:id/cancel-ack { executionGen }`, preserves worktree evidence, and awaits Broker `terminationVerifier` / Owner `abortTask(..., 'CANCELLED')`.

---

## 4. Task State Machine & Ownership

| Transition | Owner | Broker Mechanism (`store.js`) |
| --- | --- | --- |
| `AWAITING_APPROVAL -> QUEUED` | **Owner** | `POST /tasks/:id/approve` (`approveTask`) |
| `QUEUED -> RUNNING` (`gen + 1`) | **Broker** (on Runner pull) | `GET /tasks/next` (`pullNextTask`, `120s` lease) |
| `RUNNING -> RUNNING` (lease renew) | **Runner** (`gen`-fenced) | `POST /tasks/:id/heartbeat` (`heartbeat`, `409` on stale `gen`) |
| `RUNNING -> COMPLETED` | **Runner** (`gen`-fenced) | `POST /tasks/:id/result` (`reportResult`, `409` on stale `gen`) |
| `RUNNING -> CANCELLING` | **Owner** | `POST /tasks/:id/cancel` (`requestCancel`) |
| `CANCELLING` (`cancelAckAt` set) | **Runner** (`gen`-fenced) | `POST /tasks/:id/cancel-ack` (`ackCancel`) |
| `CANCELLING -> CANCELLED` | **Broker Verifier / Owner** | `confirmCancel` (`terminationVerifier`) or Owner `abortTask` |
| `RUNNING/CANCELLING -> INTERRUPTED` | **Broker** (lease expiry / restart) | `expireStaleLeases()` / `loadAndRecover()` |

**Duplicate Execution & Stale Worker Prevention:** `pullNextTask()` atomically increments `executionGen` and commits `tasks.json` before returning. Every mutating worker call (`heartbeat`, `result`, `cancel-ack`) checks `task.executionGen === executionGen` (`409` on mismatch), preventing a stale Runner from overwriting a newer lease. Runner additionally enforces single-instance exclusivity via `runner.lock` (`wx`) and sequential 1-task-at-a-time execution in Phase 1.

---

## 5. Component Responsibility Matrix

| Component | Authoritative Responsibilities | Explicit Non-Responsibilities |
| --- | --- | --- |
| **Governance Broker** | Task queue, `executionGen` fencing, `120s` leases, RBAC, Event Foundation, webhooks | Does not spawn `agy.exe`, manage Git worktrees, or hold `agy` CLI state |
| **Local Agent Runner** | Poll/lease tasks, manage worktrees, supervise `agy.exe` in Job Object, send heartbeats, scrub logs, report results | No independent task approval, no direct `tasks.json` access, no `BROKER_OWNER_TOKEN`, no auto-merge to `main` |
| **Antigravity CLI (`agy.exe`)** | Execute single bounded prompt inside assigned `cwd` worktree, emit `stream-json` | No Broker tokens, no `broker-mcp.js` mutation tools, no Git push/commit outside worktree |
| **Antigravity Desktop** | Interactive Owner/Agent IDE & chat surface | Untouched by Runner; separate from headless Runner turns |
| **Owner Console** | Read-only observability (`127.0.0.1:5762`) of Broker + future Runner `/health` | Never bypasses Broker to control Runner or `agy.exe` |
| **Git Repository / Worktree** | Provides isolated per-task checkout (`runner/<taskId>-gen<N>`) | Runner never modifies user's primary working tree or `main` branch |

---

## 6. Security & Trust-Boundary Analysis

- **Default Permission Mode & File-Write Boundary:** Because `request-review` permits workspace `write_to_file` (`TASK-EF-5.1.0.md` `C-03`) and `--mode plan` prevents all file creation (`C-01`), Runner must **never** run `agy.exe` in the Owner's primary workspace (`C:\PROJECT\Governance`). Every task runs in a disposable Git worktree; changes stay on a task branch/worktree for Owner review.
- **Shell Command Authorization:** Unattended `run_command` in `request-review` may stall waiting for confirmation (`C-04`), while `--dangerously-skip-permissions` is **prohibited**. Windows `--sandbox` AppContainer enforcement is **`[INCONCLUSIVE]`** (`C-02`). Therefore, Phase 1 Restricted Profile disables/disallows unattended shell commands (or enforces `--mode accept-edits` only if verified safe, else fails closed to `INTERRUPTED` if a turn stalls on confirmation) until `--sandbox` is independently verified on Build `26300`.
- **Network Access Policy:** Do not rely on `--sandbox` network blocking until verified. Runner itself communicates only with `127.0.0.1:5761`.
- **Secret & Environment-Variable Policy:** Spawn `agy.exe` with an explicit allowlisted environment (`SystemRoot`, `LOCALAPPDATA`, `USERPROFILE`, `TEMP`, `TMP`, `PATH` minimal). **Strip `BROKER_API_TOKEN`, `BROKER_OWNER_TOKEN`, `BROKER_PET_TOKEN`, and all `whsec_*` secrets** from `agy.exe`'s environment.
- **MCP Server Exposure:** CLI shares `~/.gemini/config/mcp_config.json` with Desktop (`D-01`). Until `--gemini-dir` / `--settings` isolation is verified (`NOT VERIFIED`), Runner must document that global Desktop MCP servers are visible to `agy.exe`.
- **Log Redaction & Fail-Closed:** Runner redacts `Bearer *`, `whsec_*`, and token patterns before writing Runner logs or `resultSummary` (bounded `<= 4096` chars / `8 KB` task cap). Any ambiguous state (corrupt lock, worktree failure, `409` gen mismatch) fails closed without mutating `main`.

---

## 7. Windows Process Supervision Design

- **Explicit Executable Resolution:** Resolve `path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')` explicitly (do not rely on `PATH`, since inherited environments may omit it per `TASK-EF-5.1.0` `A-01`).
- **No Shell Injection:** Spawn `agy.exe` directly via `child_process.spawn(agyExe, argsArray, { shell: false, cwd: worktreeDir, env: sanitizedEnv, stdio: ['ignore', 'pipe', 'pipe'] })`.
- **Stream Parsing:** Parse `stdout` line-by-line as NDJSON (`--output-format stream-json`); buffer partial lines, ignore/log malformed lines with bounded truncation, capture `stderr` separately (capped at e.g. `64 KB`).
- **Timeouts & Cancellation:** Configure both `--print-timeout` (native CLI `exit 3`) and a Runner watchdog timer (`printTimeoutMs + graceMs`). On timeout or Broker `CANCELLING`, invoke Windows Job Object termination (`TerminateJobObject` / `taskkill /PID <pid> /T /F` fallback if Job Object helper is unavailable) — **never** rely on `child.kill('SIGTERM')` alone, because `SIGTERM` on Windows does not guarantee grandchild cleanup (`TASK-EF-5.1.0` Sec. 7).
- **Crash Recovery:** On Runner startup, check `runner.lock` (fail closed if held/malformed), inspect orphaned `runner/*` worktrees, and let Broker's `120s` lease expiry reconcile any stale `RUNNING` task to `INTERRUPTED`.

---

## 8. Workspace Isolation & Git Safety

- **Repository & Branch Binding:** Bind Runner to an explicit repo root and target base ref (e.g. `origin/main` or `HEAD` snapshot). Create worktree at `%LOCALAPPDATA%\GovernanceRunner\worktrees\<taskId>-gen<N>` on detached `HEAD` or `runner/<taskId>-gen<N>`.
- **Dirty Primary Tree & Uncommitted User Changes:** `git worktree add` operates on committed treeish objects and **never** touches or cleans the Owner's primary working tree.
- **Concurrent Task Isolation:** Each `(taskId, executionGen)` gets a distinct directory; Phase 1 executes 1 task at a time.
- **Commit Ownership & Cleanup:** Runner does **not** commit to `main`, push, or reset user branches. After `COMPLETED`, `INTERRUPTED`, or `CANCELLED`, Runner records `git status --short` + `git diff` patch artifact in Runner evidence storage, and retains failed/cancelled worktrees until Owner cleanup (or removes clean/archived worktrees only after evidence capture).

---

## 9. Broker API Contract Mapping (`implementation/broker/src/`)

| Runner Action | Existing Broker Endpoint (`broker.js`) | Store Function (`store.js`) | Auth / Fencing |
| --- | --- | --- | --- |
| Health check | `GET /health` (`broker.js:218`) | `getState()` | `worker` Bearer token, no `Origin` |
| Claim task | `GET /tasks/next` (`broker.js:225`) | `pullNextTask()` (`store.js:1090`) | `QUEUED -> RUNNING`, `gen + 1`, `120s` lease |
| Renew lease | `POST /tasks/:id/heartbeat` (`broker.js:376`) | `heartbeat(id, gen)` (`store.js:1124`) | `409` if `gen` stale or state `!= RUNNING` |
| Report success | `POST /tasks/:id/result` (`broker.js:379`) | `reportResult(id, gen, summary)` (`store.js:1141`) | `409` if `gen` stale; `413` if `> 8 KB` |
| Poll cancel | `GET /tasks/:id` (`broker.js:261`) / `GET /events` (`broker.js:238`) | `getState(id)` / `getEvents()` | Detects `CANCELLING` |
| Ack cancel | `POST /tasks/:id/cancel-ack` (`broker.js:385`) | `ackCancel(id, gen)` (`store.js:1212`) | Sets `cancelAckAt` while `CANCELLING` |
| Confirm cancel | `POST /tasks/:id/cancel-confirm` (`broker.js:390`) | `confirmCancel(id, gen, verifierResult)` (`store.js:1243`) | Requires Broker-side `terminationVerifier` (`409` if absent) |

**Contract Gap Identified:** `broker.js` has no `worker`-accessible `FAILED` transition (`abortTask` at `broker.js:370` is `owner`-only). In Phase 1 without Broker changes, Runner failure/timeout lets the `120s` lease expire (`RUNNING -> INTERRUPTED`); a future Broker extension could add `POST /tasks/:id/fail` (`worker | owner`, `executionGen`-fenced).

---

## 10. CLI (`agy -p`) vs. ACP (`agy acp --stdio`) Decision

- **Decision:** Select **`agy -p --output-format stream-json --print-timeout <ms>`** for Runner v1.
- **Evidence-Based Rationale:**
  - `agy -p` is verified end-to-end (`A-02`, `A-03`, `B-01`–`B-03`, `C-01`, `C-03`): single-process per task lease, native `--print-timeout` (`exit 3`), structured `stream-json` NDJSON, clean `cwd` workspace binding.
  - `agy acp --stdio` only verified `initialize` (`E-01`); `session/new`, `session/prompt`, `session/cancel`, permission callbacks, and crash recovery are **`[NOT VERIFIED]`** and add persistent-server statefulness without solving Broker lease fencing.

---

## 11. Startup, Health Monitoring & User Experience

- **Background Model:** Lightweight Windows user-session background process (e.g., Task Scheduler at user logon or Owner-launched background service) with `runner.lock` (`wx` + `ownerToken`) preventing duplicate instances.
- **Availability & Health:** Polls `GET /health` with exponential backoff when Broker is offline; exposes local loopback status (or future Broker-mediated `GET /runner/health` so Owner Console can display Runner health without bypassing Broker).
- **Restart Policy & Shutdown:** Bounded restart backoff on unexpected Runner crash; on `SIGINT`/`SIGTERM`, terminates active Job Object, acks any `CANCELLING` task, releases `runner.lock`, and exits cleanly.
- **User Experience:** Owner interacts solely through ChatGPT Web + Owner Console (`127.0.0.1:5762`); Antigravity Desktop remains completely free for interactive use.

---

## 12. Failure Modes & Recovery Strategy

| Failure Mode | Impact | Recovery Strategy |
| --- | --- | --- |
| Broker down / unreachable | Cannot pull or heartbeat | Exponential backoff polling `GET /health`; abort active `agy.exe` if lease cannot be renewed before `120s` expiry |
| Runner crash mid-task | Orphan `agy.exe` or `RUNNING` task | Job Object `KILL_ON_JOB_CLOSE` kills `agy.exe` tree on OS handle close; Broker expires `120s` lease -> `INTERRUPTED` |
| Stale Runner wakes after lease expiry | Attempts `heartbeat`/`result` with old `gen` | Broker rejects with `409`; Runner discards turn and cleans/preserves worktree |
| `agy.exe` hangs on confirmation | Turn stalls | `--print-timeout` (`exit 3`) + Runner watchdog kills Job Object -> lease expires to `INTERRUPTED` |
| Corrupt `runner.lock` | Startup ambiguity | Fail closed; require operator inspection |

---

## 13. Phased Implementation Proposal

- **Phase 1 (MVP — Read-Only / Worktree-Isolated):** Runner process + `runner.lock` + Git worktree isolation + `agy -p --output-format stream-json` + Windows Job Object / `taskkill /T /F` + Broker REST polling (`GET /tasks/next`, `heartbeat`, `result`, `cancel-ack`), no unattended shell commands, Owner reviews worktree diff manually.
- **Phase 2 (Observability & Verification):** Verified Windows `--sandbox` AppContainer probe, `--gemini-dir` / `--settings` MCP isolation, and Broker-mediated Runner health endpoint for Owner Console.
- **Phase 3 (Hardened Automation):** Optional `POST /tasks/:id/fail` worker endpoint and Broker-side `terminationVerifier` integration if authorized by Owner.

---

## 14. Outstanding Verification Requirements

1. Probe actual Windows `--sandbox` AppContainer filesystem & network restrictions on Windows 11 Build `26300`.
2. Verify Windows Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` behavior with nested child processes under `agy.exe`.
3. Verify `--gemini-dir` / `--settings` isolation so `agy.exe` does not load global Desktop MCP servers (`~/.gemini/config/mcp_config.json`).
4. Verify `agy -p` behavior when `run_command` triggers a confirmation prompt in `request-review` vs `accept-edits`.

---

## 15. Explicit Architectural Decisions Requiring Owner Approval

| Decision ID | Proposed Question / Choice | Options |
| --- | --- | --- |
| **`DEC-10` (Proposed)** | Approve `agy -p --output-format stream-json` inside Git worktrees as Runner v1 backend? | `agy -p` (recommended) vs defer until ACP verified |
| **`DEC-11` (Proposed)** | Approve Phase 1 Restricted Execution Profile (worktree-only writes, no unattended shell commands, manual Owner merge)? | Restricted Profile (recommended) vs wait for verified `--sandbox` |
| **`DEC-12` (Proposed)** | Should Broker add a `worker`-accessible `POST /tasks/:id/fail` endpoint and `terminationVerifier` for Runner, or rely on `120s` lease expiry (`INTERRUPTED`) in Phase 1? | Lease expiry in Phase 1 (zero Broker changes) vs new Broker endpoints |
| **`DEC-13` (Proposed)** | Approve Runner startup model (Windows Scheduled Task at logon) and Broker-mediated health surfacing in Owner Console? | Logon task + Broker `/runner/health` vs manual launch |
