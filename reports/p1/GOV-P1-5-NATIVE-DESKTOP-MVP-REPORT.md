# GOV-P1-5 — Native Desktop Workspace MVP: Acceptance Readiness & Independent Review Report

**Task ID:** `GOV-P1-5` (Acceptance Readiness, Remediation, Isolated V2 Deployment & Review)  
**Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`**  
**Recommendation:** **`READY FOR OWNER ACCEPTANCE`**  
**Baseline Commit:** `3b70731eed09806273c0b19235221aea7a90c7a2` *(prior implementation commit: `8772ebed5b98b070f5dbf51b68f728142492f9c8`)*  
**Final Commit:** `HEAD` on `main` (parent `3b70731eed09806273c0b19235221aea7a90c7a2`)  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Date:** `2026-12-19`

---

## 1. Exact Source Files Changed / Created

- **CoreClient (`implementation/v2/desktop/src/Governance.V2.CoreClient/`):**
  - `Services/ICoreBridgeClient.cs` — Added `RegisterProjectAsync()`.
  - `Services/StdioCoreBridgeClient.cs` — Implemented `RegisterProjectAsync()` (`projects.register`) and unified `error` / `message` fallback extraction across `tasks.approve`, `tasks.reject`, `projects.register`, and `owner.enroll`.
  - `ViewModels/WorkspaceViewModel.cs` — Added `RegisterProjectAsync()`, `SafeRefresh*Async()` error-handled navigation wrappers, `ReportStartupError()`, `SelectedDoc`/`DocContent` reset on project switch, `EvidenceId` deduplication, and empty-state/error properties (`HasNoProjects`, `HasNoDocuments`, `HasNoInboxTasks`, `HasNoTasks`, `HasNoEvidence`, `HasNoActivity`, `HasMcpError`).
- **Desktop WPF (`implementation/v2/desktop/src/Governance.V2.Desktop/`):**
  - `App.xaml.cs` — Added per-`dataDir` single-instance `Mutex` guard (`Local\GovernanceV2Desktop_<sha256>`), `DispatcherUnhandledException` handler, explicit `core-desktop-bridge.js` existence check on startup, and synchronous `_bridgeClient.DisposeAsync()` + `Mutex` cleanup in `OnExit()`.
  - `Themes/DarkTheme.xaml` — Added typed `sys:Boolean` active-navigation trigger (`#1E293B`) and `MutedEmptyTextStyle`.
  - `MainWindow.xaml` & `MainWindow.xaml.cs` — Added active nav highlighting (`Tag="{Binding Is...}"`), `"Register Project"` form in `Projects`, empty-state messages across lists, provenance fields (`Source`, `Scope`, `Target`, `IsStale`) in `Local Evidence`, `ConnectionHealth`/`ToolsCount`/`Error` in `MCP Status`, and safe nav refresh wiring. Preserved exact `"Approve Selected"` and `"Reject Selected"` labels for CUA boundary compatibility.
- **Automated Tests:**
  - `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs` — Expanded from `5` to `9` xUnit tests.
  - `implementation/v2/desktop/test/desktop-bridge.test.js` — Expanded from `2` to `3` Node.js tests.
