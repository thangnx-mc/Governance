# TASK-EF-5.2.2 — Runner Enforceable Security Boundary & Failure Recovery Design

- **Date:** `2026-12-07`
- **Repository:** `thangnx-mc/Governance` (`branch: main`)
- **Baseline Commit:** `1eb16db8b8e584cf2be65cbdeba35a64a4d6d896`
- **Parent Design:** `reports/agentloop/TASK-EF-5.2.0.md`, `reports/agentloop/TASK-EF-5.2.1.md`
- **Task Profile:** `Profile C — Architecture / Security Design` (**DESIGN ONLY — No implementation, no config changes, no Owner approval implied**)
- **Governing Standards (Frozen at `1e1771478ad3d86b5270d8bb474fc15d84ccf6bc`):**
  - `docs/GOVERNANCE_STANDARDS.md`: `e86ace96546f04faad357c5a8bc9bf6fb4225f6f`
  - `docs/PROJECT_CONTEXT.md`: `d8bff7c23eb2c519f888a639f225fc23a98e86a6`
  - `docs/ARCHITECTURE.md`: `1a31caf55c3be8dfb00ca2879c0af62a2c109f9a`
  - `docs/TESTING_AND_EVIDENCE.md`: `7df23a9a7148c7b7b0ec41688805820f35f13b23`
  - `docs/QUALITY_STANDARDS.md`: `c031358052ab9d0ed6f32165eb6c47f6b1fe429b`

---

## 1. Correction Matrix (`RC-01` through `RC-05`)

| ID | Gap Identified in `TASK-EF-5.2.1.md` | Resolution in This Document |
| --- | --- | --- |
| **`RC-01`** | Needed explicit analysis of which Phase 1 restrictions are OS-enforced vs. application/advisory/unverified. | Evaluates all 5 security goals across Windows AppContainer, Job Objects, separate Windows user/restricted token, NTFS ACLs, separate `git clone` vs. worktree, sanitized `env`, and CLI modes. Recommends **against** authorizing unattended execution without verified OS containment. |
| **`RC-02`** | Needed proof of whether `agy -p` can actually disable LLM shell execution (`run_command`). | Documents from `agy.exe --help` and `stream-json` `init` (`TASK-EF-5.1.0.md` `B-01`) that `agy.exe 1.5.25` exposes **no** `--allowedTools`/`--disallowedTools` flag; prompt rules are advisory only (`[NOT ENFORCED]`). Separates LLM, Runner-fixed, Owner, and CLI-internal tool execution. |
| **`RC-03`** | Needed rigorous Windows Job Object race, breakaway, inheritance, PID reuse, and orphan recovery analysis. | Addresses suspended-creation / post-spawn race, `KILL_ON_JOB_CLOSE` handle lifetime, `CREATE_BREAKAWAY_FROM_JOB` limits, nested descendants, crash/reboot recovery, job-handle/token-based orphan verification (not PID/cmdline alone), and safe fail-closed state. |
| **`RC-04`** | Needed explicit separation between execution failure reporting and process termination verification. | Defines **`POST /tasks/:id/fail`** (proposed worker failure reporting) separately from **`POST /tasks/:id/cancel-confirm`** + `terminationVerifier` (`broker.js:389-406`, `store.js:1243-1265`), bound to `(taskId, executionGen, executionInstanceId)`. |
| **`RC-05`** | Needed an explicit Go/No-Go assessment across 3 execution profiles. | Evaluates Profiles 1, 2, and 3 and issues **`NO-GO`** for unattended Runner v1 without verified OS containment (deferring unattended Runner until OS/CLI controls are verified). |

---

## 2. Updated Trust-Boundary Architecture (`RC-01`)

Under the current Windows 11 single-user desktop environment (`Build 26300`), spawning `agy.exe` as the **same OS user** as the Owner means `agy.exe` inherits the Owner's NTFS permissions, Windows Credential Manager, Git credentials, and `~/.gemini/` state unless an **OS-level security boundary** (separate low-privilege Windows user account + NTFS ACLs, or a verified AppContainer) is placed around `agy.exe`.

