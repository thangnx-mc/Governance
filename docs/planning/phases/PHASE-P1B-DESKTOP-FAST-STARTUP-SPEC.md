# PHASE-P1B — Desktop Direct-Launch Fast Startup & Lazy Workspace Specification

## 1. Identity and Authority
- **Phase ID & Title:** `PHASE-P1B` — Desktop Direct-Launch Fast Startup, Lazy Module Initialization & Benchmark Instrumentation
- **Status:** **`PROPOSED — NOT AUTHORIZED FOR IMPLEMENTATION`**
- **Purpose:** Consolidate `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R6` frozen baseline) and all R6/R7 findings into an executable major-Phase specification so `Governance.V2.Desktop` displays `MainWindow` immediately, loads only `dashboard.summary` on startup, lazy-initializes nonessential modules, and emits deterministic startup/failure telemetry.
- **Scope:**
  1. Refactor `WorkspaceViewModel.cs`, `MainWindow.xaml.cs`, `App.xaml.cs`, and `WorkspaceViewModelTests.cs` per `R6` spec.
  2. Defer `5` startup RPCs (`2` redundant: `mcp.status`, `activity.list`; `3` nonessential: `projects.list`, `tasks.list`, `evidence.list`), retaining `1` essential startup RPC (`dashboard.summary`).
  3. Capture comparable pre-implementation instrumented baseline on unrefactored `GOV-P1-5`, then post-refactor cold/warm benchmarks using `--startup-metrics-out <path>`.
  4. Execute background-only CUA UIA interactive navigation responsiveness verification.
- **Explicit Authorization State:** **NOT AUTHORIZED.** Requires Owner authorization of `PHASE-P1B` plus Owner resolution of the pending timeout durations and numerical threshold gate (`Section 4`).
- **Relevant Approved Decisions:** `DEC-016`, `DEC-018`, `DEC-019`, `ADR-007`, `ADR-015`, `ADR-016`, `NFR-04`.
- **Related Canonical Documents:**
  - [GOV-P1-5 Fast Startup Spec (`R6` Frozen Baseline)](../GOV-P1-5-FAST-STARTUP-SPEC.md)
  - [Future Implementation Backlog](../FUTURE-IMPLEMENTATION-BACKLOG.md)
  - [Product Requirements](../../product/PRODUCT-REQUIREMENTS.md)
  - [Target Architecture §1.1](../../architecture/TARGET-ARCHITECTURE.md)
  - [Development Workflow](../../operations/DEVELOPMENT-WORKFLOW.md)

---

## 2. Expected Outcomes
1. `MainWindow` renders (`ContentRendered`) immediately without waiting for `projects.list`, `tasks.list`, `evidence.list`, `mcp.status`, or `activity.list`.
2. Opening `Documents` before `Projects` triggers `EnsureProjectsLoadedAsync()` cleanly; `RefreshAllAsync()` refreshes all modules on explicit user request; a non-Dashboard module error isolates to that module without resetting `SystemHealth`/`CoreRuntimeHealth`.
3. `--startup-metrics-out <path>` emits separated wall-clock diagnostic (`osProcessStartUtc`, `appOnStartupUtc`, `appOnStartupFromOsMs`) and pure monotonic `Stopwatch` metrics (`windowShownMs`, `dashboardDataReadyMs`, `dashboardReadyMs`, `moduleReadyMs`) plus `startupStatus` and `startupError`.
4. Comparable pre/post instrumented benchmarks and CUA UIA interactive navigation tests pass inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.

---

## 3. Requirements
- **Functional:**
  - `REQ-P1B-001`: `InitializeWorkspaceAsync()` executes `dashboard.summary` only on startup (`5` other RPCs deferred to lazy navigation / `RefreshAllAsync()`).
  - `REQ-P1B-002`: `OnNavProjects` lazy-loads `Projects`; `LoadSelectedProjectDocsAsync()` calls `EnsureProjectsLoadedAsync()` if `Projects` is unloaded; per-module errors stay isolated.
  - `REQ-P1B-003`: Distinguish all 7 startup/readiness/failure states without conflation: (1) `windowShownMs` (`ContentRendered`), (2) `dashboardReadyMs` (combined `ContentRendered` + Dashboard bound & `IsBusy == false`), (3) `moduleReadyMs`, (4) `dashboardDataReadyMs`, (5) module/Dashboard `RPC_FAILED`/`RPC_TIMEOUT`/`BINDING_FAILED` (never treated as full app launch failure when `ContentRendered` succeeded), (6) `PROCESS_EXITED_BEFORE_READY`/`WINDOW_NOT_SHOWN`, and (7) external `OBSERVATION_TIMEOUT`.
