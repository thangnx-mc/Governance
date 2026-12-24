# GOV-P1-5-FAST-STARTUP — Direct Launch & Lazy Workspace Initialization Specification

**Task ID:** `GOV-P1-5-FAST-STARTUP`  
**Revision:** `R6` (`2026-12-21`, baseline `aa3d307485e6657a513f5cbbb44dbd7a3d71b4bd`)  
**Phase:** `P1 — MVP Architecture & Vertical Slice` (Post-Acceptance Enhancement Proposal)  
**Status:** **`PROPOSED — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER AUTHORIZATION`** *(Do NOT implement until authorized)*  
**Authority:** `DEC-018`, `DEC-019`, `ADR-007`, `ADR-015`, `ADR-016`  
**Reconciliation Report:** [GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md](../../reports/GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md)  
**Backlog Consolidation:** [Future Implementation Backlog](FUTURE-IMPLEMENTATION-BACKLOG.md)

> [!NOTE]
> **R6/R7 Process Reconciliation (`GOV-PROCESS-REFORM-01`):** This specification is **frozen at `R6`** (`a4bedfe`) and will **not** be continued as a separate `R7` documentation-only task. Remaining R6/R7 considerations (distinguishing `PROCESS_EXITED_BEFORE_READY`/`WINDOW_NOT_SHOWN` vs. external `OBSERVATION_TIMEOUT`, ensuring module unavailability is never treated as proof of full app launch failure, and pending timeout/threshold decisions) are consolidated in [Future Implementation Backlog](FUTURE-IMPLEMENTATION-BACKLOG.md) for folding into a future major-Phase specification upon Owner authorization.

---

## 1. Objective

Align `Governance.V2.Desktop` and `Governance.V2.CoreClient` with the approved **Direct Launch & Fast Workspace** product direction (`DEC-018`):
1. Display `MainWindow` and a usable navigation shell immediately (`window.Show()` + `ContentRendered`), without waiting for nonessential module initialization.
2. Load only essential local Workspace state (`Dashboard` summary via `dashboard.summary`) asynchronously on startup.
3. Initialize nonessential modules lazily when opened or explicitly refreshed, isolating per-module errors so an unavailable module does not reset unrelated Dashboard health or block other tabs.
4. Establish repeatable cold-start and warm-start benchmark instrumentation measuring `osProcessStartUtc` / `appOnStartupFromOsMs` (diagnostic pre-`OnStartup` wall-clock metric), monotonic `windowShownMs`, `dashboardDataReadyMs` (diagnostic data milestone), and `dashboardReadyMs` (combined render + Dashboard readiness milestone) from `App.OnStartup` entry, plus per-module `moduleReadyMs`, alongside explicit startup outcome/error recording (`startupStatus`, `startupError`) so failed or timed-out runs never fabricate readiness timings.

---

## 2. Reconciled Seven-Module Inventory & Exact Source Changes

**Six Startup RPCs vs. Seven Workspace Navigation Areas (`[FACT]`):**
- `InitializeWorkspaceAsync()` in `WorkspaceViewModel.cs` (L149–161) currently runs **6 serial RPCs** at startup (`dashboard.summary`, `projects.list`, `tasks.list`, `evidence.list`, `mcp.status`, `activity.list`).
- **`Documents` is already lazy-only** (not called at startup). Meanwhile, `dashboard.summary` already returns `McpStatus`, `RuntimeState`, and top-20 `RecentActivity`, making eager `mcp.status` and `activity.list` at startup redundant.
- `OnNavProjects` in `MainWindow.xaml.cs` (L20) currently only sets `ActiveSection = WorkspaceSection.Projects` without lazy-loading `Projects`, and `OnNavDocuments` (`LoadSelectedProjectDocsAsync`) depends on `SelectedProject` having been populated from `Projects`.

