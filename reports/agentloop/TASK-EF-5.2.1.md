# TASK-EF-5.2.1 — Runner Architecture Security Corrections

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `ab8970c7b94b6b00b99154a69c4cbfc73313d0c4`
- **Parent Design:** `reports/agentloop/TASK-EF-5.2.0.md`
- **Task Profile:** `Profile C — Architecture / Security Design` (**DESIGN ONLY — No implementation, no config changes, no Owner approval implied**)
- **Governing Standards (Frozen at `1e1771478ad3d86b5270d8bb474fc15d84ccf6bc`):**
  - `docs/GOVERNANCE_STANDARDS.md`: `e86ace96546f04faad357c5a8bc9bf6fb4225f6f`
  - `docs/PROJECT_CONTEXT.md`: `d8bff7c23eb2c519f888a639f225fc23a98e86a6`
  - `docs/ARCHITECTURE.md`: `1a31caf55c3be8dfb00ca2879c0af62a2c109f9a`
  - `docs/TESTING_AND_EVIDENCE.md`: `7df23a9a7148c7b7b0ec41688805820f35f13b23`
  - `docs/QUALITY_STANDARDS.md`: `c031358052ab9d0ed6f32165eb6c47f6b1fe429b`

---

## 1. Independent Correction Matrix (`RC-01` through `RC-05`)

| ID | Architect Finding in `TASK-EF-5.2.0.md` | Required Correction Implemented in This Document |
| --- | --- | --- |
| **`RC-01`** | Worktree isolation risked being treated as security containment. | Explicitly separates working-directory, Git ref, OS process/filesystem, and network/credential boundaries. Documents `.git/` common-dir, absolute-path, credential, and inherited-env risks. States **worktree isolation is NOT a security sandbox**. |
| **`RC-02`** | Contradiction between `accept-edits`/`request-review` and prohibiting unattended shell commands. | Uses only verified facts (`C-01` `--mode plan`, `C-03` `request-review` allowing `write_to_file`, `C-02` `--sandbox` `[INCONCLUSIVE]`, `C-04` `run_command` `[NOT RUN]`). States neither `request-review` nor `accept-edits` is verified to enforce a no-shell policy; defines deterministic test-runner separation and stall-detection fail-closed rules. |
| **`RC-03`** | Lease expiry and actual process termination must not be conflated. | Separates **Guarantee A** (Broker `120s` lease recovery in `store.js:870-915`) from **Guarantee B** (actual OS Job Object termination of `agy.exe` + descendants). Addresses orphan survival, `executionGen` fencing (`store.js:1102, 1127, 1144, 1215`), per-generation worktrees, and `confirmCancel` verifier requirements (`broker.js:389-406`, `store.js:1243-1265`). |
| **`RC-04`** | `reportResult()` `COMPLETED` could be confused with Owner acceptance or merge readiness. | Maps `reportResult()` (`store.js:1141-1177`) accurately and separates: (1) Agent execution completed, (2) Result/evidence collected, (3) Independent Architect review, (4) Owner acceptance, (5) Owner merge/landing authorization. |
| **`RC-05`** | `DEC-13` bundled startup, health reporting, Broker API, and Owner Console UI. | Splits into **`DEC-13A`** (Runner startup), **`DEC-13B`** (Runner local health), **`DEC-13C`** (proposed Broker `/runner/health` API — does not exist today), and **`DEC-13D`** (Owner Console presentation). |

---

## 2. Revised Component & Trust-Boundary Architecture (`RC-01`)

### 2.1 Four Distinct Isolation Layers