- **Isolated V2 Packaging & Evidence:**
  - `implementation/v2/desktop/packaging/install-v2-desktop.ps1` — Isolated V2 installer deploying to `%LOCALAPPDATA%\Governance\v2\app\` with SHA-256 parity verification and `Governance V2 (MVP).lnk` (leaves frozen V1 untouched).
  - `reports/p1/evidence/gov-p1-5/installed-dashboard.png` — DPI-aware background `PrintWindow` capture (`1550x975`) of the installed app.
  - `reports/p1/GOV-P1-5-NATIVE-DESKTOP-MVP-REPORT.md` — This report.

---

## 2. Architecture & Product Requirement Traceability

| Requirement / ADR | Verification & Evidence |
|---|---|
| **MVP-01 / ADR-007 (Direct Launch, No Mandatory Login)** | Launches directly into `MainWindow` without login/unlock screen; single-instance `Mutex` prevents duplicate instances on the same `dataDir`. |
| **MVP-02 (Project Registry — Canonical Path, No Copy)** | `Projects` module lists registered projects with accessibility status and provides `Register Project` (`projects.register`) without copying source trees. |
| **MVP-03 (Docs, Tasks/Kanban & Activity)** | `Documents` lists/reads `<= 128 KB` files via `GOV-P1-3` path jail; `Tasks / Kanban` displays Core tasks + Inbox with explicit `MessageBox` Owner confirmation; `Activity` displays newest-first `audit.jsonl` entries. |
| **MVP-04 (Minimal MCP Gateway Visibility)** | `MCP Status` surfaces `GatewayImplemented`, `GatewayConfigured`, `TunnelState`, `ConnectionHealth`, `ToolsCount` (`9` total: `8` read-only, `1` write-only), `ChatGptWebVerified=False`, `ExchangeChannel`, and `Error`. |
| **MVP-05 / ADR-009 (Local Evidence 5-State Provenance)** | `Local Evidence` preserves `PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, `STALE` and renders `Source`, `Scope`, `Target`, `CollectedAtUtc`, `IsStale`, `Summary`, and `ErrorMessage`. |
| **MVP-06 / ADR-002 / ADR-012 (Executor & CUA Boundary)** | Antigravity Desktop Agent remains Executor; `governance-cua-background` (`04e0a5b`) remains isolated and background-only; `"Approve Selected"` / `"Reject Selected"` labels preserved. |
| **NFR-01 / NFR-02 / NFR-03 (Storage & Transition Safety)** | V2 runtime isolated under `%LOCALAPPDATA%\Governance\v2\`; frozen V1 (`%LOCALAPPDATA%\Governance\Desktop`, `implementation/broker/state/`) and `C:\PROJECT\broker-test` untouched. |

---

## 3. Seven-Module Verification Matrix

| # | Module | Classification | Backing Implementation & Verification |
|---|---|---|---|
| 1 | **Dashboard** | **Functional — Real Core Data** | `dashboard.summary` (`core.registry.listProjects()`, `core.inbox.listSubmissions()`, `core.evidence.collectRuntimeState()`, `readMcpStatus()`, `core.store.readAuditEntries()`). Verified in xUnit, Node bridge test, and live installed-app launch (`installed-dashboard.png`). |
| 2 | **Projects** | **Functional — Real Core Data** | `projects.list` + `projects.register` backed by `GOV-P1-1` `ProjectRegistry` (`checkProjectAccessibility()`). Verified in xUnit (`Projects_RegisterProject_ValidatesAndUpdatesRegistry`, `StdioCoreBridgeClient_FullSevenModuleReadAndWriteIntegration`) and Node bridge test. |
| 3 | **Documents** | **Functional — Real Core Data** | `docs.list` (`list_project_docs`) + `docs.read` (`read_project_file`) routed through `GOV-P1-3` `McpGateway` with `128 KB` bound and path-jail enforcement. Verified in xUnit (`ProjectsAndDocuments_RespectsPathRestrictions`, `Documents_SwitchingProjects_ClearsPreviousSelection`, full E2E) and Node bridge test. |
| 4 | **Tasks / Kanban** | **Functional — Real Core Data** | `tasks.list` (`list_tasks` with `includeInbox: true`), `tasks.approve` (`approveInboxTask`), and `tasks.reject` (`rejectInboxTask`) requiring `owner-desktop` + `confirm: true` + `MessageBox` confirmation + `owner-policy.json` SID check. Verified in xUnit and `desktop-bridge.test.js`. *(Note: displays Core tasks + Inbox lists side-by-side rather than drag-and-drop columns.)* |
| 5 | **Local Evidence** | **Functional — Real Core Data** | `evidence.list` (`core.evidence.listEvidence()`, `collectRuntimeState({ persist: false })`) preserving `PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, `STALE`, provenance, and category filtering. Verified in xUnit (`LocalEvidence_PreservesUnknownAndErrorStatesWithoutConversion`, `Evidence_DeduplicatesRuntimeStateAndPreservesProvenance`) and Node bridge test. |
| 6 | **MCP Status** | **Functional — Real Core Data** | `mcp.status` (`readMcpStatus(core)`) reading `%LOCALAPPDATA%\Governance\v2\mcp-health.json` via `inspectPathExistence()`; honestly reports `GatewayImplemented=True`, `GatewayConfigured=False`, `TunnelState=NOT_CONFIGURED`, `ChatGptWebVerified=False` when absent (no hardcoded online state). Verified in xUnit + Node. |
| 7 | **Activity** | **Functional — Real Core Data** | `activity.list` (`core.store.readAuditEntries().slice(-limit).reverse()`, capped at `200`). Verified in xUnit, Node bridge test, and live installed-app launch (`store_initialized` visible in `installed-dashboard.png`). |

