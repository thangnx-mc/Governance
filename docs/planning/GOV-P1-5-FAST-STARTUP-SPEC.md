# GOV-P1-5-FAST-STARTUP — Direct Launch & Lazy Workspace Initialization Specification

**Task ID:** `GOV-P1-5-FAST-STARTUP`  
**Revision:** `R3` (`2026-12-20`, baseline `e02e3217a0ca6f51a9d33c6702d18ee6260ffa2f`)  
**Phase:** `P1 — MVP Architecture & Vertical Slice` (Post-Acceptance Enhancement Proposal)  
**Status:** **`PROPOSED — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER AUTHORIZATION`** *(Do NOT implement until authorized)*  
**Authority:** `DEC-018`, `ADR-007`, `ADR-015`, `NFR-04`  
**Reconciliation Report:** [GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md](../../reports/GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md)

---

## 1. Objective

Align `Governance.V2.Desktop` and `Governance.V2.CoreClient` with the approved **Direct Launch & Fast Workspace** product direction (`DEC-018`):
1. Display `MainWindow` and a usable navigation shell immediately (`window.Show()` + `ContentRendered`), without waiting for nonessential module initialization.
2. Load only essential local Workspace state (`Dashboard` summary via `dashboard.summary`) asynchronously on startup.
3. Initialize nonessential modules lazily when opened or explicitly refreshed, isolating per-module errors so an unavailable module does not reset unrelated Dashboard health or block other tabs.
4. Establish repeatable cold-start and warm-start benchmark instrumentation measuring `processStartMs`, `windowShownMs`, `dashboardReadyMs`, and per-module `moduleReadyMs` separately.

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
| `implementation/v2/desktop/src/Governance.V2.Desktop/App.xaml.cs` | Capture high-resolution `Stopwatch` timestamps from process entry (`processStartMs`), `MainWindow.ContentRendered` (`windowShownMs`), `dashboardReadyMs`, and per-module `moduleReadyMs` via optional non-invasive `--startup-metrics-out <path>` inside controlled test runs (zero login/unlock/hardware scan). |
| `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs` | Add unit tests proving: (1) startup `InitializeWorkspaceAsync()` calls `dashboard.summary` only (no eager `projects.list` / `tasks.list` / `evidence.list` / `mcp.status` / `activity.list`), (2) `Documents` ensures `Projects` is loaded when `Projects` has not loaded yet, (3) `RefreshAllAsync()` refreshes all modules on explicit user request, and (4) a failure in a non-Dashboard module does not block other tabs or overwrite unrelated `Dashboard` state. |

---

## 3. Explicit Non-Goals & Preserved Boundaries