| Layer | Mechanism | What It Protects | What It Does **NOT** Protect | Verification Status |
| --- | --- | --- | --- | --- |
| **1. Working-Directory Isolation** | `cwd = %LOCALAPPDATA%\GovernanceRunner\worktrees\<taskId>-gen<N>` | Default relative-path edits stay out of `C:\PROJECT\Governance`. | Does **not** block `agy.exe` tools (`view_file`, `write_to_file`, `run_command`) from reading/writing arbitrary absolute paths (`C:\PROJECT\Governance`, `%USERPROFILE%`). | `cwd` binding `[VERIFIED]` (`A-03`); absolute-path enforcement `[NOT VERIFIED]` |
| **2. Git Repository / Ref Isolation** | `git worktree add --detach` (or `runner/<taskId>-gen<N>`) | Protects Owner's primary working tree, uncommitted user edits, and `main` branch ref from direct checkout mutation. | Shares `.git/` common directory (`config`, `hooks`, `objects`, `refs`); does **not** prevent `git` commands from modifying shared `.git/` if shell execution is permitted. | Git design `[STANDARD]`; shared `.git/` risk `[VERIFIED]` |
| **3. OS Process & Filesystem Containment** | Windows Job Object (`KILL_ON_JOB_CLOSE`) + `--sandbox` (AppContainer) | Job Object kills process tree on close/termination. AppContainer intended to restrict FS outside `cwd`. | Job Object is process-lifetime supervision, **not** FS access control. Windows `--sandbox` AppContainer enforcement on Build `26300` is **`[INCONCLUSIVE]`**. | Job Object `[NOT VERIFIED]`; `--sandbox` `[INCONCLUSIVE]` (`C-02`) |
| **4. Network & Credential Isolation** | Sanitized `env` + `--sandbox` network rules | Stripping `BROKER_*_TOKEN`, `whsec_*`, `GIT_ASKPASS`, `SSH_AUTH_SOCK` prevents direct child env theft. | Does **not** block outbound network, inherited Windows Credential Manager / Git credentials, or shared `~/.gemini/config/mcp_config.json` servers unless OS/CLI isolation is verified. | `env` stripping `[STANDARD]`; network/MCP isolation `[NOT VERIFIED]` |

**Explicit Architecture Rule:** **Git worktree isolation is NOT a security sandbox.** In Phase 1, worktree isolation is solely a **workspace hygiene and conflict-avoidance boundary**; security containment relies on sanitized environment variables, prompt/mode restrictions, and mandatory Owner diff inspection before any merge to `main`.

---

## 3. Revised Task Lifecycle & Failure/Cancellation State Diagrams (`RC-03`, `RC-04`)

### 3.1 Execution Completion vs. Acceptance Separation (`RC-04`)
In `implementation/broker/src/store.js:1141-1177` (`reportResult(id, executionGen, resultSummary)`), transitioning a task to `STATES.COMPLETED`:
- Checks `task.state === STATES.RUNNING && task.executionGen === executionGen` (`409` on mismatch, `store.js:1144-1146`).
- Sets `state = STATES.COMPLETED`, `leaseExpiresAt = null`, `resultSummary` (`<= 4096` chars, `<= 8 KB` task total `store.js:1155-1157`), and resolves the open `ownerAttention` record (`resolutionReason: 'task_completed'`, `store.js:1160-1173`).

**What `COMPLETED` means today:** Only that the worker submitted a bounded summary for the active lease generation. It does **NOT** mean the diff is verified, reviewed, accepted by the Owner, or merged to `main`.

```text
  [1. Agent Execution Completed]   agy.exe exits 0, stream-json result == SUCCESS
         │
         ▼
  [2. Result & Evidence Collected] Runner captures git status/diff + logs; POST /tasks/:id/result -> Broker COMPLETED
         │
         ▼
  [3. Independent Architect Review] External review of diff, tests, and evidence (outside Broker COMPLETED)
         │
         ▼
  [4. Owner Acceptance]            Explicit Owner approval (NOT implied by Broker COMPLETED)
         │
         ▼
  [5. Owner Merge / Landing]       Owner manually merges/applies worktree patch to main (Runner NEVER merges/pushes)
```

### 3.2 Failure & Cancellation Flow (`RC-03`)
```text
  Broker (RUNNING, gen=N, 120s lease)
     ├──► Runner crash / hang ──► Lease expires (store.js:870-915) ──► Broker INTERRUPTED (Guarantee A ONLY; orphan may exist!)
     ├──► Owner POST /tasks/:id/cancel (broker.js:382) ──► Broker CANCELLING
     │       └──► Runner terminates Job Object (Guarantee B) ──► POST /tasks/:id/cancel-ack (broker.js:385)
     │               └──► Broker terminationVerifier (broker.js:399, store.js:1243) ──► CANCELLED
     └──► Note: Without terminationVerifier configured on Broker, cancel-confirm returns 409 (broker.js:391-393).
```

---