---

## 4. Core Bridge & Data-Integrity Evidence

- **Protocol & Transport:** Private local stdio JSON-RPC 2.0 (`StdioCoreBridgeClient.cs` <-> `core-desktop-bridge.js`); zero listening HTTP ports.
- **Authorization & Fail-Closed Boundaries:** `projects.register` enforces canonical path normalization and protected-path rules; `docs.read` enforces `allowedReadRoots` and `128 KB` limit; `tasks.approve`/`tasks.reject` require `owner-desktop` + `confirm: true` + enrolled `ownerWindowsSid` (`owner-policy.json`).
- **Read-Only Integrity (`desktop-bridge.test.js`):** Verified that `dashboard.summary`, `projects.list`, `docs.list`, `docs.read`, `tasks.list`, `evidence.list`, `mcp.status`, and `activity.list` leave `projects.json`, `tasks.json`, and `inbox.json` byte-identical (while read-only MCP gateway tool calls append audit entries to `audit.jsonl`).

---

## 5. Security, Resource Safety & CUA Boundary Verification

- **CUA Boundary (`GOV-CUA-INTEGRATION-01`, `04e0a5b`):** `C:\Users\nguye\.gemini\config\mcp_config.json` untouched; `"Approve Selected"` and `"Reject Selected"` button labels preserved in `MainWindow.xaml`; `cua-prototype` tests pass (`16/16`).
- **Lifecycle & Resource Safety:** Installed `GovernanceV2Desktop.exe` measured `192.15 MiB` Working Set / `140.92 MiB` Private Bytes at idle; graceful `CloseMainWindow()` exited with `0` lingering `GovernanceV2Desktop.exe` processes and `0` lingering `core-desktop-bridge.js` Node processes; duplicate launch targeting the same `dataDir` exited cleanly with `DUPLICATE_EXIT_CODE=2`.
- **No Unwanted Background Services:** Bridge child process runs only while `GovernanceV2Desktop.exe` is open and terminates on exit.

---

## 6. Build, Test & Installed-App Verification Results

1. **Release Build (`install-v2-desktop.ps1`):**
   - `dotnet build C:\PROJECT\Governance\implementation\v2\desktop\Governance.V2.Desktop.sln -c Release` -> **`0 Warning(s), 0 Error(s)`**.
2. **xUnit Desktop Tests:**
   - `dotnet test implementation\v2\desktop\tests\Governance.V2.Desktop.Tests\Governance.V2.Desktop.Tests.csproj -c Release --no-build` -> **`Passed: 9, Failed: 0, Skipped: 0, Total: 9`**.
3. **Full P1 + CUA Node Regression Suite:**
   - `node --test implementation/v2/core/test/*.test.js implementation/v2/mcp/test/*.test.js implementation/v2/desktop/test/*.test.js implementation/v2/cua-prototype/test/*.test.js` -> **`60/60` PASS (`0` failed, `0` skipped)** (`core`: `30`, `mcp`: `11`, `desktop`: `3`, `cua-prototype`: `16`).
4. **Isolated V2 Deployment & Installed-App Verification:**
   - **Installed Executable:** `C:\Users\nguye\AppData\Local\Governance\v2\app\GovernanceV2Desktop.exe`
   - **Desktop Shortcut:** `C:\Users\nguye\OneDrive\Desktop\Governance V2 (MVP).lnk`
   - **EXE SHA-256 Parity:** `C2F62BB5B4A9CD651B1F2648BB83BAF1650F5F22ECC8A50F4DED85A235D558AC` (`PARITY_VERIFIED=True`)
   - **Bridge SHA-256 Parity:** `A266900B58FC5C45E9B7AE11E8309B0DA5CB0AF12B0991D049CE786DE83AC6ED` (`PARITY_VERIFIED=True`)
   - **Real-Host Smoke/Lifecycle Check (isolated `--data-dir`):** `LAUNCH_PID=15640`, `WINDOW_TITLE=Governance V2 Workspace`, `STORE_INITIALIZED=True`, `DUPLICATE_EXIT_CODE=2`, `GRACEFUL_CLOSE=True`, `EXITED_CLEANLY=True`, `LINGERING_DESKTOP=0`, `LINGERING_BRIDGE=0`, `RESTART_EXIT_CODE=0`.