- **Git Worktree vs. Separate Local Clone:**
  - `git worktree` shares `.git/` (`hooks`, `config`, `objects`, `refs`) with `C:\PROJECT\Governance`. A process with write access to `.git/` can modify hooks or refs affecting the primary repo.
  - A **separate `git clone --local`** (or mirror + isolated clone) removes the shared `.git/` directory entirely, though **without OS NTFS ACLs**, the same OS user can still access `C:\PROJECT\Governance` by absolute path (`[APPLICATION/ADVISORY ONLY]`).

---

## 3. Enforcement Matrix (`RC-01`, `RC-02`)

| Security Goal / Mechanism | Classification | Concrete Analysis (`agy.exe 1.5.25`, Windows 11 Build `26300`) |
| --- | --- | --- |
| **1. Writes restricted to assigned worktree** (`cwd` / `git worktree`) | **Advisory / Application-only** (`cwd` default); **Unverified** for absolute paths | `agy -p` defaults relative operations to `cwd` (`A-03`), and default `request-review` allows `write_to_file` (`C-03`). Nothing in `agy.exe` is proven to block `write_to_file` on an absolute path like `C:\PROJECT\Governance\...`. |
| **2. No arbitrary unattended LLM shell execution** (`run_command`) | **Advisory / Prompt-only** (**`UNSUPPORTED` via CLI flags**) | `agy.exe --help` (`1.5.25`) has **no** `--allowedTools`/`--disallowedTools` flag; `stream-json` `init` always includes `"run_command"` in `tools`. Prompt instructions are **not** enforcement. (`--mode plan` blocks writes `C-01`, making coding edits impossible.) |
| **3. No access to primary repo working tree** (`git worktree` vs NTFS ACL) | **Unverified** (unless separate Windows user + NTFS ACLs are configured) | `git worktree` does not block absolute-path reads/writes and shares `.git/`. Only **OS-enforced** NTFS ACLs denying the Runner/worker user account access to `C:\PROJECT\Governance` enforce this boundary. |
| **4. No unauthorized access to Git credentials or Broker secrets** | **Enforced by application** (env strip); **Unverified** (filesystem/cred store) | Stripping `BROKER_*_TOKEN`, `whsec_*`, `GIT_ASKPASS`, `SSH_AUTH_SOCK` from child `env` blocks env theft. Without a separate OS user + NTFS ACLs, `agy.exe` running as Owner can still read `%USERPROFILE%\.git-credentials`, `.gemini/`, or Broker `stateDir`. |
| **5. No unrestricted network access** (`--sandbox` AppContainer) | **`[INCONCLUSIVE / UNVERIFIED]`** | `--sandbox` flag is accepted (`C-02`), and docs describe Windows 11 24H2+ AppContainer network rules, but actual blocking of outbound sockets or loopback `127.0.0.1:5761` on Build `26300` is unverified. |
| **Windows Job Object (`KILL_ON_JOB_CLOSE`)** | **Enforced by OS** (process lifetime **only**, when verified) | Terminates assigned process tree on close/terminate; provides **zero** filesystem, credential, or network containment. |

### LLM Shell Execution vs. Runner-Owned Fixed Commands (`RC-02`)
- **Four Categories:** (1) *LLM-initiated* (`run_command` tool inside `agy.exe`), (2) *Runner-owned fixed commands* (e.g., `git worktree`, `node --test` run directly by Runner outside `agy.exe`), (3) *Owner-initiated commands* (manual Owner shell), (4) *CLI internal tools* (`view_file`, `write_to_file`).
- **Distinguishability:** Runner can only distinguish its own fixed commands (spawned directly by Runner) from LLM-initiated actions inside `agy.exe` (observable via `stream-json` events if emitted, after-the-fact). Because `agy.exe 1.5.25` exposes no verified CLI flag to disable `run_command` while keeping `write_to_file` enabled, **unattended prohibition of LLM shell execution is NOT enforceable in Phase 1**.

---