- **Non-Functional & Performance:**
  - `REQ-P1B-004`: Zero synchronous network calls, zero full project scans, zero AI/model loading, and zero hardware/resource telemetry scans on startup (`NFR-04`).
  - `REQ-P1B-005`: Never sum wall-clock `appOnStartupFromOsMs` with monotonic `Stopwatch` deltas; never fabricate `dashboardDataReadyMs` or `dashboardReadyMs` (`null` on failure); retain failed runs in dataset with separate Attempt & Failure Summary vs. Success-Only Latency Statistics.
- **Architectural & Security:**
  - `REQ-P1B-006`: Preserve no-login/no-unlock direct launch (`ADR-007`), `owner-policy.json` SID + NTFS ACLs, Core audit, and explicit `MessageBox` Owner approval confirmation.

---

## 4. Dependencies and Prerequisites
- **Completed Prerequisites:** `GOV-P1-5` (`ac48638`, `OWNER ACCEPTED & CLOSED` via `DEC-016`); `GOV-CUA-INTEGRATION-01` (`04e0a5b`).
- **Technical Independence vs. `DEC-015` Governance Ordering (`[FACT]`):** `PHASE-P1B` has **no technical dependency** on `PHASE-P1-CLOSE` (`GOV-P1-0`, `GOV-P1-4`, or `implementation/v2/mcp/`). However, `DEC-015` directs completing `P1` strictly in Phase Plan order (`P1-5` → `P1-0`/`P1-4` → `P1` Exit Review) and does **not** explicitly permit `PHASE-P1B` to execute before `P1` Exit. Therefore, `DEC-015` order is preserved (`PHASE-P1-CLOSE` / `P1` Exit first), and executing `PHASE-P1B` before `P1` Exit is **`PENDING EXPLICIT OWNER DECISION`** alongside the pending timeout/threshold decisions below.
- **Pending Decisions Required Before Execution (`[PENDING OWNER DECISION]`):**
  1. Exact `dashboard.summary` `RPC_TIMEOUT` and external harness `OBSERVATION_TIMEOUT` durations (zero timeout constants exist in current C# source).
  2. Confirmation/adjustment of provisional `[PROPOSED]` warm-start median thresholds (`windowShownMs <= 1,500 ms`, `dashboardReadyMs <= 2,500 ms` on `i5-12500H`) and whether `N_ready >= 20` nearest-rank `p95` is required.
  3. Explicit Owner authorization of `PHASE-P1B`.

---

## 5. Implementation Boundaries
- **Agent May Change:** `WorkspaceViewModel.cs`, `MainWindow.xaml.cs`, `App.xaml.cs`, `WorkspaceViewModelTests.cs`, and `PHASE-P1B` completion/benchmark reports.
- **Must Remain Unchanged:** `implementation/v2/mcp/`, `implementation/v2/core/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, live `%LOCALAPPDATA%\Governance\v2\inbox.json`, and historical `R0` measurements (`2,198 ms`, `1,228 ms`, `1,201 ms`).
- **Prohibited Operations:** Adding login/unlock screen, wiring `resource-telemetry.js`/`resource-admission.js` into startup (`ADR-015`), fabricating timeouts/metrics, dropping failed benchmark runs, or intermediate remote Git pushes.
- **Allowed Internal Refactoring:** Private helper methods (`RunModuleAsync`, `EnsureProjectsLoadedAsync`) inside the 4 named files.
- **Escalation Conditions:** Pre-refactor vs. post-refactor `windowShownMs` regression; inability to meet Owner-approved thresholds without altering Core contracts.

---

## 6. Acceptance Criteria
- `REQ-P1B-001`: `dotnet build` (`Release`) succeeds with `0 Warning(s), 0 Error(s)`; `InitializeWorkspaceAsync()` executes `dashboard.summary` only on startup (`5` other RPCs deferred), and all `Governance.V2.Desktop.Tests` xUnit + `76/76` sequential Node regression tests pass inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
- `REQ-P1B-002`: Unit tests and background-only CUA UIA tests verify `OnNavProjects` lazy-loads `Projects`, `LoadSelectedProjectDocsAsync()` calls `EnsureProjectsLoadedAsync()` when `Projects` is unloaded, per-module errors stay isolated, and interactive invocation of `Projects`, `Documents`, `MCP Status`, and `Refresh Workspace` responds without blocking.
- `REQ-P1B-003`: `--startup-metrics-out <path>` schema emits `startupStatus`, `startupError`, `osProcessStartUtc`, `appOnStartupUtc`, `appOnStartupFromOsMs`, `windowShownMs`, `dashboardDataReadyMs`, `dashboardReadyMs`, and `moduleReadyMs`, distinguishing all 7 startup/readiness/failure states (`RPC_FAILED`, `RPC_TIMEOUT`, `BINDING_FAILED`, `PROCESS_EXITED_BEFORE_READY`/`WINDOW_NOT_SHOWN`, and `OBSERVATION_TIMEOUT`), with module unavailability never treated as full app launch failure when `ContentRendered` succeeded.
- `REQ-P1B-004`: Startup-path audit and tests verify zero synchronous network calls, zero full project scans, zero AI/model loading, and zero hardware/resource telemetry scans on startup (`NFR-04`).
- `REQ-P1B-005`: Pre-implementation instrumented baseline and post-refactor benchmarks never sum wall-clock `appOnStartupFromOsMs` with monotonic `Stopwatch` deltas, never fabricate `dashboardDataReadyMs`/`dashboardReadyMs` (`null` on failure), retain failed runs in the dataset with separate Attempt & Failure Summary vs. Success-Only Latency Statistics, and meet Owner-approved thresholds with `N_failed == 0`.
- `REQ-P1B-006`: Zero changes to no-login/no-unlock direct launch (`ADR-007`), `owner-policy.json` SID + NTFS ACLs, Core audit, explicit `MessageBox` Owner confirmation, protected state, or historical `R0` measurements.

---

## 7. Verification and Evidence
| Requirement ID | Verification Method | Expected Evidence | Location / Format |
|---|---|---|---|
| `REQ-P1B-001` | `dotnet build -c Release`, `dotnet test`, sequential Node suite | `0` warnings/errors; xUnit + `76/76` Node pass | Completion report + test logs |
| `REQ-P1B-002` | xUnit module-isolation tests + background-only CUA UIA run | Lazy-load tests + CUA audit JSONL & screenshots | `WorkspaceViewModelTests.cs` + `reports/p1/evidence/phase-p1b/cua/` |
| `REQ-P1B-003` | Schema inspection + fault-injection tests | Valid JSON for `READY`, `RPC_FAILED`, `RPC_TIMEOUT`, `BINDING_FAILED`, `WINDOW_NOT_SHOWN`, `OBSERVATION_TIMEOUT` | `WorkspaceViewModelTests.cs` + sample JSONs |
| `REQ-P1B-004` | Startup call-graph & `NFR-04` invariant check | Zero network/scan/AI/telemetry calls on startup | Completion report |
| `REQ-P1B-005` | Isolated `--data-dir` cold/warm benchmark harness | Raw runs, Attempt & Failure Summary, Success-Only medians/`p95` | `reports/p1/evidence/phase-p1b/` |
| `REQ-P1B-006` | `git diff --name-only` + `Test-Path` on protected state | Only authorized files changed; `R0` intact; `AFTER_COUNT=0` | Completion report |

---

## 8. Failure Handling and Recovery
- **Benchmark Observation Timeout:** Classify explicitly as `OBSERVATION_TIMEOUT` (distinct from `PROCESS_EXITED_BEFORE_READY` and internal `RPC_TIMEOUT`), terminate test process cleanly, retain record in dataset.
- **Regression / Threshold Miss:** Diagnose via `dashboardDataReadyMs` vs. `windowShownMs` vs. `appOnStartupFromOsMs`; rollback or refine lazy init locally before pushing; escalate if threshold cannot be met within approved design.

---

## 9. Completion Report
Final Phase completion report (`reports/p1/PHASE-P1B-COMPLETION-REPORT.md`) MUST include baseline/final SHAs, pre/post benchmark tables, Attempt & Failure Summary, Success-Only Latency Statistics, CUA evidence paths, and the mandatory traceability matrix:

| Requirement ID | Acceptance Criterion | Result | Evidence Reference | Verification |
|---|---|---|---|---|
| `REQ-P1B-001` | Startup `dashboard.summary` only + Build/xUnit/`76/76` Node pass | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1B-002` | Lazy `Projects`/`Documents`, module isolation & CUA UIA responsiveness | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1B-003` | 7 startup/failure states & `--startup-metrics-out` schema verified | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1B-004` | Zero synchronous network/scan/AI/telemetry calls on startup | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1B-005` | Separated clocks, failure-visible dataset & Owner benchmark thresholds met | `PASS/FAIL/BLOCKED` | Evidence path | Method |
| `REQ-P1B-006` | `ADR-007` direct launch, protected state & `R0` measurements preserved | `PASS/FAIL/BLOCKED` | Evidence path | Method |