5. **Reproducible Visual Evidence:**
   - [installed-dashboard.png](evidence/gov-p1-5/installed-dashboard.png) (`1550x975` DPI-aware `PrintWindow` capture of installed `GovernanceV2Desktop.exe` showing active `Dashboard` highlight, `System Health: HEALTHY`, `Owner Local Approval Authority (R6)`, and `store_initialized` activity).

---

## 7. Findings Classified by Severity

| Severity | Finding | Resolution / Status |
|---|---|---|
| **Functional (Fixed)** | `projects.register` existed in `core-desktop-bridge.js` but was unexposed in `ICoreBridgeClient` / `WorkspaceViewModel` / `MainWindow.xaml`. | **FIXED** — Wired end-to-end with validation & tests. |
| **Functional (Fixed)** | Missing single-instance `Mutex` guard, startup `bridgePath` check, `DispatcherUnhandledException`, and synchronous bridge disposal in `OnExit()`. | **FIXED** — Implemented in `App.xaml.cs` and verified on installed exe. |
| **Functional (Fixed)** | `StdioCoreBridgeClient` error-message mismatch (`error` vs `message`) on `tasks.approve`/`tasks.reject`/`owner.enroll`; stale `SelectedDoc`/`DocContent` on project switch; `runtimeState` duplication in `RefreshEvidenceAsync`. | **FIXED** — Remediated and covered by xUnit tests. |
| **UI / Usability (Fixed)** | Active sidebar nav button did not highlight (`bool` vs string `Tag` trigger), missing empty-state messages, missing provenance fields in `Local Evidence`, missing `ConnectionHealth`/`ToolsCount`/`Error` in `MCP Status`. | **FIXED** — Remediated in `DarkTheme.xaml` & `MainWindow.xaml`; verified in `installed-dashboard.png`. |
| **Non-Blocking Gap** | Interactive multi-tab clicking, `MessageBox` confirmation dialogs, and Owner visual sign-off across all 7 modules require live human inspection. | **`OWNER MANUAL ACCEPTANCE REQUIRED`** (see Section 9). |

---

## 8. Remaining Limitations & Known Gaps

- **`GOV-P1-0` / `GOV-P1-4` Not Yet Executed:** `MCP Status` honestly reports `TunnelState=NOT_CONFIGURED` and `ChatGptWebVerified=False` until `GOV-P1-0` and `GOV-P1-4` run after `GOV-P1-5` acceptance.
- **Frozen Legacy V1 Untouched:** `%LOCALAPPDATA%\Governance\Desktop` and `implementation/broker/state/` remain untouched per `ADR-004` / `NFR-03` until Owner acceptance of V2.
- **Tasks / Kanban Layout:** Displays `Task Inbox` and `Core Tasks` side-by-side rather than multi-column drag-and-drop Kanban.

---

## 9. Owner GUI Acceptance Checklist (`OWNER MANUAL ACCEPTANCE REQUIRED`)

1. **Launch:** Double-click `Governance V2 (MVP).lnk` on Desktop -> opens `Governance V2 Workspace` directly with no login/unlock screen.
2. **Dashboard:** Confirm `System Health`, `Registered Projects`, `Pending Owner Approvals`, `Recent Activity`, and `Inspect / Enroll Owner SID...` display cleanly without clipping.
3. **Projects:** Register `C:\PROJECT\Governance` (e.g., ID `gov-core`, Name `Governance`) -> appears in list; clicking `Browse Project Documents` switches to `Documents`.
4. **Documents:** Select `docs/README.md` -> readable UTF-8 content appears; no source trees copied.
5. **Tasks / Kanban:** Confirm Inbox and Core Tasks render cleanly (`Approve Selected` / `Reject Selected` prompt explicit `MessageBox` confirmation when an Inbox item is selected).
6. **Local Evidence & MCP Status & Activity:** Confirm 5-state evidence + provenance renders, `MCP Status` shows `NOT_CONFIGURED` / `ChatGptWebVerified=False` (not faked online), and `Activity` lists audit events.
7. **Single-Instance & Exit:** Launching shortcut a second time shows `"already running"` notice; closing window exits cleanly.