| # | Navigation Area | ViewModel Method & Bridge RPC | Current Startup Behavior (`f06feee`) | Current `MainWindow.xaml.cs` Handler | Intended Lazy-Load Trigger & Error Isolation |
|---|---|---|---|---|---|
| **1** | **Dashboard** | `RefreshDashboardAsync()` → `dashboard.summary` | Eager (#1 of 6) | `OnNavDashboard`: sets section only | **Startup essential (async)** immediately after `window.Show()`. |
| **2** | **Projects** | `RefreshProjectsAsync()` → `projects.list` | Eager (#2 of 6) | `OnNavProjects`: sets section only *(no refresh)* | **Lazy on `OnNavProjects`** (or first `EnsureProjectsLoadedAsync()`), plus **dependency hook** in `LoadSelectedProjectDocsAsync()` so opening `Documents` first loads `Projects` if not yet loaded. |
| **3** | **Documents** | `LoadSelectedProjectDocsAsync()` → `docs.list` + `docs.read` | **Already lazy-only** (not called at startup) | `OnNavDocuments`: calls `LoadSelectedProjectDocsAsync()` | **Lazy on `OnNavDocuments`**; calls `EnsureProjectsLoadedAsync()` first if `Projects` has not loaded yet. |
| **4** | **Tasks / Kanban** | `SafeRefreshTasksAsync()` → `tasks.list` | Eager (#3 of 6) | `OnNavTasks`: calls `SafeRefreshTasksAsync()` | **Lazy on `OnNavTasks`**; isolates errors to Tasks without resetting `SystemHealth`. |
| **5** | **Local Evidence** | `SafeRefreshEvidenceAsync()` → `evidence.list` | Eager (#4 of 6) | `OnNavEvidence`: calls `SafeRefreshEvidenceAsync()` | **Lazy on `OnNavEvidence`**; isolates errors without resetting `SystemHealth`. |
| **6** | **MCP Status** | `SafeRefreshMcpStatusAsync()` → `mcp.status` | Eager (#5 of 6) *(redundant with `dashboard.summary`)* | `OnNavMcpStatus`: calls `SafeRefreshMcpStatusAsync()` | **Lazy on `OnNavMcpStatus`** (Dashboard already receives initial `McpStatus` from `dashboard.summary`). |
| **7** | **Activity** | `SafeRefreshActivityAsync()` → `activity.list` | Eager (#6 of 6) *(top-20 already in `dashboard.summary`)* | `OnNavActivity`: calls `SafeRefreshActivityAsync()` | **Lazy on `OnNavActivity`** (Dashboard already receives top-20 `RecentActivity`). |

| Exact File | Required Change |
|---|---|
| `implementation/v2/desktop/src/Governance.V2.CoreClient/ViewModels/WorkspaceViewModel.cs` | Update `InitializeWorkspaceAsync()` to load `Dashboard` essential state (`RefreshDashboardAsync`) on startup; add `EnsureProjectsLoadedAsync()` + per-module lazy-load helpers and `RefreshAllAsync()` for explicit `Refresh Workspace` button; isolate per-module errors (`RunModuleAsync`) without clearing `SystemHealth`/`CoreRuntimeHealth` on non-Dashboard module errors. |
| `implementation/v2/desktop/src/Governance.V2.Desktop/MainWindow.xaml.cs` | Update `OnNavProjects` to call `await _vm.EnsureProjectsLoadedAsync()` (or `SafeRefreshProjectsAsync()`), `OnRefreshAll` to call `RefreshAllAsync()`, and emit `ContentRendered` timestamp for `windowShownMs`. |
| `implementation/v2/desktop/src/Governance.V2.Desktop/App.xaml.cs` | Record `osProcessStartUtc` and `appOnStartupUtc` (computing diagnostic `appOnStartupFromOsMs`), start a single monotonic `Stopwatch` at `App.OnStartup` entry to measure `windowShownMs` (`MainWindow.ContentRendered`), `dashboardDataReadyMs` (Dashboard data bound & `IsBusy == false`), `dashboardReadyMs` (first point where BOTH `ContentRendered` has fired AND Dashboard data is bound with `IsBusy == false`), and per-module `moduleReadyMs`, record `startupStatus` and `startupError` (emitting `null` for unsatisfied milestones on RPC failure, timeout, or binding failure without fabricating readiness timestamps), and emit the JSON schema via optional non-invasive `--startup-metrics-out <path>` inside controlled test runs (zero login/unlock/hardware scan). |
| `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs` | Add unit tests proving: (1) startup `InitializeWorkspaceAsync()` calls `dashboard.summary` only (no eager `projects.list` / `tasks.list` / `evidence.list` / `mcp.status` / `activity.list`), (2) `Documents` ensures `Projects` is loaded when `Projects` has not loaded yet, (3) `RefreshAllAsync()` refreshes all modules on explicit user request, and (4) a failure in a non-Dashboard module does not block other tabs or overwrite unrelated `Dashboard` state. |

---

## 3. Explicit Non-Goals & Preserved Boundaries

- **No Login/Unlock Flow:** Do not add any Governance account, login, or default lock/unlock screen (`ADR-007`).
- **No Startup Resource/Hardware Scan:** Do not wire `resource-telemetry.js`, `resource-admission.js`, or model loading into `App.xaml.cs` or `core-desktop-bridge.js` startup (`ADR-015`). Resource admission remains strictly on-demand immediately before AI/model launch (`P2`, currently `ON HOLD` per `DEC-013`).
- **Preserved Security Boundaries:** Retain Windows user identity, `owner-policy.json` SID + NTFS ACLs, Core authorization/audit, explicit `MessageBox` Owner confirmation for Inbox approvals/rejections, and MCP/Task Inbox validation.
- **No Changes to:** `implementation/v2/mcp/`, `implementation/v2/core/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, or live `%LOCALAPPDATA%\Governance\v2\inbox.json`.

---

## 4. Performance Metrics, Benchmark Methodology & Acceptance Criteria

### 4.1 Separated Timing Definitions & Emitted Schema (`[NORMATIVE]`, Option A)

`MainWindowHandle != 0` alone is **NOT** sufficient evidence of a usable Workspace. Benchmarks MUST record and report separate wall-clock diagnostic and in-process monotonic measurements without summing different clock sources:

| Metric | Clock Source & Category | Precise Measurement Boundary |
|---|---|---|
| **`osProcessStartUtc`**, **`appOnStartupUtc`**, **`appOnStartupFromOsMs`** | **Diagnostic — Wall-Clock** *(non-monotonic)* | Kernel-recorded OS process creation timestamp (`Process.GetCurrentProcess().StartTime.ToUniversalTime()`, backed by Win32 `GetProcessTimes`) vs. `DateTime.UtcNow` at `App.OnStartup` entry, yielding `appOnStartupFromOsMs = (appOnStartupUtc - osProcessStartUtc).TotalMilliseconds`. Subject to OS timer granularity and wall-clock adjustments; harness `Process.Start` is NOT treated as OS process creation. **Never** summed into `windowShownMs` or `dashboardReadyMs` and **never** presented as monotonic. |
| **`windowShownMs`** | **Primary — Monotonic `Stopwatch`** | Pure in-process `System.Diagnostics.Stopwatch` elapsed ms from `App.OnStartup` entry (`0 ms`) until `MainWindow.ContentRendered` fires (WPF layout + render pass complete, not merely `MainWindowHandle != 0`); `null` if `ContentRendered` never fired. |
| **`dashboardDataReadyMs`** | **Diagnostic — Monotonic `Stopwatch`** *(Data Milestone)* | Pure in-process `System.Diagnostics.Stopwatch` elapsed ms from `App.OnStartup` entry (`0 ms`) until `RefreshDashboardAsync()` completes successfully, Dashboard summary metrics are bound, and `IsBusy == false`. *(Data-readiness milestone only; may occur before or after `MainWindow.ContentRendered`; `null` on RPC failure, timeout, binding failure, or incomplete startup.)* |
| **`dashboardReadyMs`** | **Primary — Monotonic `Stopwatch`** *(Combined Render + Dashboard Readiness)* | Pure in-process `System.Diagnostics.Stopwatch` elapsed ms from `App.OnStartup` entry (`0 ms`) to the first point at which **BOTH** conditions are satisfied: (1) `MainWindow.ContentRendered` has fired, and (2) `RefreshDashboardAsync()` succeeded with Dashboard data bound and `IsBusy == false`. Emitted **only** when `startupStatus == "READY"` (`null` otherwise). By definition (not by assuming event scheduling order), `dashboardReadyMs >= windowShownMs` and `dashboardReadyMs >= dashboardDataReadyMs` on `"READY"` runs. *(`ContentRendered` + `IsBusy == false` alone does not independently prove interactive UI button responsiveness; button responsiveness is verified explicitly by Section 4.3 item 5.)* |
| **`moduleReadyMs`** | **Per-Module — Monotonic `Stopwatch`** | Per-module `System.Diagnostics.Stopwatch` elapsed ms measured from navigation click to module data-bound completion (`projectsReadyMs`, `documentsReadyMs`, `tasksReadyMs`, `evidenceReadyMs`, `mcpStatusReadyMs`, `activityReadyMs`; `null` when a module was not opened or failed to load). |
| **`startupStatus`** | **Outcome — Categorical** | Explicit startup outcome recorded separately from timing values: `"READY"`, `"RPC_FAILED"`, `"RPC_TIMEOUT"`, `"BINDING_FAILED"`, or `"WINDOW_NOT_SHOWN"`. |
| **`startupError`** | **Outcome — Structured Error** | `null` when `startupStatus == "READY"`; otherwise `{ "code": "<stable-error-code>", "message": "<sanitized-summary>" }` identifying the failure/timeout cause. |

- **Normative Comparison & Threshold Basis:** **`windowShownMs` and `dashboardReadyMs`** (pure monotonic `App.OnStartup`-originated deltas on `"READY"` runs) are the primary Owner-facing metrics used for pre/post regression comparisons and Owner acceptance thresholds. `appOnStartupFromOsMs` (wall-clock) and `dashboardDataReadyMs` (monotonic data milestone) are reported separately for diagnosis; if an external harness ever logs a wall-clock total, it MUST be labeled explicitly as a non-monotonic diagnostic estimate. `dashboardReadyMs >= windowShownMs` and `dashboardReadyMs >= dashboardDataReadyMs` hold **by definition** on `"READY"` runs, without relying on event scheduling order.
- **Deterministic Failure & Timeout Semantics (`[NORMATIVE]`):**
  - Unsuccessful milestones MUST be emitted as `null` alongside `startupStatus` and `startupError`; instrumentation MUST NEVER fabricate a successful `dashboardDataReadyMs` or `dashboardReadyMs`.
  - No startup/RPC timeout constant is currently defined in `implementation/v2/desktop/src/**/*.cs`; the exact timeout duration is **`[PENDING OWNER/IMPLEMENTATION DECISION]`** (do not invent an unapproved timeout value).

| Failure / Timeout Scenario | `startupStatus` | `startupError` | `windowShownMs` | `dashboardDataReadyMs` | `dashboardReadyMs` |
|---|---|---|---|---|---|
| **Normal completion** | `"READY"` | `null` | Monotonic ms | Monotonic ms | Monotonic ms (`>=` both) |
| **`dashboard.summary` RPC failure** | `"RPC_FAILED"` | `{ code, message }` | Monotonic ms if `ContentRendered` fired, else `null` | `null` | `null` |
| **RPC timeout** *(timeout `[PENDING OWNER/IMPLEMENTATION DECISION]`)* | `"RPC_TIMEOUT"` | `{ code, message }` | Monotonic ms if `ContentRendered` fired, else `null` | `null` | `null` |
| **Dashboard data-binding failure** | `"BINDING_FAILED"` | `{ code, message }` | Monotonic ms if `ContentRendered` fired, else `null` | `null` | `null` |
| **`ContentRendered` fires while Dashboard unavailable** | Specific failure (`"RPC_FAILED"`, `"RPC_TIMEOUT"`, or `"BINDING_FAILED"`) | `{ code, message }` | Monotonic ms | `null` | `null` |
| **Exit/timeout before `ContentRendered`** | `"WINDOW_NOT_SHOWN"` | `{ code, message }` | `null` | `null` | `null` |

- **Exact Emitted Instrumentation Schema (`--startup-metrics-out <path>`):**

```json
{
  "startupStatus": "READY",
  "startupError": null,
  "osProcessStartUtc": "2026-12-21T00:00:00.0000000Z",
  "appOnStartupUtc": "2026-12-21T00:00:00.1200000Z",
  "appOnStartupFromOsMs": 120.0,
  "windowShownMs": 245.4,
  "dashboardDataReadyMs": 395.2,
  "dashboardReadyMs": 412.8,
  "moduleReadyMs": {
    "projectsReadyMs": null,
    "documentsReadyMs": null,
    "tasksReadyMs": null,
    "evidenceReadyMs": null,
    "mcpStatusReadyMs": null,
    "activityReadyMs": null
  }
}
```

*(On any non-`"READY"` outcome, `startupError` is `{ "code": "...", "message": "..." }` and any unsatisfied milestone — always including `dashboardReadyMs` and, for Dashboard failures/timeouts, `dashboardDataReadyMs` — is emitted as `null`.)*

### 4.2 Performance Comparability, Pre-Implementation Baseline & Statistical Methodology

- **Comparability Rule (`[NORMATIVE]`):**
  - Historical `R0` measurements (`2026-12-20T15:05:07Z`: `cold-1 = 2,198 ms`, `warm-2 = 1,228 ms`, `warm-3 = 1,201 ms` to `MainWindowHandle != 0`) are preserved unchanged as historical reference **only** and **cannot be directly compared** with `R1`/`R2` `ContentRendered` (`windowShownMs`) or `dashboardReadyMs`.
  - Before evaluating post-refactor performance, the implementation task MUST first capture a **comparable pre-implementation instrumented baseline** on the unrefactored `GOV-P1-5` startup path using the exact same `startupStatus`/`startupError` fields and three `App.OnStartup` monotonic `Stopwatch` boundaries (`windowShownMs`, `dashboardDataReadyMs`, and combined `dashboardReadyMs`, alongside diagnostic `appOnStartupFromOsMs`) and isolated environment. Do **not** claim performance improvement until comparable pre/post instrumented measurements exist.
- **Failure Inclusion & Separate Reporting Rules (`[NORMATIVE]`):**
  - Every benchmark attempt (including `RPC_FAILED`, `RPC_TIMEOUT`, `BINDING_FAILED`, and `WINDOW_NOT_SHOWN`) MUST remain visible in the benchmark dataset and MUST NOT be silently dropped from the sample record.
  - Each benchmark category (cold/warm) MUST report two separate summaries:
    1. **Attempt & Failure Summary:** `N_total`, `N_ready`, `N_failed`, overall failure rate (`N_failed / N_total`), and count breakdown by `startupStatus`.
    2. **Success-Only Latency Statistics:** Raw values and median (plus nearest-rank `p95` only when `N_ready >= 20`) computed strictly over `startupStatus == "READY"` runs for `dashboardReadyMs` and `dashboardDataReadyMs` (and over non-null `windowShownMs` runs, explicitly flagging any run where `ContentRendered` fired while Dashboard remained unavailable).
- **Cold-Start vs. Warm-Start Conditions:**
  - **Cold-start:** Zero running `GovernanceV2Desktop.exe` or `core-desktop-bridge.js` processes, fresh isolated `--data-dir` inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`, and explicit classification of **true OS cold start** (post-reboot or OS file-cache eviction) vs. **first-in-session launch** (consecutive launches in the same OS session retain warm OS/.NET file caches and are warm starts, not reproducible cold starts).
  - **Warm-start:** Consecutive launches in the same OS session after graceful `CloseMainWindow()` and `0` lingering processes.
- **Statistical Rules:**
  - **Exploratory small samples (`N >= 3` cold, `N >= 5` warm):** Report **all raw measurements and the median** only. **Do NOT present `p95` from small samples (`N < 20`) as statistically reliable.**
  - **Acceptance `p95` (if selected by Owner at the threshold gate):** Requires **`N >= 20` observations per category** using the **nearest-rank** percentile formula (`rank = ceil(0.95 * N)` on 1-based sorted values).

### 4.3 Acceptance Criteria & Owner Threshold Decision Gate

1. **Build & Automated Tests:** `dotnet build` (`Release`) `0 Warning(s), 0 Error(s)`; all `Governance.V2.Desktop.Tests` xUnit tests (including new lazy-startup, `Documents`→`Projects` dependency, and module-isolation tests) and all 6 sequential Node regression tests (`76/76`) pass inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
2. **Hard Structural Startup Invariants (Mandatory):**
   - On `"READY"` runs: `dashboardReadyMs >= windowShownMs` and `dashboardReadyMs >= dashboardDataReadyMs` (guaranteed by definition of `dashboardReadyMs` as the first point where both `MainWindow.ContentRendered` has fired and Dashboard data is bound with `IsBusy == false`, without relying on event scheduling order).
   - On non-`"READY"` runs (`RPC_FAILED`, `RPC_TIMEOUT`, `BINDING_FAILED`, `WINDOW_NOT_SHOWN`): `dashboardReadyMs` MUST be `null` (and `dashboardDataReadyMs` MUST be `null` for RPC/timeout/binding failures), `startupError` MUST be populated, and the failed run MUST remain visible in the benchmark dataset.
   - Zero synchronous network calls, zero full project scans, zero AI/model loading, and zero hardware/resource telemetry scans on startup.
3. **Separate Comparable Regression Rules (vs. Pre-Implementation Instrumented Baseline):** *(computed over `startupStatus == "READY"` runs using pure monotonic `App.OnStartup`-originated `windowShownMs` and `dashboardReadyMs`, reported alongside the separate Attempt & Failure Summary, `appOnStartupFromOsMs`, and `dashboardDataReadyMs`)*
   - **`windowShownMs`:** Median (and `p95` if `N_ready >= 20`) `<=` comparable pre-implementation instrumented `windowShownMs` baseline (no regression in UI shell render).
   - **`dashboardReadyMs`:** Median (and `p95` if `N_ready >= 20`) `<=` comparable pre-implementation instrumented `dashboardReadyMs` baseline (expected improvement once the **`5` deferred startup RPCs** — `2` redundant with `dashboard.summary`: `mcp.status`, `activity.list`; and `3` nonessential at startup: `projects.list`, `tasks.list`, `evidence.list` — are removed from the startup path, leaving only `dashboard.summary`; verified empirically only after comparable measurement). Any `N_failed > 0` blocks clean acceptance until resolved.
4. **Owner Threshold Decision Gate (Required Before Implementation Sign-Off):**
   - Provisional `[PROPOSED — PENDING OWNER THRESHOLD SIGN-OFF]` targets for Owner review (applying to `"READY"`-run primary monotonic `App.OnStartup`-originated `windowShownMs` and `dashboardReadyMs`, with failure rate, `appOnStartupFromOsMs`, and `dashboardDataReadyMs` reported separately): warm `windowShownMs` median `<= 1,500 ms` and warm `dashboardReadyMs` median `<= 2,500 ms` on the Owner's machine (`i5-12500H`). Owner must confirm or adjust exact numerical thresholds (and whether `N_ready >= 20` `p95` is required) and startup/RPC timeout policy when authorizing `GOV-P1-5-FAST-STARTUP`.
5. **CUA GUI Verification (Interactive UI Responsiveness Acceptance Test):** Background-only CUA verification confirms `MainWindow` renders cleanly on direct launch, and then independently verifies interactive navigation responsiveness by invoking UIA click/activation controls for `Projects`, `Documents`, `MCP Status`, and `Refresh Workspace`, confirming each control responds and loads its target view without blocking.

---

## 5. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `5450223` | Initial `GOV-P1-5-FAST-STARTUP-SPEC.md` created under `DEC-018` (`f06feee`). |
| `R1` | `2026-12-20` | `f06feee` | Reconciled 6 startup RPCs vs 7 Workspace navigation areas (`Documents` already lazy-only; `McpStatus`/`RecentActivity` already in `dashboard.summary`; `OnNavProjects` & `Documents`→`Projects` dependency); separated `processStartMs`, `windowShownMs` (`ContentRendered`), `dashboardReadyMs` (first usable Workspace), and per-module `moduleReadyMs`; added multi-run median/p95 benchmark methodology and Owner threshold gate; preserved `R0` baseline measurements. |
| `R2` | `2026-12-20` | `bad4099` | `GOV-DIRECT-LAUNCH-FAST-WORKSPACE-R2`: Standardized `processStartMs` at OS process creation (`t = 0`); barred direct comparison between `R0` `MainWindowHandle` and `ContentRendered`/`dashboardReadyMs`; required comparable pre-implementation instrumented baseline; separated `windowShownMs` vs `dashboardReadyMs` comparison rules; restricted small samples (`N >= 3` cold / `N >= 5` warm) to raw + median (requiring `N >= 20` nearest-rank for `p95`); defined true OS cold start vs first-in-session launch. |
| `R3` | `2026-12-20` | `e02e321` | `GOV-DIRECT-LAUNCH-FAST-WORKSPACE-R3`: Separated kernel `osProcessStartUtc` (`appOnStartupFromOsMs`) from `App.OnStartup` monotonic `Stopwatch` deltas (`windowShownDeltaMs`, `dashboardReadyDeltaMs`) without conflating harness `Process.Start`; corrected startup RPC deferral count from `4` to `5` (`2` redundant: `mcp.status`, `activity.list`; `3` nonessential: `projects.list`, `tasks.list`, `evidence.list`; retaining `dashboard.summary`). |
| `R4` | `2026-12-21` | `7f0fc21` | `GOV-P1-5-FAST-STARTUP-R4`: Adopted Option A (separate measurements): kept `osProcessStartUtc`/`appOnStartupUtc`/`appOnStartupFromOsMs` strictly as a diagnostic wall-clock metric (never summed into monotonic totals); defined `windowShownMs` and `dashboardReadyMs` as pure `App.OnStartup` monotonic `Stopwatch` deltas used for regression comparisons and Owner thresholds; removed stale `processStartMs`/`*DeltaMs` naming mismatches; specified the exact `--startup-metrics-out <path>` JSON schema. |
| `R5` | `2026-12-21` | `d82db46` | `GOV-P1-5-FAST-STARTUP-R5`: Separated `dashboardDataReadyMs` (diagnostic monotonic data-readiness milestone) from combined `dashboardReadyMs` (first monotonic point where BOTH `MainWindow.ContentRendered` has fired AND Dashboard data is bound with `IsBusy == false`); replaced the scheduling-order assumption `windowShownMs <= dashboardReadyMs` with definitional invariants `dashboardReadyMs >= windowShownMs` and `dashboardReadyMs >= dashboardDataReadyMs`; added `dashboardDataReadyMs` to the `--startup-metrics-out <path>` JSON schema and pre-implementation baseline requirement. |
| `R6` | `2026-12-21` | `aa3d307` | `GOV-P1-5-FAST-STARTUP-R6`: Defined deterministic failure/timeout measurement semantics (`startupStatus`: `READY`/`RPC_FAILED`/`RPC_TIMEOUT`/`BINDING_FAILED`/`WINDOW_NOT_SHOWN`, `startupError`, `null` for unsatisfied milestones without inventing timeout durations); required failed runs to remain visible in the dataset with separate Attempt & Failure Summary vs. Success-Only Latency Statistics; removed the unverified `(navigation buttons responsive)` assertion from `dashboardReadyMs` and made interactive navigation responsiveness an explicit CUA UI acceptance test. |