## 4. Revised Process Lifecycle & Orphan Recovery Design (`RC-03`)

1. **Creation & Assignment Race Prevention:** Spawning `agy.exe` normally and calling `AssignProcessToJobObject` afterward has a race where `agy.exe` can spawn a child before assignment. The Windows-safe pattern is **`CREATE_SUSPENDED`** -> `CreateJobObjectW` + `SetInformationJobObject` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, **without** `JOB_OBJECT_LIMIT_BREAKAWAY_OK` so children cannot break away via `CREATE_BREAKAWAY_FROM_JOB`) -> `AssignProcessToJobObject` -> `ResumeThread`.
2. **Handle Lifetime & Nested Children:** The Job Object handle must remain open in Runner for the entire execution lifetime. Closing the last Job handle (including on Runner crash) triggers OS `KILL_ON_JOB_CLOSE` across the entire process tree (including nested children).
3. **Runner Crash, Reboot & PID Reuse:**
   - **PID Reuse:** Never identify orphans by PID or command-line/CWD string matching alone (OS reuses PIDs; args can be spoofed/truncated).
   - **Execution Identity Binding:** Bind each execution to `(taskId, executionGen, executionInstanceId)` using a unique OS-level **named Job Object** (e.g., `Local\GovRunner-<executionInstanceId>`) and a per-execution token/marker, persisted in `runner-active.json` *before* `ResumeThread`.
   - **Duplicate Runner Startup:** Enforced fail-closed via `%LOCALAPPDATA%\GovernanceRunner\runner.lock` (`fs.openSync(..., 'wx')` + `ownerToken`).
   - **Orphan Check Before New Generation:** Before pulling or starting `gen = N+1`, Runner opens the persisted named Job Object (if `OpenJobObject` succeeds and `QueryInformationJobObject(JobObjectBasicProcessIdList)` reports `NumberOfAssignedProcesses > 0`, Runner terminates the Job Object and re-queries until `0` active processes, or fails closed!). On machine reboot, kernel Job Objects no longer exist (`OpenJobObject` returns `ERROR_FILE_NOT_FOUND`), so persisted stale records are safely retired.
   - **Minimum Termination Evidence:** Both (a) `TerminateJobObject` succeeded **and** (b) `QueryInformationJobObject` confirms `NumberOfAssignedProcesses === 0` (or the root Job handle signaled) — **never** a bare `kill()` API return value or Broker lease expiry.
   - **Safe Failure State:** If Job Object supervision cannot be initialized or verified (e.g. Node.js native addon unavailable or `AssignProcessToJobObject` fails), Runner must **fail closed** and refuse to launch `agy.exe`.

---

## 5. Separate Failure-Reporting & Termination-Verification Contracts (`RC-04`)

