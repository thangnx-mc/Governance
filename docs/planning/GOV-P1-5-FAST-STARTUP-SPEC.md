# GOV-P1-5-FAST-STARTUP — Direct Launch & Lazy Workspace Initialization Specification

**Task ID:** `GOV-P1-5-FAST-STARTUP`  
**Phase:** `P1 — MVP Architecture & Vertical Slice` (Post-Acceptance Enhancement)  
**Status:** **`PROPOSED — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER AUTHORIZATION`** *(Do NOT implement until authorized)*  
**Authority:** `DEC-018`, `ADR-007`, `ADR-015`, `NFR-04`  
**Reconciliation Report:** [GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md](../../reports/GOV-DIRECT-LAUNCH-FAST-WORKSPACE-RECONCILIATION.md)

---

## 1. Objective

Align `Governance.V2.Desktop` and `Governance.V2.CoreClient` with the approved **Direct Launch & Fast Workspace** product direction (`DEC-018`):
1. Display `MainWindow` and a usable navigation shell immediately (`window.Show()`), without waiting for nonessential module initialization.
2. Load only essential local Workspace state (`Dashboard` summary) asynchronously on startup.
3. Initialize nonessential modules (`Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`) lazily when opened or explicitly refreshed, isolating failures so an unavailable module does not block unrelated functions.
4. Establish repeatable cold-start and warm-start benchmark instrumentation measuring `windowShownMs` and `dashboardReadyMs` separately from per-module time-to-ready.

---

## 2. Exact Source Files & Modules Requiring Changes

| File | Required Change |
|---|---|
| `implementation/v2/desktop/src/Governance.V2.CoreClient/ViewModels/WorkspaceViewModel.cs` | Split `InitializeWorkspaceAsync()` so startup loads only essential `Dashboard` state (`RefreshDashboardAsync`), while nonessential modules (`Projects`, `Documents`, `Tasks`, `Evidence`, `MCP Status`, `Activity`) load lazily on first navigation (`Ensure*LoadedAsync()`) or explicit `Refresh Workspace` (`RefreshAllAsync()`). Track per-module loaded/error state without blocking the shell. |
| `implementation/v2/desktop/src/Governance.V2.Desktop/MainWindow.xaml.cs` | Wire `OnNavProjects` (and keep `OnNavDocuments`, `OnNavTasks`, `OnNavEvidence`, `OnNavMcpStatus`, `OnNavActivity`) to lazy-load/refresh their respective modules without blocking `MainWindow` construction. |
| `implementation/v2/desktop/src/Governance.V2.Desktop/App.xaml.cs` | Record high-resolution startup timestamps (`processStart` / `windowShownMs` / `dashboardReadyMs` / per-module ready ms) via optional non-invasive `--startup-metrics-out <path>` or structured diagnostic property without adding any login, unlock, or hardware-scan gate. |
| `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs` | Add unit tests proving: (1) startup `InitializeWorkspaceAsync()` calls `dashboard.summary` only (no eager `projects.list` / `tasks.list` / `evidence.list` / `mcp.status` / `activity.list` blocking), (2) each module loads lazily on navigation, and (3) a failure in one module does not block opening or using other modules. |

---

## 3. Explicit Non-Goals & Preserved Boundaries

- **No Login/Unlock Flow:** Do not add any Governance account, login, or default lock/unlock screen (`ADR-007`).
- **No Startup Resource/Hardware Scan:** Do not wire `resource-telemetry.js`, `resource-admission.js`, or model loading into `App.xaml.cs` or `core-desktop-bridge.js` startup (`ADR-015`). Resource admission remains strictly on-demand immediately before AI/model launch (`P2`, currently `ON HOLD` per `DEC-013`).
- **Preserved Security Boundaries:** Retain Windows user identity, `owner-policy.json` SID + NTFS ACLs, Core authorization/audit, explicit `MessageBox` Owner confirmation for Inbox approvals/rejections, and MCP/Task Inbox validation.
- **No Changes to:** `implementation/v2/mcp/`, `implementation/v2/core/`, `implementation/broker/state/`, `C:\PROJECT\broker-test`, or live `%LOCALAPPDATA%\Governance\v2\inbox.json`.

---

## 4. Acceptance Criteria

1. `dotnet build` (`Release`) succeeds with `0 Warning(s), 0 Error(s)`.
2. All `Governance.V2.Desktop.Tests` xUnit tests (including new lazy-startup and module-isolation tests) and all 6 sequential Node regression tests (`76/76`) pass inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
3. Cold-start and warm-start benchmarks on the installed `GovernanceV2Desktop.exe` record actual `windowShownMs`, `dashboardReadyMs`, and per-module time-to-ready vs the `R0` baseline (`2,198 ms` cold / `1,228 ms`–`1,201 ms` warm `windowMs`) with zero premature optimization claims.
4. Background-only CUA verification confirms `MainWindow` renders cleanly on direct launch and lazy navigation loads `Projects`, `MCP Status`, and `Refresh Workspace` without blocking.