## 4. Revised Phase 1 Permission Policy (`RC-02`)

- **Verified Evidence Baseline (`TASK-EF-5.1.0.md`):**
  - `--mode plan` blocked `write_to_file` (`C-01`).
  - Default `request-review` **allowed** `write_to_file` inside `cwd` (`C-03`).
  - Windows `--sandbox` AppContainer enforcement is **`[INCONCLUSIVE]`** (`C-02`).
  - `run_command` confirmation behavior under unattended `agy -p` is **`[NOT RUN]`** (`C-04`).
  - **Therefore:** Neither `request-review` nor `accept-edits` is verified to enforce a no-shell policy under unattended `agy -p`.
- **Phase 1 Policy:**
  - **Allowed Operations:** Read-only code/doc inspection and worktree-scoped file edits (`write_to_file` / `replace_file_content` / `multi_replace_file_content`), with `--dangerously-skip-permissions` strictly **prohibited**.
  - **Prohibited Operations:** Unattended shell commands (`run_command`), primary-repo writes (`C:\PROJECT\Governance`), Git commits/pushes to `main`, and Broker token exposure.
  - **Can Phase 1 operate without unattended shell execution inside `agy.exe`?** **Yes, for code/doc authoring and analysis** — deterministic test execution (`node --test`, `phase1.test.js`) can be run **by the Runner itself** (as a fixed, non-LLM post-execution step) or by the Owner, rather than allowing `agy.exe` to execute arbitrary shell commands.
  - **Stalled Confirmation Detection & Fail-Closed:** Runner enforces an NDJSON stream inactivity watchdog + `--print-timeout` (`exit 3`, `B-02`). If `agy.exe` stalls on an interactive confirmation prompt or exceeds timeout, Runner terminates the Job Object, preserves worktree evidence, and stops heartbeating so Broker transitions `RUNNING -> INTERRUPTED`.
  - **Preconditions to Relax Restrictions:** Must first verify `C-04` (`run_command` behavior under `request-review` and `accept-edits`) and `C-02` (Windows AppContainer `--sandbox` filesystem/network blocking on Build `26300`).

---

## 5. Revised Process Supervision & Orphan Recovery Strategy (`RC-03`)

