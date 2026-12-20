# GOV-P1-5-FAST-STARTUP — Direct Launch & Lazy Workspace Initialization Specification

**Task ID:** `GOV-P1-5-FAST-STARTUP`  
**Revision:** `R1` (`2026-12-20`, baseline `f06feeef4effc37ae75ad32626e215c8f54be261`)  
**Phase:** `P1 — MVP Architecture & Vertical Slice` (Post-Acceptance Enhancement)  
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
| **`processStartMs`** | `0 ms` reference at `App` entry (`Stopwatch.GetTimestamp()` at start of `OnStartup` / process spawn delta). |
| **`windowShownMs`** | Elapsed ms until `MainWindow.ContentRendered` fires with interactive navigation shell visible (WPF layout + render pass complete, not merely `MainWindowHandle != 0`). |
| **`dashboardReadyMs`** | **Precise definition of First Usable Workspace:** elapsed ms until `RefreshDashboardAsync()` completes, Dashboard summary metrics are bound, `IsBusy == false`, and navigation buttons are responsive. |
| **`moduleReadyMs`** | Per-module elapsed ms measured independently on first lazy navigation (`projectsReadyMs`, `documentsReadyMs`, `tasksReadyMs`, `evidenceReadyMs`, `mcpStatusReadyMs`, `activityReadyMs`). |

### 4.2 Repeatable Cold / Warm Benchmark Methodology & Baseline Reference

- **Environment:** Installed `%LOCALAPPDATA%\Governance\v2\app\GovernanceV2Desktop.exe` with isolated `--data-dir` inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\` (`BEFORE_COUNT=0`, `AFTER_COUNT=0`).
- **Run Counts & Statistics:**
  - **Cold-start (`N >= 3`):** Separate launches distinguishing first-in-session cold start from subsequent runs (recording min, median, p95, max).
  - **Warm-start (`N >= 5`):** Consecutive launches after graceful `CloseMainWindow()` (recording min, median, p95, max for `windowShownMs`, `dashboardReadyMs`, and per-module `moduleReadyMs`).
- **Preserved `R0` Historical Baseline (`2026-12-20T15:05:07Z`, `MainWindowHandle != 0` probe only):** `cold-1 = 2,198 ms`, `warm-2 = 1,228 ms`, `warm-3 = 1,201 ms`. *(Preserved unchanged; `R0` measured `MainWindowHandle != 0`, not `ContentRendered` or `dashboardReadyMs`.)*

### 4.3 Acceptance Criteria & Owner Threshold Decision Gate

1. **Build & Automated Tests:** `dotnet build` (`Release`) `0 Warning(s), 0 Error(s)`; all `Governance.V2.Desktop.Tests` xUnit tests (including new lazy-startup, `Documents`→`Projects` dependency, and module-isolation tests) and all 6 sequential Node regression tests (`76/76`) pass inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
2. **Hard Structural Startup Invariants (Mandatory):**
   - `windowShownMs <= dashboardReadyMs` (window renders before Dashboard async load finishes).
   - Zero synchronous network calls, zero full project scans, zero AI/model loading, and zero hardware/resource telemetry scans on startup.
   - Zero regression in warm/cold startup responsiveness vs the `R0` baseline.
3. **Owner Threshold Decision Gate (Required Before Implementation Sign-Off):**
   - Provisional `[PROPOSED — PENDING OWNER THRESHOLD SIGN-OFF]` targets for Owner review: warm `windowShownMs` median `<= 1,500 ms` and warm `dashboardReadyMs` median `<= 2,500 ms` on the Owner's machine (`i5-12500H`). Owner must confirm or adjust exact numerical thresholds when authorizing `GOV-P1-5-FAST-STARTUP`.
4. **CUA GUI Verification:** Background-only CUA verification confirms `MainWindow` renders cleanly on direct launch and lazy navigation loads `Projects`, `Documents`, `MCP Status`, and `Refresh Workspace` without blocking.

---

## 5. Revision History

| Revision | Date | Baseline | Summary |
|---|---|---|---|
| `R0` | `2026-12-20` | `5450223` | Initial `GOV-P1-5-FAST-STARTUP-SPEC.md` created under `DEC-018` (`f06feee`). |
| `R1` | `2026-12-20` | `f06feee` | Reconciled 6 startup RPCs vs 7 Workspace navigation areas (`Documents` already lazy-only; `McpStatus`/`RecentActivity` already in `dashboard.summary`; `OnNavProjects` & `Documents`→`Projects` dependency); separated `processStartMs`, `windowShownMs` (`ContentRendered`), `dashboardReadyMs` (first usable Workspace), and per-module `moduleReadyMs`; added multi-run median/p95 benchmark methodology and Owner threshold gate; preserved `R0` baseline measurements. |