- **No Login/Unlock Flow:** Do not add any Governance account, login, or default lock/unlock screen (`ADR-007`).
- **No Startup Resource/Hardware Scan:** Do not wire `resource-telemetry.js`, `resource-admission.js`, or model loading into `App.xaml.cs` or `core-desktop-bridge.js` startup (`ADR-015`). Resource admission remains strictly on-demand immediately before AI/model launch (`P2`, currently `ON HOLD` per `DEC-013`).
- **Preserved Security Boundaries:** Retain Windows user identity, `owner-policy.json` SID + NTFS ACLs, Core authorization/audit, explicit `MessageBox` Owner confirmation for Inbox approvals/rejections, and MCP/Task Inbox validation.
- **No Changes to:** `implementation/v2/mcp/`, `implementation/v2/core/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, or live `%LOCALAPPDATA%\Governance\v2\inbox.json`.

---

## 4. Performance Metrics, Benchmark Methodology & Acceptance Criteria

### 4.1 Separated Timing Definitions (`[NORMATIVE]`)

`MainWindowHandle != 0` alone is **NOT** sufficient evidence of a usable Workspace. Benchmarks MUST record and report four distinct stages:

| Metric | Precise Measurement Boundary |
|---|---|
| **`osProcessStartUtc` & `appOnStartupFromOsMs`** | Kernel-recorded OS process creation timestamp (`Process.GetCurrentProcess().StartTime.ToUniversalTime()`, backed by Win32 `GetProcessTimes`). At `App.OnStartup` entry, record `appOnStartupFromOsMs = (DateTime.UtcNow - osProcessStartUtc).TotalMilliseconds` as a diagnostic milestone. *(Explicitly separated from the in-process monotonic `Stopwatch` and subject to OS wall-clock granularity; harness `Process.Start` is NOT treated as OS process creation.)* |
| **`monotonicOrigin` (`0 ms` in-app)** | Single monotonic `System.Diagnostics.Stopwatch` started at `App.OnStartup` entry, providing clock-skew-free internal deltas `windowShownDeltaMs` (`ContentRendered`) and `dashboardReadyDeltaMs` (`RefreshDashboardAsync()` bound & `IsBusy == false`). |
| **`windowShownMs`** | Consistent total elapsed ms from `osProcessStartUtc` until `MainWindow.ContentRendered` fires (`appOnStartupFromOsMs + windowShownDeltaMs`), always reported alongside `appOnStartupFromOsMs` and `windowShownDeltaMs` (WPF layout + render pass complete, not merely `MainWindowHandle != 0`). |
| **`dashboardReadyMs`** | **Precise definition of First Usable Workspace:** consistent total elapsed ms from `osProcessStartUtc` until `RefreshDashboardAsync()` completes, Dashboard summary metrics are bound, `IsBusy == false`, and navigation buttons are responsive (`appOnStartupFromOsMs + dashboardReadyDeltaMs`), always reported alongside `dashboardReadyDeltaMs`. |
| **`moduleReadyMs`** | Per-module monotonic `Stopwatch` elapsed ms measured from navigation click to module data-bound completion (`projectsReadyMs`, `documentsReadyMs`, `tasksReadyMs`, `evidenceReadyMs`, `mcpStatusReadyMs`, `activityReadyMs`). |

### 4.2 Performance Comparability, Pre-Implementation Baseline & Statistical Methodology

- **Comparability Rule (`[NORMATIVE]`):**
  - Historical `R0` measurements (`2026-12-20T15:05:07Z`: `cold-1 = 2,198 ms`, `warm-2 = 1,228 ms`, `warm-3 = 1,201 ms` to `MainWindowHandle != 0`) are preserved unchanged as historical reference **only** and **cannot be directly compared** with `R1`/`R2` `ContentRendered` (`windowShownMs`) or `dashboardReadyMs`.
  - Before evaluating post-refactor performance, the implementation task MUST first capture a **comparable pre-implementation instrumented baseline** on the unrefactored `GOV-P1-5` startup path using the exact same `processStartMs` → `windowShownMs` (`ContentRendered`) and `dashboardReadyMs` boundaries and isolated environment. Do **not** claim performance improvement until comparable pre/post instrumented measurements exist.
- **Cold-Start vs. Warm-Start Conditions:**
  - **Cold-start:** Zero running `GovernanceV2Desktop.exe` or `core-desktop-bridge.js` processes, fresh isolated `--data-dir` inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`, and explicit classification of **true OS cold start** (post-reboot or OS file-cache eviction) vs. **first-in-session launch** (consecutive launches in the same OS session retain warm OS/.NET file caches and are warm starts, not reproducible cold starts).
  - **Warm-start:** Consecutive launches in the same OS session after graceful `CloseMainWindow()` and `0` lingering processes.
- **Statistical Rules:**
  - **Exploratory small samples (`N >= 3` cold, `N >= 5` warm):** Report **all raw measurements and the median** only. **Do NOT present `p95` from small samples (`N < 20`) as statistically reliable.**
  - **Acceptance `p95` (if selected by Owner at the threshold gate):** Requires **`N >= 20` observations per category** using the **nearest-rank** percentile formula (`rank = ceil(0.95 * N)` on 1-based sorted values).

### 4.3 Acceptance Criteria & Owner Threshold Decision Gate

