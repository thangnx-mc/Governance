# GOV — Direct Launch & Fast Workspace Reconciliation & Impact Analysis Report

**Task ID:** `GOV-DIRECT-LAUNCH-FAST-WORKSPACE` (`R0`–`R6`)  
**Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`**  
**Original Task Baseline (`R0`):** `5450223d31c2297e5f9b7fbbac2d2c36be8d3408`  
**`R0` Result / `R1` Baseline:** `f06feeef4effc37ae75ad32626e215c8f54be261`  
**`R1` Result / `R2` Baseline:** `bad409970ee8250b9522d5648c30320df65f91f9`  
**`R2` Result / `R3` Baseline:** `e02e3217a0ca6f51a9d33c6702d18ee6260ffa2f` *(parent: `bad409970ee8250b9522d5648c30320df65f91f9`)*  
**`R3` Result / `R4` Baseline:** `7f0fc21d3a54022b68c15fef0a544b8462443e5f` *(parent: `e02e3217a0ca6f51a9d33c6702d18ee6260ffa2f`)*  
**`R4` Result / `R5` Baseline:** `d82db46d2acef7921d0ba486c621abbf313b29aa` *(parent: `7f0fc21d3a54022b68c15fef0a544b8462443e5f`)*  
**`R5` Result / `R6` Baseline:** `aa3d307485e6657a513f5cbbb44dbd7a3d71b4bd` *(parent: `d82db46d2acef7921d0ba486c621abbf313b29aa`)*  
**Final Commit (`R6`):** `HEAD` on `main` (parent `aa3d307485e6657a513f5cbbb44dbd7a3d71b4bd`)  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Date:** `2026-12-21`

---

## 1. Impact Analysis of Current Implementation

Read-only inspection of the current `GOV-P1-5` V2 Desktop codebase (`5450223d31c2297e5f9b7fbbac2d2c36be8d3408`) established the following `[FACT]` behaviors:

| Area | Current Behavior (`[FACT]`) | Alignment / Gap vs. Direct Launch & Fast Workspace |
|---|---|---|
| **Login / Unlock Screen** (`App.xaml.cs` L18–83) | Launches directly into `MainWindow` (`window.Show()`) with per-`dataDir` single-instance `Mutex` and zero Governance account, login, or unlock screen. | **Aligned** (`ADR-007`). No login/unlock screen to remove in V2. |
| **Essential vs. Nonessential Startup Init** (`WorkspaceViewModel.cs` L149–160) | `App.OnStartup` calls `_ = vm.InitializeWorkspaceAsync()` after `window.Show()`, which **serially awaits all 6 modules** (`RefreshDashboardAsync`, `RefreshProjectsAsync`, `RefreshTasksAsync`, `RefreshEvidenceAsync`, `RefreshMcpStatusAsync`, `RefreshActivityAsync`) under `IsBusy = true`. | **Gap:** Eagerly initializes nonessential modules at startup instead of loading `Dashboard` essentials first and lazy-loading other modules on navigation (`Projects` also lacks lazy refresh in `MainWindow.xaml.cs` `OnNavProjects`). |
| **Network Calls / Full Scans / Model Loading** (`core-desktop-bridge.js` L79–118) | `dashboard.summary` reads local JSON/audit files only (`listProjects`, `listSubmissions`, `readAuditEntries`, `collectRuntimeState`, `readMcpStatus` on `mcp-health.json`). Zero synchronous network calls, zero full project scans, zero model/AI runtime loading. | **Aligned.** Must remain non-blocking as `P1-4` / `P2` evolve. |
| **Resource Admission & Hardware Scan** (`implementation/v2/assistant-prototype/`) | `resource-telemetry.js`, `resource-admission.js`, and `runtime-supervisor.js` are isolated in `assistant-prototype/` and **not** invoked during Desktop startup. | **Aligned** (`ADR-015`). When `P2` resumes (`DEC-013`), Resource Admission must run only immediately before AI/model launches, never at app startup. |
| **Authorization & Local Security** (`core-desktop-bridge.js`, `MainWindow.xaml.cs`) | Retains Windows user identity, `owner-policy.json` SID + NTFS ACLs, Core audit, explicit `MessageBox` confirmation for Inbox approvals/rejections, and MCP/Task Inbox validation. | **Aligned** (`DEC-018`). Preserved unchanged. |

---

## 2. Exact Source Files & Modules Requiring Changes (Next Authorized Step)

Documentation-only reconciliation made **zero** source-code changes. The next bounded implementation task ([GOV-P1-5-FAST-STARTUP-SPEC.md](../docs/planning/GOV-P1-5-FAST-STARTUP-SPEC.md), pending review & Owner authorization) targets ONLY:
1. `implementation/v2/desktop/src/Governance.V2.CoreClient/ViewModels/WorkspaceViewModel.cs`
2. `implementation/v2/desktop/src/Governance.V2.Desktop/MainWindow.xaml.cs`
3. `implementation/v2/desktop/src/Governance.V2.Desktop/App.xaml.cs`
4. `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs`

---

## 3. Startup Benchmark Methodology & Baseline Measurements

### Methodology
- **Target:** Installed `%LOCALAPPDATA%\Governance\v2\app\GovernanceV2Desktop.exe` using an isolated `--data-dir` inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\` (cleaned after measurement, `AFTER_COUNT=0`).
- **Runs:** 1 cold-start run (`cold-1`, first launch in session) + 2 consecutive warm-start runs (`warm-2`, `warm-3`) after graceful `CloseMainWindow()`.
- **Metrics:**
  - `windowMs`: Wall-clock milliseconds from `Start-Process` until `MainWindowHandle != 0` (`"Governance V2 Workspace"`), polled at `20 ms` intervals via `Stopwatch`.
  - Future implementation (`GOV-P1-5-FAST-STARTUP`) will additionally separate `windowShownMs` and `dashboardReadyMs` from per-module time-to-ready (`projectsReadyMs`, `tasksReadyMs`, etc.).

### Measured Baseline (`2026-12-20T15:05:07Z`)

| Run | Mode | PID | Window Title | `windowMs` (ms) |
|---|---|---|---|---|
| `cold-1` | Cold start | `16376` | `Governance V2 Workspace` | **`2,198`** |
| `warm-2` | Warm start | `29988` | `Governance V2 Workspace` | **`1,228`** |
| `warm-3` | Warm start | `16264` | `Governance V2 Workspace` | **`1,201`** |

*(No premature optimization claims: these baseline numbers establish the pre-refactor `windowMs` reference on the Owner's machine.)*

---

## 4. Canonical Documentation Updated / Created

| File | Action | Summary |
|---|---|---|
| [PRODUCT-REQUIREMENTS.md](../docs/product/PRODUCT-REQUIREMENTS.md) | Modified | Strengthened `MVP-01` (single-user direct launch, no Governance account/login/unlock/startup scan, on-demand AI/resource admission) and added `NFR-04` (startup performance & module isolation). |
| [TARGET-ARCHITECTURE.md](../docs/architecture/TARGET-ARCHITECTURE.md) | Modified | Updated `P1-5`/`P1-0` status note and added Section 1.1 (`Direct-Launch & Fast Workspace Startup Sequence`). |
| [ADR-INDEX.md](../docs/decisions/ADR-INDEX.md) | Modified | Updated `ADR-007` and added `ADR-015` (fast startup, lazy module init, cold/warm benchmarks, on-demand resource admission). |
| [DECISION-LOG.md](../docs/decisions/DECISION-LOG.md) | Modified | Added `DEC-018` recording Owner's Direct Launch & Fast Workspace product direction (reconciliation authorized; source changes await separate authorization). |
| [PHASE-PLAN.md](../docs/planning/PHASE-PLAN.md) | Modified | Added `GOV-P1-5-FAST-STARTUP` (`SPEC PREPARED — PENDING REVIEW & OWNER AUTHORIZATION`), preserving `GOV-P1-5` closed (`DEC-016`), `GOV-P1-0` (`UNKNOWN`), `GOV-P1-4` (`PENDING`), and `P2` (`ON HOLD`). |
| [docs/README.md](../docs/README.md) | Modified | Updated ADR/Decision Log ranges and added links to `GOV-P1-5-FAST-STARTUP-SPEC.md` and this report. |
| [GOV-P1-5-FAST-STARTUP-SPEC.md](../docs/planning/GOV-P1-5-FAST-STARTUP-SPEC.md) | Created | Bounded implementation & benchmark specification for `GOV-P1-5-FAST-STARTUP`. |
| [GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md](GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md) | Created | This impact analysis, benchmark baseline, and reconciliation report. |

---

## 5. Validation & Protected-State Confirmation

- **Markdown Link Validation:** Verified all relative Markdown links across all 8 changed/created files (`0` broken links).
- **Protected State:** Zero source-code, installer, MCP, OpenAI/tunnel, broker, or `inbox.json` changes; `implementation/broker/state/` (`True`) and `C:\PROJECT\broker-test` (`True`) remain untouched; controlled test workspace `AFTER_COUNT=0`.

---

## 6. R1 Architect Review Remediation Summary

Following independent Architect review of `f06feee`, `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R1`), `PHASE-PLAN.md`, and `ROADMAP.md` were reconciled (documentation-only; zero source-code changes; `R0` baseline measurements preserved verbatim):
1. **Six Startup RPCs vs. Seven Workspace Navigation Areas:** Documented the complete 7-module inventory (`Dashboard`, `Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`), clarifying that `Documents` is already lazy-only, `dashboard.summary` already returns `McpStatus`/`RuntimeState`/top-20 `RecentActivity`, `OnNavProjects` requires lazy-load wiring, `LoadSelectedProjectDocsAsync()` must ensure `Projects` is loaded when `Documents` is opened first, and per-module errors must not reset unrelated `Dashboard` health.
2. **Separated Startup Timing & Owner Threshold Gate:** Defined `processStartMs`, `windowShownMs` (`ContentRendered`, replacing `MainWindowHandle != 0` as UI readiness), `dashboardReadyMs` (precise definition of First Usable Workspace), and per-module `moduleReadyMs`, with multi-run cold (`N >= 3`) / warm (`N >= 5`) median/p95 methodology and an explicit Owner threshold sign-off gate before implementation.
3. **Phase Plan & Roadmap Header Consistency:** Updated `PHASE-PLAN.md` and `ROADMAP.md` header status from stale `NEXT: GOV-P1-0` to `GOV-P1-0 EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`, keeping `GOV-P1-0` unaccepted, `GOV-P1-4` unverified/unauthorized, `P2` on hold, `GOV-P1-5` accepted/closed, and `GOV-P1-5-FAST-STARTUP` proposed/pending authorization.

---

## 7. R2 Architect Review Remediation Summary

Following independent Architect review of `bad4099`, `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R2`), `PHASE-PLAN.md`, and `ROADMAP.md` were reconciled (documentation-only; zero source-code changes; `R0` baseline measurements preserved verbatim):
1. **Performance Comparability & Instrumented Baseline:** Explicitly documented that `R0` `MainWindowHandle != 0` measurements cannot be directly compared with `ContentRendered` (`windowShownMs`) or `dashboardReadyMs`; removed the unconditional `zero regression vs R0` claim; required a comparable pre-implementation instrumented baseline before claiming improvement; and separated comparison rules for `windowShownMs` and `dashboardReadyMs`.
2. **Statistical Methodology & `processStartMs` Origin:** Standardized `processStartMs` at OS process creation (`t = 0 ms`); restricted small exploratory samples (`N >= 3` cold, `N >= 5` warm) to raw values + median (never treating small-sample `p95` as reliable); required `N >= 20` per category with nearest-rank calculation if `p95` is used for acceptance; and distinguished true OS cold starts from first-in-session launches.
3. **Full-Body Phase Plan & Roadmap Reconciliation:** Removed remaining `NEXT: GOV-P1-0` / `next active work item is GOV-P1-0` contradictions in `PHASE-PLAN.md` Section 2 and `ROADMAP.md` `P1` row while keeping `GOV-P1-0` (`UNKNOWN` pending review/acceptance), `GOV-P1-4` (unverified/unauthorized), `P2` (`ON HOLD`), and `GOV-P1-5-FAST-STARTUP` (proposed post-acceptance enhancement pending authorization).

---

## 8. R3 Architect Review Remediation Summary

Following independent Architect review of `e02e321`, this reconciliation report and `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R3`) were updated (documentation-only; zero source-code changes; `R0` baseline measurements preserved verbatim):
1. **Accurate Commit Lineage:** Preserved `5450223d31c2297e5f9b7fbbac2d2c36be8d3408` as the original `R0` impact-analysis baseline, recorded `R0` (`f06feee`), `R1` (`bad4099`), and `R2` (`e02e3217a0ca6f51a9d33c6702d18ee6260ffa2f`, parent `bad409970ee8250b9522d5648c30320df65f91f9`) accurately, and set `R3` parent to `e02e3217a0ca6f51a9d33c6702d18ee6260ffa2f`.
2. **Standardized `processStartMs` vs. Monotonic `Stopwatch`:** Separated kernel-recorded `osProcessStartUtc` (`Process.GetCurrentProcess().StartTime.ToUniversalTime()`, yielding `appOnStartupFromOsMs`) from the `App.OnStartup` monotonic `Stopwatch` deltas (`windowShownDeltaMs`, `dashboardReadyDeltaMs`, `moduleReadyMs`), without conflating harness `Process.Start` with OS process creation or claiming precision beyond OS wall-clock granularity.
3. **Exact Startup RPC Count (`6` → `1` + `5` Deferred):** Corrected Section 4.3 from `"4 redundant/nonessential startup RPCs"` to **`5` deferred startup RPCs** (`2` redundant with `dashboard.summary`: `mcp.status`, `activity.list`; `3` nonessential at startup: `projects.list`, `tasks.list`, `evidence.list`), leaving only `dashboard.summary` (`1` of `6`) on the startup path.

---

## 9. R4 Architect Review Remediation Summary

Following independent Architect review of `7f0fc21`, `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R4`) and this reconciliation report were updated (documentation-only; zero source-code changes; `R0` historical measurements and all existing Governance decisions preserved unchanged):
1. **Option A — Separate Measurements (No Mixed-Clock Sums):** Removed the `appOnStartupFromOsMs + *DeltaMs` mixed-clock sums. `osProcessStartUtc`, `appOnStartupUtc`, and `appOnStartupFromOsMs` are strictly diagnostic wall-clock estimates (never summed into monotonic metrics). `windowShownMs` and `dashboardReadyMs` are pure in-process monotonic `System.Diagnostics.Stopwatch` deltas from `App.OnStartup` entry and serve as the normative metrics for pre/post regression comparisons and Owner acceptance thresholds.
2. **Reconciled Naming & Exact `--startup-metrics-out <path>` JSON Schema:** Removed all remaining `processStartMs`, `windowShownDeltaMs`, and `dashboardReadyDeltaMs` mismatches across Sections 1, 2, 4.1, 4.2, and 4.3 of `GOV-P1-5-FAST-STARTUP-SPEC.md`, and specified the exact emitted JSON fields (`osProcessStartUtc`, `appOnStartupUtc`, `appOnStartupFromOsMs`, `windowShownMs`, `dashboardReadyMs`, and `moduleReadyMs` containing `projectsReadyMs`, `documentsReadyMs`, `tasksReadyMs`, `evidenceReadyMs`, `mcpStatusReadyMs`, `activityReadyMs`).
3. **Preserved Decisions:** `P1-0` (`EXECUTED: UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`), `P1-4` (unverified/unauthorized), `P1-5` (Owner accepted & closed), `P2` (`ON HOLD`), `GOV-P1-5-FAST-STARTUP` (proposed, pending independent review and Owner authorization), provisional numerical thresholds (not Owner-approved), and startup RPC architecture (`1` essential `dashboard.summary` + `5` deferred RPCs) remain unchanged.

---

## 10. R5 Architect Review Remediation Summary

Following independent Architect review of `d82db46`, `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R5`) and this reconciliation report were updated (documentation-only; zero source-code changes; `R0` historical measurements and all existing Governance decisions preserved unchanged):
1. **Separated `dashboardDataReadyMs` from Combined `dashboardReadyMs`:** Retained the single in-process monotonic `System.Diagnostics.Stopwatch` origin at `App.OnStartup` and separated `dashboardDataReadyMs` (diagnostic monotonic data milestone: `RefreshDashboardAsync()` complete, Dashboard data bound, `IsBusy == false`) from `dashboardReadyMs` (combined First Usable Workspace milestone: first point where BOTH `MainWindow.ContentRendered` has fired AND Dashboard data is bound with `IsBusy == false`).
2. **Definitional Ordering Invariants (No Assumed Scheduling Order):** Replaced the scheduling-order assumption `windowShownMs <= dashboardReadyMs` with the definitional invariants `dashboardReadyMs >= windowShownMs` and `dashboardReadyMs >= dashboardDataReadyMs`, holding by definition regardless of whether the local RPC finishes before or after `ContentRendered`.
3. **Reconciled Schema, Pre-Implementation Baseline & Acceptance Criteria:** Added `dashboardDataReadyMs` to the `--startup-metrics-out <path>` JSON schema and pre-implementation instrumented baseline requirement; kept `windowShownMs` and `dashboardReadyMs` as the primary Owner-facing metrics while reporting `appOnStartupFromOsMs` and `dashboardDataReadyMs` separately for diagnosis.
4. **Preserved Decisions:** `P1-0` (`EXECUTED — UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`), `P1-4` (unverified/unauthorized), `P1-5` (Owner accepted & closed), `P2` (`ON HOLD`), `GOV-P1-5-FAST-STARTUP` (proposed, pending independent review and Owner authorization), provisional numerical thresholds (not Owner-approved), startup RPC architecture (`1` essential `dashboard.summary` + `5` deferred RPCs), and `R0` historical measurements (`2,198 ms`, `1,228 ms`, `1,201 ms`) remain unchanged.

---

## 11. R6 Architect Review Remediation Summary

Following independent Architect review of `aa3d307`, `GOV-P1-5-FAST-STARTUP-SPEC.md` (`R6`) and this reconciliation report were updated (documentation-only; zero source-code changes; `R0` historical measurements and all existing Governance decisions preserved unchanged):
1. **Deterministic Failure & Timeout Measurement Semantics:** Added `startupStatus` (`"READY"`, `"RPC_FAILED"`, `"RPC_TIMEOUT"`, `"BINDING_FAILED"`, `"WINDOW_NOT_SHOWN"`) and `startupError` (`null` on `"READY"`, `{ code, message }` otherwise) to the `--startup-metrics-out <path>` schema; prohibited fabricating `dashboardDataReadyMs` or `dashboardReadyMs` (requiring `null` for unsatisfied milestones, including when `ContentRendered` fires while Dashboard remains unavailable); and marked the exact RPC timeout duration as `[PENDING OWNER/IMPLEMENTATION DECISION]` without inventing a timeout value.
2. **Dataset Inclusion & Separate Statistical Reporting:** Required failed startup attempts to remain visible in the benchmark dataset and separated reporting into (a) Attempt & Failure Summary (`N_total`, `N_ready`, `N_failed`, failure rate, breakdown by `startupStatus`) and (b) Success-Only Latency Statistics (raw + median, and nearest-rank `p95` only when `N_ready >= 20`).
3. **Clarified First Usable Workspace & CUA UI Responsiveness Verification:** Removed the unverified `(navigation buttons responsive)` assertion from `dashboardReadyMs`, keeping `dashboardReadyMs` as the combined render + Dashboard readiness milestone, and made interactive navigation responsiveness an explicit, independently verifiable CUA UIA acceptance test in Section 4.3 item 5.
4. **Preserved Decisions:** `P1-0` (`EXECUTED — UNKNOWN — PENDING REVIEW & OWNER ACCEPTANCE`), `P1-4` (unverified/unauthorized), `P1-5` (Owner accepted & closed), `P2` (`ON HOLD`), `GOV-P1-5-FAST-STARTUP` (proposed, pending independent review and Owner authorization), provisional numerical thresholds (not Owner-approved), startup RPC architecture (`1` essential `dashboard.summary` + `5` deferred RPCs), and `R0` historical measurements (`2,198 ms`, `1,228 ms`, `1,201 ms`) remain unchanged.
