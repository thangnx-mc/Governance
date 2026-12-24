# Phase 2 — Desktop Hardening & Assistant Runtime Specification

## 1. Identity and Authority
- **Phase ID & Title:** `Phase 2` — Desktop Hardening (Direct-Launch Fast Startup) & Local Personal Assistant Runtime (`GOV-P1-5-FAST-STARTUP`, `GOV-P2-1`–`GOV-P2-7`, & Runtime `Orchestrator + Executor`)
- **Status:** **`ON HOLD — PROPOSED / NOT AUTHORIZED FOR IMPLEMENTATION`** *(Per `DEC-013`, `Phase 2` is temporarily deferred while `Phase 1` completes; consolidation does NOT authorize implementation)*
- **Purpose:** Consolidate Desktop fast startup/lazy module initialization (`GOV-P1-5-FAST-STARTUP`), local Personal Assistant Core & runtime (`GOV-P2-1`–`GOV-P2-4`), Desktop Chat UI, Telegram channel & live calibration (`GOV-P2-5`–`GOV-P2-7`), and the initial Governance runtime `Orchestrator + Executor` foundation (`ADR-017`) into one coherent, executable Major Phase specification.
- **Scope (Ordered Internal Work Packages):**
  - **`WP-2.1` — Desktop Fast Startup & Lazy Workspace (`GOV-P1-5-FAST-STARTUP` `R6` + R6/R7):** Refactor `WorkspaceViewModel.cs`, `MainWindow.xaml.cs`, `App.xaml.cs`, and `WorkspaceViewModelTests.cs` (`1` essential `dashboard.summary` + `5` deferred startup RPCs); emit `--startup-metrics-out <path>` distinguishing all 7 startup/failure states (`windowShownMs`, `dashboardReadyMs`, `moduleReadyMs`, `dashboardDataReadyMs`, `RPC_FAILED`/`RPC_TIMEOUT`/`BINDING_FAILED`, `PROCESS_EXITED_BEFORE_READY`/`WINDOW_NOT_SHOWN`, `OBSERVATION_TIMEOUT`); comparable pre/post benchmarks + CUA UIA interactive navigation tests.
  - **`WP-2.2` — Assistant Core, `Command Contract v1`, On-Demand Runtime & Resource Admission (`GOV-P2-1`–`GOV-P2-4`):** Assistant state machine (`DISABLED..UNAVAILABLE`), canonical Conversation Store (`%LOCALAPPDATA%\Governance\v2\assistant\`), `Command Contract v1` 9-tool allowlist (`25s` timeout/`OUTCOME_UNKNOWN`, durable Core audit), on-demand local model runtime + tool loop supervised in Windows Job Object with SHA-256 verification, and production Resource Admission reusing approved Phase A `74f8317` (`5 min` idle / `<= 5s` disable unload).
  - **`WP-2.3` — Desktop Chat UI, Telegram Channel & Empirical Calibration (`GOV-P2-5`–`GOV-P2-7`):** WPF Chat module (`Enable/Disable`, `DESKTOP/TELEGRAM/AUTO`, pending-approval deep links), Telegram `getUpdates` long-polling adapter (DPAPI bot token, one-time pairing + allowlist, `offset` persistence, `15 min` offline staleness guard), and live local benchmark calibration on `i5-12500H` + `RTX 3050 Ti 4 GB`.
  - **`WP-2.4` — Runtime `Orchestrator + Executor` Foundation (`ADR-017`):** Core-mediated `Orchestrator` + `Executor` runtime interfaces under Governance Core as sole authoritative control plane, with replaceable model/provider/agent adapters decoupled from dev-time Antigravity tooling and extensible without overengineering unapproved specialized roles.
- **Explicit Authorization State:** **ON HOLD / NOT AUTHORIZED.** Requires: (a) `Phase 1` completion or explicit Owner `DEC-015` override, (b) Owner lifting `DEC-013` hold, (c) explicit Owner authorization of `Phase 2`, and (d) Owner decisions on pending `WP-2.1`–`WP-2.3` gates (Section 4).
- **Relevant Approved Decisions:** `DEC-009`, `DEC-010`, `DEC-013`, `DEC-014`, `DEC-015`, `DEC-016`, `DEC-018`, `DEC-019`, `DEC-020`, `ADR-007`, `ADR-013`, `ADR-015`, `ADR-016`, `ADR-017`, `ADR-019`, `NFR-04`.
- **Related Canonical Documents:**
  - [Phase Plan](../PHASE-PLAN.md) | [Roadmap](../ROADMAP.md) | [Future Implementation Backlog](../FUTURE-IMPLEMENTATION-BACKLOG.md)
  - [GOV-P1-5 Fast Startup Spec (`R6` Frozen Baseline)](../GOV-P1-5-FAST-STARTUP-SPEC.md)
  - [Decision Log (`REC-001`–`REC-004`)](../../decisions/DECISION-LOG.md)
  - [Target Architecture §§1.1, 3, 4](../../architecture/TARGET-ARCHITECTURE.md)
  - [GOV-P2-3 Phase A Report](../../../reports/research/GOV-P2-3-PHASE-A-REPORT.md) | [Phase B Report](../../../reports/research/GOV-P2-3-PHASE-B-REPORT.md) | [PA Research Report](../../../reports/research/GOV-PA-RESEARCH-01-REPORT.md)

---

## 2. Expected Outcomes
1. Governance Desktop renders `MainWindow` immediately on startup (`dashboard.summary` only), lazy-loads nonessential modules without blocking, and emits verifiable startup/failure metrics.
2. Governance Core owns Assistant lifecycle (`0 MB` model allocation when `DISABLED`), `Command Contract v1` 9-tool execution, and immutable audit; local model runtime starts on demand only after passing 7-category Resource Admission (`ADR-013`) inside a Windows Job Object.
3. Desktop Chat UI and outbound Telegram `getUpdates` channel share the canonical Conversation Store, and live hardware benchmarks calibrate Phase A's provisional `[ESTIMATE]` thresholds.
4. Runtime `Orchestrator + Executor` operates strictly under Governance Core control plane with replaceable adapters (`ADR-017`).

---

## 3. Requirements
- **Functional:**
  - `REQ-P2-001`: (`WP-2.1`) `InitializeWorkspaceAsync()` executes `dashboard.summary` only on startup (`5` other RPCs deferred), `Documents` ensures `Projects` loads when opened first, per-module errors stay isolated, and `--startup-metrics-out <path>` distinguishes all 7 startup/failure states (module unavailability never treated as full app launch failure when `ContentRendered` succeeded).
  - `REQ-P2-002`: (`WP-2.2`) Implement `DISABLED..UNAVAILABLE` Assistant state machine, canonical Conversation Store (`%LOCALAPPDATA%\Governance\v2\assistant\`), `Command Contract v1` 9-tool allowlist (`25s` timeout → `OUTCOME_UNKNOWN`), and fail-closed durable audit (`0 MB` allocation when `DISABLED`).
  - `REQ-P2-003`: (`WP-2.2`) Supervise on-demand local model runtime via Phase A `runtime-supervisor.js` with SHA-256 binary/GGUF verification, `/health` probe, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` cleanup, `5 min` idle unload, and `<= 5s` disable unload; reuse Phase A `resource-telemetry.js` and `resource-admission.js` with strict RAM/Commit/Pagefile/VRAM separation (`ADR-013`).
  - `REQ-P2-004`: (`WP-2.3`) Implement WPF Chat UI (`Enable/Disable`, `DESKTOP/TELEGRAM/AUTO`, status badge, pending-approval deep links) and outbound Telegram `getUpdates` adapter (DPAPI bot token, one-time pairing + allowlist, `offset` persistence, `15 min` offline staleness guard) with `0` inbound ports.
  - `REQ-P2-005`: (`WP-2.3`) Execute live local benchmark (`GOV-P2-7`) on `i5-12500H` + `RTX 3050 Ti 4 GB` and calibrate Phase A provisional `[ESTIMATE]` thresholds.
  - `REQ-P2-006`: (`WP-2.4`) Implement runtime `Orchestrator` and `Executor` interfaces with Core-mediated handoff, independent verification gate, replaceable adapters decoupled from dev-time Antigravity, and extensible role hooks without overengineering (`ADR-017`).
- **Non-Functional & Performance:**
  - `REQ-P2-007`: (`NFR-04`, `ADR-015`) Zero synchronous network calls, zero full project scans, zero AI/model loading, and zero Resource Admission/hardware telemetry scans on Desktop app startup; never sum wall-clock `appOnStartupFromOsMs` with monotonic `Stopwatch` deltas; retain failed benchmark runs in dataset.
- **Security & Protected State:**
  - `REQ-P2-008`: Core retains sole authority over task lifecycle, authorization, Owner approvals (`owner-policy.json` SID + explicit Desktop `MessageBox` confirmation; neither Assistant, Telegram, `Orchestrator`, nor `Executor` can bypass Core), zero plaintext secrets (`NFR-02`), and frozen v1 / `implementation/broker/state/` / `C:\PROJECT\broker-test` / `R0` measurements (`2,198`/`1,228`/`1,201`) remain untouched.

---

## 4. Dependencies and Prerequisites
- **Completed Prerequisites:** `GOV-P1-1..3`, `GOV-CUA-INTEGRATION-01` (`04e0a5b`), `GOV-P1-5` (`ac48638`, `DEC-016`), `GOV-P2-3 Phase A` (`74f8317`, `OWNER APPROVED`).
- **Blocking Prerequisites & Unresolved Owner Decisions:**
  1. `Phase 1` completion (`DEC-015`) or explicit Owner decision permitting `WP-2.1` (`GOV-P1-5-FAST-STARTUP`) earlier.
  2. Owner lifting `DEC-013` (`P2 ON HOLD`) and authorizing `Phase 2`.
  3. **`WP-2.1` Decisions:** Exact `RPC_TIMEOUT` and `OBSERVATION_TIMEOUT` durations; confirmation of provisional warm-start median thresholds (`windowShownMs <= 1,500 ms`, `dashboardReadyMs <= 2,500 ms`) and `N_ready >= 20` `p95` requirement.
  4. **`WP-2.2` / `WP-2.3` Decisions:** Closure of `GOV-P2-3 Phase B` (`497c232`) and Owner decisions on `REC-001` (minimal native loop vs. Hermes), `REC-002` (`llama.cpp` CUDA 12.4 + `Qwen3-1.7B`), `REC-003` (Telegram routing & `15 min` guard), and `REC-004`.

---

## 5. Implementation Boundaries
- **Agent May Change:** `WorkspaceViewModel.cs`, `MainWindow.xaml.cs`, `App.xaml.cs`, `WorkspaceViewModelTests.cs`, `implementation/v2/assistant/`, `implementation/v2/core/` orchestration contracts (within approved `Phase 2` scope), Desktop Chat UI, and `reports/p2/` evidence.
- **Must Remain Unchanged:** Frozen v1 `implementation/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, live `inbox.json` (except isolated/authorized test flows), `GOV-P1-1..3` security invariants, and historical `R0` measurements (`2,198`/`1,228`/`1,201`).
- **Prohibited Operations:** Downloading models/runtimes without Owner authorization, enabling shell/code execution for Assistant, wiring Resource Admission into app startup (`ADR-015`), allowing `Orchestrator`/`Executor`/Telegram to bypass Core approvals, or intermediate remote Git pushes.
- **Escalation Conditions:** Hardware `RESOURCE_BLOCKED` across all candidate models during `WP-2.3`; inability to meet Owner startup thresholds; any security boundary or paid dependency conflict.

---

## 6. Acceptance Criteria
- `REQ-P2-001`: `dotnet build` (`Release`) `0 Warning(s), 0 Error(s)`; xUnit + `76/76`+ sequential Node tests pass; `--startup-metrics-out` schema, `7` startup/failure states, separated clocks, failure-visible dataset, comparable pre/post thresholds, and CUA UIA interactive navigation responsiveness pass.
- `REQ-P2-002`: Assistant state machine (`0 MB` disabled), canonical Conversation Store, `Command Contract v1` 9-tool allowlist, `25s` timeout → `OUTCOME_UNKNOWN`, and fail-closed durable audit pass automated/fault-injection tests.
- `REQ-P2-003`: Production Resource Admission reuses Phase A (`25/25` pass), enforces strict RAM/Commit/Pagefile/VRAM separation (`ADR-013`), verifies SHA-256 hashes, supervises runtime in Windows Job Object, and unloads within `<= 5s` on disable / `5 min` idle.
- `REQ-P2-004`: Desktop Chat UI xUnit + background-only CUA UIA tests pass; Telegram `getUpdates` tests pass DPAPI storage, unauthorized `userId/chatId` rejection, `offset` replay guard, `15 min` staleness guard, and `0` inbound listening ports.
- `REQ-P2-005`: Live local benchmark (`GOV-P2-7`) completes on Owner hardware with recorded raw JSON telemetry and calibrated admission thresholds in `reports/p2/`.
- `REQ-P2-006`: Integration tests prove Core-mediated `Orchestrator` → `Executor` → independent verification loop, two interchangeable adapters pass identical contract tests, extensible role hooks exist without overengineering, and runtime is decoupled from dev-time Antigravity.
- `REQ-P2-007`: Startup-path audit and tests prove zero network calls, zero full project scans, zero AI/model loading, and zero Resource Admission hooks on Desktop startup (`NFR-04`, `ADR-015`).
- `REQ-P2-008`: Negative security tests prove Assistant, Telegram, `Orchestrator`, and `Executor` cannot grant permissions or approve Inbox items bypassing Core/Desktop confirmation; `0` leaked secrets; protected state & `R0` measurements untouched.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P2-001` | `dotnet test`, fault-injection, cold/warm benchmarks & CUA UIA | Benchmark JSONs, Attempt/Success summaries, CUA logs | `reports/p2/evidence/wp21/` |
| `REQ-P2-002` | Node unit, `Command Contract v1` & audit fail-closed tests | State machine, 9-tool & `25s` timeout pass logs | `reports/p2/evidence/wp22/` |
| `REQ-P2-003` | Phase A (`25/25`) + Job Object + SHA-256 + unload tests | Admission, SHA-256, Job cleanup & `<= 5s` unload logs | `reports/p2/evidence/wp22/` |
| `REQ-P2-004` | xUnit + CUA UIA + Telegram DPAPI/security/port tests | Chat CUA screenshots, Telegram test logs, `0` ports | `reports/p2/evidence/wp23/` |
| `REQ-P2-005` | Live benchmark execution on `i5-12500H` + `RTX 3050 Ti 4 GB` | Raw telemetry JSON + calibrated threshold table | `reports/p2/PHASE-2-BENCHMARK-REPORT.md` |
| `REQ-P2-006` | `Orchestrator`/`Executor` integration & dual-adapter swap tests | State transition logs & adapter contract pass | `reports/p2/evidence/wp24/` |
| `REQ-P2-007` | Startup call-graph & `NFR-04` / `ADR-015` invariant check | Zero network/scan/AI/admission hooks on startup | Completion report |
| `REQ-P2-008` | Negative bypass tests + secret scan + `git diff` + `Test-Path` | Bypass rejected; `0` secrets; protected state & `R0` intact | Completion report |

---

## 8. Failure Handling and Recovery
- **Startup Observation / RPC Failure:** Classify `OBSERVATION_TIMEOUT` vs. `WINDOW_NOT_SHOWN` vs. `RPC_TIMEOUT`, keep failed runs in dataset, never fabricate readiness timestamps.
- **Admission `RESOURCE_BLOCKED` / Runtime Crash / Telegram Drop:** Fail closed (`UNAVAILABLE`), terminate Job Object child tree (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), preserve Core & Desktop operation when Assistant/Telegram is unavailable.
- **Checkpoints & Rollback:** Local checkpoints only (zero intermediate remote pushes); escalate if thresholds or hardware limits cannot be satisfied.

---

## 9. Completion Report
Final Phase completion report (`reports/p2/PHASE-2-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, parent SHA, `WP-2.1`–`WP-2.4` evidence paths, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P2-001` | `WP-2.1` fast startup, 7 states, benchmarks & CUA UIA pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-002` | `WP-2.2` Assistant Core, `Command Contract v1` & durable audit | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-003` | `WP-2.2` Resource Admission reuse, SHA-256, Job Object & unload | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-004` | `WP-2.3` Desktop Chat UI, CUA UIA & Telegram security pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-005` | `WP-2.3` Live local benchmark & threshold calibration complete | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-006` | `WP-2.4` Runtime `Orchestrator + Executor` & adapter swap pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-007` | `NFR-04` / `ADR-015` startup invariants & clock separation preserved | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P2-008` | Core authority, secret hygiene, protected state & `R0` preserved | `PASS/FAIL/BLOCKED` | Evidence path | Method |