| Concern | Failure Reporting (`POST /tasks/:id/fail` `[PROPOSED]`) | Process Termination Verification (`POST /tasks/:id/cancel-confirm` `[EXISTING]`) |
| --- | --- | --- |
| **Purpose** | Runner reports that task execution failed (non-zero exit, timeout, malformed output). | Broker-trusted verifier proves the execution process tree is dead before `CANCELLING -> CANCELLED`. |
| **Source Mapping** | Currently **does NOT exist** in `broker.js` (`abortTask` at `broker.js:370` is `owner`-only; Phase 1 without Broker changes must let `120s` lease expire to `INTERRUPTED` at `store.js:870-915`). | Implemented at `broker.js:389-406` & `store.js:1243-1265`; requires `terminationVerifier` on Broker (`409` if unavailable). |
| **Validation & Fencing** | Validates `taskId`, `executionGen === task.executionGen`, `state === RUNNING` (`409` if stale), records auditable `task.failed` event + `ownerAttention`, idempotent on duplicate. | `verifierResult` must verify `{ verified: true, active: false, taskId, executionGen, requestId }` (`store.js:1253-1261`) backed by OS Job Object `NumberOfAssignedProcesses === 0` (never lease expiry!). |
| **Why Separate?** | A task can fail while a process is still winding down, or be cancelled cleanly without "failing"; `cancel-confirm` is a termination proof, not a failure report. | `terminationVerifier` should remain a separate Broker-side mechanism (e.g. querying Runner's Job Object / OS handle), not conflated with `POST /tasks/:id/fail`. |

---

## 6. Updated `DEC-10` through `DEC-13` Recommendations

- **`DEC-10` (Backend):** `agy -p --output-format stream-json` remains the simplest candidate CLI backend, **contingent** on OS containment (`RC-01`/`RC-02`).
- **`DEC-11` (Security Profile):** **Do NOT authorize unattended execution** under the current single-user desktop environment without verified OS containment (separate Windows user + NTFS ACLs or verified AppContainer `--sandbox` + verified `run_command` control).
- **`DEC-12` (Failure/Cancel Contracts):** Keep `POST /tasks/:id/fail` and Broker `terminationVerifier` as separate future Broker extensions; Phase 1 without Broker changes falls back to `120s` lease expiry (`INTERRUPTED`), which does **not** prove process termination.
- **`DEC-13A`–`DEC-13D` (Startup & Health):** Deferred behind Go/No-Go on unattended execution (`DEC-13C` `/runner/health` does not exist in `broker.js`).

---

## 7. Final Phase 1 Go / No-Go Assessment (`RC-05`)

| Profile | Capabilities | Security Guarantees | Residual Risks | Required Verification | Suitable for Personal Production? |
| --- | --- | --- | --- | --- | --- |
| **1. Interactive / Manual Execution** (Current: Antigravity Desktop / manual `agy` + Owner review) | Full interactive coding, tests, MCP tools | **Human-in-the-loop** confirmation on commands/edits; Broker `5761` RBAC | Human review fatigue | Already in use (`TASK-EF-5.1.0`) | **YES (GO)** — current safe operating baseline |
| **2. Restricted Unattended Execution with Verified Enforcement** | Automated worktree edits + Runner-owned fixed tests | **OS-enforced** separate Windows user + NTFS ACLs + separate `git clone` + `CREATE_SUSPENDED` Job Object + verified `--sandbox` | CLI `run_command` still possible unless `--settings`/OS blocks it | Separate user/ACL test, `--sandbox` Build `26300` probe, Job Object breakaway test, `C-04` test | **DEFERRED (`CONDITIONAL GO` only after all 4 verifications pass)** |
| **3. Unattended Execution Without Verified OS Containment** | Unattended `agy -p` in worktree as Owner OS user | **Advisory/Application-only** (`env` strip + `cwd` default) | Arbitrary absolute-path R/W (`C:\PROJECT\Governance`), `.git/` common-dir access, Owner credential access, unblocked `run_command`, unverified orphan cleanup | N/A — lacks OS boundary | **NO (`NO-GO`)** — unsafe to authorize |

### Explicit Runner v1 Recommendation
**`NO-GO` for unattended Runner v1 execution at this time.** Keep Profile 1 (interactive/manual execution via Antigravity Desktop / Owner-supervised CLI) as the production workflow, and authorize only a **targeted verification spike** (Windows `--sandbox` probe on Build `26300`, `CREATE_SUSPENDED` Job Object test, `C-04` `run_command` behavior, and separate Windows user / NTFS ACL feasibility) before reconsidering Profile 2 authorization.

---

## 8. Outstanding Owner Decisions

1. Confirm **`NO-GO` / Deferral** of unattended Runner v1 until OS-enforced containment is verified (`DEC-11`).
2. Decide whether to authorize a **non-production verification spike** for `--sandbox` (Build `26300`), `C-04` (`run_command`), `--gemini-dir` isolation, and Windows Job Object `CREATE_SUSPENDED` supervision.
3. Decide whether future Runner v1 (if revisited) must use a **separate Windows user + NTFS ACLs + `git clone --local`** rather than `git worktree` under the Owner's OS user (`RC-01`).
4. Decide on future Broker extensions (`POST /tasks/:id/fail`, `terminationVerifier`, `DEC-13C` `/runner/health`) only after Runner execution safety is established.