1. **Build & Automated Tests:** `dotnet build` (`Release`) `0 Warning(s), 0 Error(s)`; all `Governance.V2.Desktop.Tests` xUnit tests (including new lazy-startup, `Documents`→`Projects` dependency, and module-isolation tests) and all 6 sequential Node regression tests (`76/76`) pass inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
2. **Hard Structural Startup Invariants (Mandatory):**
   - `windowShownMs <= dashboardReadyMs` (window renders before Dashboard async load finishes).
   - Zero synchronous network calls, zero full project scans, zero AI/model loading, and zero hardware/resource telemetry scans on startup.
3. **Separate Comparable Regression Rules (vs. Pre-Implementation Instrumented Baseline):**
   - **`windowShownMs`:** Median (and `p95` if `N >= 20`) `<=` comparable pre-implementation instrumented `windowShownMs` baseline (no regression in UI shell render).
   - **`dashboardReadyMs`:** Median (and `p95` if `N >= 20`) `<=` comparable pre-implementation instrumented `dashboardReadyMs` baseline (expected improvement once the **`5` deferred startup RPCs** — `2` redundant with `dashboard.summary`: `mcp.status`, `activity.list`; and `3` nonessential at startup: `projects.list`, `tasks.list`, `evidence.list` — are removed from the startup path, leaving only `dashboard.summary`; verified empirically only after comparable measurement).
4. **Owner Threshold Decision Gate (Required Before Implementation Sign-Off):**
   - Provisional `[PROPOSED — PENDING OWNER THRESHOLD SIGN-OFF]` targets for Owner review: warm `windowShownMs` median `<= 1,500 ms` and warm `dashboardReadyMs` median `<= 2,500 ms` on the Owner's machine (`i5-12500H`). Owner must confirm or adjust exact numerical thresholds (and whether `N >= 20` `p95` is required) when authorizing `GOV-P1-5-FAST-STARTUP`.
5. **CUA GUI Verification:** Background-only CUA verification confirms `MainWindow` renders cleanly on direct launch and lazy navigation loads `Projects`, `Documents`, `MCP Status`, and `Refresh Workspace` without blocking.

---

## 5. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `5450223` | Initial `GOV-P1-5-FAST-STARTUP-SPEC.md` created under `DEC-018` (`f06feee`). |
| `R1` | `2026-12-20` | `f06feee` | Reconciled 6 startup RPCs vs 7 Workspace navigation areas (`Documents` already lazy-only; `McpStatus`/`RecentActivity` already in `dashboard.summary`; `OnNavProjects` & `Documents`→`Projects` dependency); separated `processStartMs`, `windowShownMs` (`ContentRendered`), `dashboardReadyMs` (first usable Workspace), and per-module `moduleReadyMs`; added multi-run median/p95 benchmark methodology and Owner threshold gate; preserved `R0` baseline measurements. |
| `R2` | `2026-12-20` | `bad4099` | `GOV-DIRECT-LAUNCH-FAST-WORKSPACE-R2`: Standardized `processStartMs` at OS process creation (`t = 0`); barred direct comparison between `R0` `MainWindowHandle` and `ContentRendered`/`dashboardReadyMs`; required comparable pre-implementation instrumented baseline; separated `windowShownMs` vs `dashboardReadyMs` comparison rules; restricted small samples (`N >= 3` cold / `N >= 5` warm) to raw + median (requiring `N >= 20` nearest-rank for `p95`); defined true OS cold start vs first-in-session launch. |
| `R3` | `2026-12-20` | `e02e321` | `GOV-DIRECT-LAUNCH-FAST-WORKSPACE-R3`: Separated kernel `osProcessStartUtc` (`appOnStartupFromOsMs`) from `App.OnStartup` monotonic `Stopwatch` deltas (`windowShownDeltaMs`, `dashboardReadyDeltaMs`) without conflating harness `Process.Start`; corrected startup RPC deferral count from `4` to `5` (`2` redundant: `mcp.status`, `activity.list`; `3` nonessential: `projects.list`, `tasks.list`, `evidence.list`; retaining `dashboard.summary`). |
