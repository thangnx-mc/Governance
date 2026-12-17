# GOV-P1-5 — Native Desktop Workspace MVP Implementation Report

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Baseline:** `5b0e74ceaebd4d3a7ea58cb3d3fb89c1a318df45` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Files Created / Modified
- **Core (`GOV-P1-5` constrained local rejection):**
  - `implementation/v2/core/src/task-inbox.js` — Added `rejectInboxTask()` enforcing the same `owner-desktop` + `confirm: true` + `verifyLocalApprovalPrincipal()` + `withLock()` boundary as `approveInboxTask()`.
- **V2 Desktop (`implementation/v2/desktop/`):**
  - `implementation/v2/desktop/README.md`
  - `implementation/v2/desktop/Governance.V2.Desktop.sln`
  - `implementation/v2/desktop/bridge/core-desktop-bridge.js` — Private local stdio JSON-RPC 2.0 bridge reusing `createGovernanceCore` and `createMcpGateway`.
  - `implementation/v2/desktop/test/desktop-bridge.test.js` — 2 Node.js tests for `rejectInboxTask()` and live stdio bridge operations.
  - `implementation/v2/desktop/src/Governance.V2.CoreClient/Governance.V2.CoreClient.csproj`
  - `implementation/v2/desktop/src/Governance.V2.CoreClient/Models/WorkspaceModels.cs`
  - `implementation/v2/desktop/src/Governance.V2.CoreClient/Services/ICoreBridgeClient.cs`
  - `implementation/v2/desktop/src/Governance.V2.CoreClient/Services/StdioCoreBridgeClient.cs`
  - `implementation/v2/desktop/src/Governance.V2.CoreClient/ViewModels/WorkspaceViewModel.cs`
  - `implementation/v2/desktop/src/Governance.V2.Desktop/Governance.V2.Desktop.csproj` (`net10.0-windows`, WPF)
  - `implementation/v2/desktop/src/Governance.V2.Desktop/Themes/DarkTheme.xaml`
  - `implementation/v2/desktop/src/Governance.V2.Desktop/App.xaml` & `App.xaml.cs`
  - `implementation/v2/desktop/src/Governance.V2.Desktop/MainWindow.xaml` & `MainWindow.xaml.cs`
  - `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/Governance.V2.Desktop.Tests.csproj`
  - `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs` (5 xUnit tests)
- **Canonical Docs Synchronized:**
  - `docs/planning/PHASE-PLAN.md`, `docs/planning/ROADMAP.md`, `docs/decisions/ADR-INDEX.md`, `docs/architecture/TARGET-ARCHITECTURE.md`, `docs/architecture/COMPONENT-BOUNDARIES.md`, `docs/product/USER-EXPERIENCE-PRINCIPLES.md`.
- **Report:**
  - `reports/p1/GOV-P1-5-NATIVE-DESKTOP-MVP-REPORT.md`

---

## 2. Architecture & 7 Modular Sections
- **Direct Launch (`ADR-007`):** Opens `GovernanceV2Desktop.exe` directly into the dark-first 7-module workspace without a mandatory login/lock screen.
- **7 Separate Navigation Modules:**
  1. `Dashboard`: Project count, pending Owner approvals, recent audit activity, honest `SystemHealth` (`HEALTHY` / `DEGRADED` / `UNKNOWN`), and optional Owner SID enrollment inspection/confirmation.
  2. `Projects`: Registered projects, canonical root path, accessibility status, and navigation to project docs.
  3. `Documents`: Bounded document listing (`list_project_docs`) and `<= 128 KB` text reading (`read_project_file`) respecting Project Registry path/symlink/protected-path rules.
  4. `Tasks / Kanban`: Core tasks + Task Inbox submissions with explicit Owner `MessageBox` confirmation for `Approve` and `Reject` (`owner-desktop` only; never accessible to MCP/Executor).
  5. `Local Evidence`: Category-filtered evidence preserving `PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, and `STALE` without converting `UNKNOWN`/`ERROR` into `PRESENT`/`ABSENT`.
  6. `MCP Status`: Honestly distinguishes `GatewayImplemented=True`, `GatewayConfigured`, `TunnelState=NOT_CONFIGURED`, and `ChatGptWebVerified=False` (pending `GOV-P1-4`).
  7. `Activity`: Newest-first sanitized audit events (`<= 200`).

---

## 3. Verification Results
1. **.NET Build & xUnit Tests:**
   - `dotnet build implementation/v2/desktop/Governance.V2.Desktop.sln -c Release` -> `0 Warning(s), 0 Error(s)`.
   - `dotnet test implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/Governance.V2.Desktop.Tests.csproj -c Release --no-build` -> `5 passed, 0 failed, 0 skipped` (includes live `StdioCoreBridgeClient` E2E against `core-desktop-bridge.js`).
2. **Node.js Regression Suite:**
   - `node --test implementation/v2/core/test/core-foundation.test.js implementation/v2/core/test/evidence-collector.test.js implementation/v2/mcp/test/mcp-gateway.test.js implementation/v2/desktop/test/desktop-bridge.test.js implementation/browser-extension/test/extension.test.js` -> `56 passed, 0 failed, 0 skipped` (`23` suites).
3. **Real Windows WPF Launch Smoke Test:**
   - Launched `GovernanceV2Desktop.exe --data-dir <isolated-temp-dir> --smoke-exit-ms 2500`:
     - Observed `SMOKE_PID=31304`, `WINDOW_HANDLE=84607996`, `WINDOW_TITLE=Governance V2 Workspace`, `STORE_INITIALIZED=True`, `EXIT_CODE=0`.

---

## 4. Limitations, Unverified Behavior & Protected State
- **Limitations / Unverified Behavior:** Interactive mouse/keyboard clicking through all 7 tabs and `MessageBox` dialogs was not driven by an automated UI-automation script beyond the real WPF window launch smoke test (`MainWindowHandle` + startup data load + clean exit `0`) and ViewModel/bridge tests. Official installer/shortcut packaging for V2 Desktop is not part of this MVP task; `bin/` and `obj/` remain gitignored local build outputs.
- **Protected State:** `%LOCALAPPDATA%\Governance\v2` was **not** created (`v2_exists=False`); frozen legacy v1 source, `implementation/broker/state/`, DPAPI credentials, browser pairings, live Broker, `AgentLoop`, and `C:\PROJECT\broker-test` were **not** modified.