- **Guarantee A (Broker Lease Recovery, `store.js:40, 870-915`):** `expireStaleLeases()` transitions `RUNNING`/`CANCELLING` tasks with `leaseExpiresAt <= now` to `INTERRUPTED` (`interruptedReason: 'lease_expired'`). Re-approval + `pullNextTask()` (`store.js:1102`) increments `executionGen`, fencing stale `heartbeat` (`store.js:1127`), `reportResult` (`store.js:1144`), `ackCancel` (`store.js:1215`), and `confirmCancel` (`store.js:1250`) with `HTTP 409`. **Does NOT kill OS processes.**
- **Guarantee B (OS Process-Tree Termination):** Runner attaches `agy.exe` to a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (plus explicit `TerminateJobObject` / `taskkill /PID <pid> /T /F` on timeout/cancel). **Lease expiry is never treated as proof that `agy.exe` stopped.**
- **Orphan Survival & Overlap Prevention:**
  1. If Runner crashes and an orphan `agy.exe` survives (e.g., if Job Object creation failed or was bypassed), a restarted Runner checks `runner.lock` (`wx` + PID/job state) and inspects active `agy.exe` processes matching its tracked `worktrees\` command-line/cwd before pulling a new task.
  2. Each `(taskId, executionGen)` uses a **distinct** worktree path (`worktrees\<taskId>-gen<N>`), so a re-queued `gen=N+1` execution never shares a directory with a surviving `gen=N` orphan.
  3. Broker `executionGen` fencing (`409`) prevents any surviving `gen=N` orphan from reporting over `gen=N+1`.
- **Cancellation Confirmation Evidence (`broker.js:389-406`, `store.js:1243-1265`):** `confirmCancel()` requires a Broker-trusted `terminationVerifier` returning `{ verified: true, active: false, taskId, executionGen, requestId }` backed by actual Job Object / OS process-exit verification (not lease expiry or self-reported `ackCancel`).

---

## 6. Updated `DEC-10` through `DEC-13` Recommendations (`RC-05`)

| Decision ID | Scope | Status / Broker Change Required? | Unresolved Evidence / Assumptions |
| --- | --- | --- | --- |
| **`DEC-10`** | Use `agy -p --output-format stream-json --print-timeout <ms>` inside per-gen worktrees as Runner v1 backend | `[PROPOSED]` — No Broker change | `agy.exe` absolute path resolution required (`A-01`). |
| **`DEC-11`** | Phase 1 Restricted Profile: worktree-only edits, no unattended LLM shell commands, Runner/Owner runs fixed test checks, manual Owner merge | `[PROPOSED]` — No Broker change | `C-02` (`--sandbox`), `C-04` (`run_command` stall), and `--gemini-dir` MCP isolation `[NOT VERIFIED]`. |
| **`DEC-12`** | Phase 1 failure/timeout relies on `120s` lease expiry (`INTERRUPTED`) vs adding `POST /tasks/:id/fail` + Broker `terminationVerifier` | `[PROPOSED]` — `INTERRUPTED` needs no Broker change; `/fail` & verifier require Broker change | Without `terminationVerifier`, `cancel-confirm` returns `409` (`broker.js:391-393`). |
| **`DEC-13A`** | **Runner Startup Mechanism:** Windows Task Scheduler logon task or Owner-triggered local background process (`runner.lock` `wx`) | `[PROPOSED]` — No Broker change | User-session startup behavior not yet tested. |
| **`DEC-13B`** | **Runner Local Health Reporting:** Local `runner-health.json` / loopback status file (`pid`, `state`, `activeTaskId`, `lastHeartbeatAt`) | `[PROPOSED]` — No Broker change | Atomic write/redaction rules to be specified in implementation task. |
| **`DEC-13C`** | **Broker-Mediated Health API:** Proposed `POST /runner/heartbeat` (`worker` role) + `GET /runner/health` (`owner \| worker \| pet`) | `[PROPOSED]` — **Requires Broker change** (`broker.js` has **no** `/runner/health` endpoint today) | Must preserve `Host`/`Origin` `403` and token RBAC (`broker.js:112-145`). |
| **`DEC-13D`** | **Owner Console Presentation:** Read-only `GET /api/runner` in Owner Console (`127.0.0.1:5762`, omitting `Origin`), showing `UNKNOWN` until `DEC-13C` exists | `[PROPOSED]` — **Requires Owner Console change** after `DEC-13C` | Consistent with existing `AgentLoop: UNKNOWN` pattern. |

---

## 7. Verification Plan for Outstanding Windows-Specific Behavior

1. **Windows `--sandbox` Probe (`C-02`):** Run `agy -p --sandbox` (if/when authorized) with a controlled attempt to read/write outside `cwd` and reach a local loopback socket, verifying whether Windows 11 Build `26300` AppContainer actually enforces isolation.
2. **Job Object Process-Tree Test:** Spawn a test child that launches nested PowerShell/Node children under a Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), close/terminate the Job, and verify `0` surviving descendants.
3. **`run_command` Confirmation Behavior (`C-04`):** Test how `agy -p` behaves in `request-review` and `accept-edits` when a prompt requests a harmless command (`echo OK`), confirming whether it stalls until `--print-timeout` (`exit 3`) or executes.
4. **MCP & Settings Isolation:** Test `--gemini-dir` / `--settings` flags on `agy -p` to verify whether Runner can suppress global `~/.gemini/config/mcp_config.json` inheritance without modifying Desktop config.

---

## 8. Decisions Requiring Explicit Owner Authorization

1. **`DEC-10`:** Authorize `agy -p --output-format stream-json` + per-gen Git worktrees as Runner v1 backend.
2. **`DEC-11`:** Authorize Phase 1 Restricted Execution Profile (no unattended LLM `run_command`, Runner/Owner-owned fixed tests, manual Owner merge to `main`).
3. **`DEC-12`:** Choose Phase 1 `120s` lease-expiry (`INTERRUPTED`) vs. authorizing Broker changes for `POST /tasks/:id/fail` and `terminationVerifier`.
4. **`DEC-13A`–`DEC-13D`:** Separately authorize Runner startup mechanism (`DEC-13A`), local health reporting (`DEC-13B`), Broker `/runner/health` API (`DEC-13C`), and Owner Console Runner health UI (`DEC-13D`).
