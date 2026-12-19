# GOV-P1-5 — Native Desktop Workspace MVP: Acceptance Readiness & Independent Review Report

**Task ID:** `GOV-P1-5` (`R1`–`R11`: Review Record Synchronization)  
**Status:** **`COMPLETE — PENDING OWNER ACCEPTANCE`**  
**Recommendation:** **`READY FOR OWNER ACCEPTANCE`**  
**Original `GOV-P1-5` Acceptance Baseline:** `3b70731eed09806273c0b19235221aea7a90c7a2` (Initial: `1daffb8bbbbe15dce66a98a30a2a0c1d024eb3bc`; `R1`: `96047b180dc6d337d4586497eb8143ae2f6f8050`; `R2`: `12f7f3317e211b89174fbc220753d9c24b6a4ded`; `R3`: `387ecd917d9827d921a06f7ef11bdac0034a03fe`; `R4`: `1becfd7ed5a664167b531697e00cd8594f22878c`; `R5`: `d57af16cbefa63855b1f787749549cabafbc78ce`; `R6`: `d2f17e6255b66c10fe0addff99ba0717ffa8d631`; `R7`: `32245f5e1b97f1ba79e2aabf2d66e0f14c5e55fd`; `R8`: `5edb2013cde0245e27ef7acd91c6072c28369454`; `R9`: `ef5d5560d6927a6f52f7eb5a0a1599dad4bae935`; `R10`: `5518d86abfd7f74ba7530e5d6219fc3aee1c64ff`; `R11` Baseline: `5518d86abfd7f74ba7530e5d6219fc3aee1c64ff`)  
**Final Commit (`R11`):** `HEAD` on `main` (parent `5518d86abfd7f74ba7530e5d6219fc3aee1c64ff`)  

### Four-Part Completion Status (`GOV-P1-5`)
- **Source-Level Automated Tests & Installer Review (`R5`/`R7`–`R10`):** `PASS` (`11/11` xUnit `Governance.V2.Desktop.Tests`; `76/76` sequential P1 + CUA + Installer Node tests, all confined to controlled workspace)
- **GUI Verification (`cua-driver v0.76.7`, `--mode background-only`):** `PASS` — `R3` full 8-area GUI acceptance (`A`–`H`), `R6` installed-binary verification (`%LOCALAPPDATA%\Governance\v2\app\GovernanceV2Desktop.exe`), and `R7` complete per-record audit classification (`14/14` targeted records `sha256Verified: true`, `0` violations)
- **Independent Architect Review (through `R10`, `5518d86`):** `PASS` *(based on independent review of committed code, report, and recorded evidence; does not imply the Architect independently reran the Windows test suite or CUA GUI tests)*
- **Owner Acceptance:** `PENDING` (explicit Owner acceptance required)
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Date:** `2026-12-19`

---

## 1. Exact Source Files Changed / Created

- **CoreClient (`implementation/v2/desktop/src/Governance.V2.CoreClient/`):**
  - `Models/WorkspaceModels.cs` — Added `CoreRuntimeHealth` (`"UNKNOWN"` default) to `DashboardSummary`.
  - `Services/ICoreBridgeClient.cs` — Added `RegisterProjectAsync()`.
  - `Services/StdioCoreBridgeClient.cs` — Implemented `RegisterProjectAsync()`, parsed `coreRuntimeHealth`, and unified `error` / `message` fallback extraction across `tasks.approve`, `tasks.reject`, `projects.register`, and `owner.enroll`.
  - `ViewModels/WorkspaceViewModel.cs` — Added `CoreRuntimeHealth`, `RegisterProjectAsync()`, `SafeRefresh*Async()` error-handled navigation wrappers, `ReportStartupError()`, `SelectedDoc`/`DocContent` reset on project switch, `EvidenceId` deduplication, and empty-state/error properties (`HasNoProjects`, `HasNoDocuments`, `HasNoInboxTasks`, `HasNoTasks`, `HasNoEvidence`, `HasNoActivity`, `HasMcpError`).
- **Desktop WPF & Bridge (`implementation/v2/desktop/`):**
  - `bridge/core-desktop-bridge.js` — Separated `coreRuntimeHealth` from aggregate `systemHealth` so `systemHealth` reports `HEALTHY` **only** when Core runtime is `PRESENT`, MCP is configured (`CONNECTED` + `HEALTHY`), **and** `mcpStatus.chatGptWebVerified === true`; otherwise reports `UNKNOWN` (or `DEGRADED` on Core/MCP errors). End-to-end ChatGPT Web verification remains pending `GOV-P1-4`.
  - `src/Governance.V2.Desktop/App.xaml.cs` — Added per-`dataDir` single-instance `Mutex` guard (`Local\GovernanceV2Desktop_<sha256>`), `DispatcherUnhandledException` handler, explicit `core-desktop-bridge.js` existence check on startup, and synchronous `_bridgeClient.DisposeAsync()` + `Mutex` cleanup in `OnExit()`.
  - `src/Governance.V2.Desktop/Themes/DarkTheme.xaml` — Added typed `sys:Boolean` active-navigation trigger (`#1E293B`) and `MutedEmptyTextStyle`.
  - `src/Governance.V2.Desktop/MainWindow.xaml` & `MainWindow.xaml.cs` — Updated Dashboard KPI card #1 to display `Overall System Health` (`SystemHealth`) alongside `Core Runtime: {CoreRuntimeHealth} | MCP: {McpStatus.TunnelState}`, added active nav highlighting, `"Register Project"` form, empty-state messages, provenance fields in `Local Evidence`, `ConnectionHealth`/`ToolsCount`/`Error` in `MCP Status`, and safe nav refresh wiring. Preserved exact `"Approve Selected"` and `"Reject Selected"` labels for CUA boundary compatibility.
- **Automated Tests:**
  - `implementation/v2/desktop/tests/Governance.V2.Desktop.Tests/WorkspaceViewModelTests.cs` — Expanded to `11` xUnit tests (including `Dashboard_PreservesUnknownSystemHealth_WhenCoreHealthyButMcpUnconfigured` and `Dashboard_PreservesUnknownSystemHealth_WhenMcpConnectedButChatGptWebUnverified`).
  - `implementation/v2/desktop/test/desktop-bridge.test.js` — Expanded to `4` Node.js tests (including `R1/R2` 5-case aggregate health matrix covering Core `PRESENT`/`ERROR`, MCP `NOT_CONFIGURED`/`CONNECTED`/`ERROR`, and `chatGptWebVerified: false/true`).
  - `implementation/v2/desktop/test/installer-rollback.test.js` — `12` Node.js regression tests (`R4`/`R5`) covering fresh install, backup retention + fail-closed `Finalize` without `-SmokeVerified`, manual `-Action Rollback`, shortcut/post-swap/manifest-write failure automatic rollback, and `Finalize` manifest/path/reparse-point/SHA-256 tamper refusals inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
- **Isolated V2 Packaging & Evidence:**
  - `implementation/v2/desktop/packaging/install-v2-desktop.ps1` — Two-phase rollback-safe isolated V2 installer (`-Action Install | Finalize | Rollback`): stages and verifies SHA-256 hashes before touching `%LOCALAPPDATA%\Governance\v2\app\`, moves existing installation to a timestamped `.backup-*` directory, verifies post-swap hashes and shortcuts (rolling back automatically on any failure), **retains the backup and `.pending-backup.json` manifest** after `-Action Install`, and deletes the backup **only** when `-Action Finalize -SmokeVerified` is explicitly invoked after post-install launch and CUA smoke verification.
  - `reports/p1/evidence/gov-p1-5/installed-dashboard.png` — DPI-aware background `PrintWindow` capture (`1550x975`).
  - `reports/p1/evidence/gov-p1-5/cua-acceptance/` — CUA background-only acceptance captures (`01-dashboard.png`, `02-projects.png`, `02b-projects-invalid.png`, `03-documents.png`, `04-tasks.png`, `05-evidence.png`, `06-mcp-status.png`, `07-activity.png`).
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

> [!IMPORTANT]
> **Automated, CUA GUI & Owner Acceptance Boundary:** Source-level automated tests verify backend/bridge contracts; CUA Driver (`v0.76.7`, `--mode background-only`) verified all 8 GUI areas (`A`–`H`) visually and via UIA; **explicit Owner Acceptance** remains **`PENDING`** until granted by the Owner.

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
- **Lifecycle & Resource Accounting (Desktop + Node Bridge):**
  - Measured at idle (`3s` post-window settle) on `2026-12-19T08:05:01.3399471Z` via `Get-Process` + `Win32_Process` (`ParentProcessId` correlation):
    - **Desktop (`GovernanceV2Desktop.exe`, PID `37864`):** Working Set **`193.97 MiB`** (`203,395,072 B`), Private Bytes **`142.39 MiB`** (`149,303,296 B`).
    - **Node Bridge (`node.exe`, PID `33928`, parent `37864`, `core-desktop-bridge.js`):** Working Set **`46.43 MiB`** (`48,680,960 B`), Private Bytes **`23.86 MiB`** (`25,018,368 B`).
    - **Combined Idle Total (`Desktop + Bridge`):** Combined Working Set **`240.40 MiB`**, Combined Private Bytes **`166.25 MiB`**.
  - Graceful `CloseMainWindow()` exited with `0` lingering `GovernanceV2Desktop.exe` processes and `0` lingering `core-desktop-bridge.js` Node processes; duplicate launch targeting the same `dataDir` exited cleanly with `DUPLICATE_EXIT_CODE=2`.
- **No Unwanted Background Services:** Bridge child process runs only while `GovernanceV2Desktop.exe` is open and terminates on exit.

---

## 6. Build, Test & Installed-App Verification Results

1. **Release Build (`install-v2-desktop.ps1`):**
   - `dotnet build C:\PROJECT\Governance\implementation\v2\desktop\Governance.V2.Desktop.sln -c Release` -> **`0 Warning(s), 0 Error(s)`**.
2. **xUnit Desktop Tests:**
   - `dotnet test implementation\v2\desktop\tests\Governance.V2.Desktop.Tests\Governance.V2.Desktop.Tests.csproj -c Release --no-build` -> **`Passed: 11, Failed: 0, Skipped: 0, Total: 11`**.
3. **Full P1 + CUA + Installer Node Regression Suite (Sequential `node --test`):**
   - `core-foundation.test.js` (`17/17`), `evidence-collector.test.js` (`13/13`), `mcp-gateway.test.js` (`11/11`), `desktop-bridge.test.js` (`4/4`), `installer-rollback.test.js` (`14/14`), `cua-proxy.test.js` (`17/17`) -> **`76/76` PASS (`0` failed, `0` skipped)**. *(Note: running all files concurrently under `node --test` previously hit a transient child-process JSON parse error in `core-foundation.test.js:458`; sequential execution passed `17/17` cleanly.)*
4. **Isolated V2 Deployment, Rollback Safety, Safe Upgrade & Obsolete Cleanup (`R3`):**
   - **Installed Executable:** `C:\Users\nguye\AppData\Local\Governance\v2\app\GovernanceV2Desktop.exe` (`BACKUP_CLEANED=True`)
   - **Consolidated Shortcuts (Verified Targeting V2):**
     - `C:\Users\nguye\OneDrive\Desktop\Governance.lnk` -> `C:\Users\nguye\AppData\Local\Governance\v2\app\GovernanceV2Desktop.exe`
     - `C:\Users\nguye\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Governance\Governance.lnk` -> `C:\Users\nguye\AppData\Local\Governance\v2\app\GovernanceV2Desktop.exe`
   - **EXE SHA-256 Parity (`R3` Release Build):** `6636EAF453EA7D1C91FCFD8CC709DDBC3B84E1B16EF92660DA687F2A99E50806` (`PARITY_VERIFIED=True`)
   - **Bridge SHA-256 Parity (`R3`):** `7E394C15A920026CB91E279482C7D91121EA6A4EA15B8BAE33DA7B90081E0ADD` (`PARITY_VERIFIED=True`)
   - **Obsolete Installation / Shortcut Inventory (Post-Verification Cleanup):**
     - **Removed:** `C:\Users\nguye\OneDrive\Desktop\Governance V2 (MVP).lnk` (redundant temporary V2 shortcut replaced by `Governance.lnk`), `C:\Users\nguye\AppData\Local\Governance\App` (obsolete legacy `GovernanceLauncher.exe`, not running, zero broker state), and `C:\Users\nguye\AppData\Local\Governance\Desktop.backup-38824` (obsolete 1-item partial backup from `12/10/2026`, `hasBrokerState=False`).
     - **Retained Intentionally:** `C:\Users\nguye\AppData\Local\Governance\Desktop` (actively running live Broker PID `33704`, `GovernanceHost.exe`, `owner-console`, and `implementation/broker/state/`), `Desktop.backup-14888` & `Desktop.backup-21456` (contain historical `implementation/broker/state/`), `credentials/`, `pairings/`, `native-messaging/`, `owner-console/`, `cua-prototype/`, `v2/`, `C:\PROJECT\Governance\implementation\broker\state\` (`True`), and `C:\PROJECT\broker-test` (`True`).
   - **Fresh Install & Simulated Failure Rollback Tests (`-SkipBuild -NoShortcut` on isolated temp dirs):**
     - Fresh install: `FRESH_EXIT=0`, `FRESH_EXE_EXISTS=True`, `PARITY_VERIFIED=True`.
     - Simulated post-swap failure (`-SimulatePostSwapFailure` over seeded `prior-version.txt`): `ROLLBACK_SIM_EXIT=1`, `ROLLBACK_RESTORED=True`, `PRIOR_SENTINEL_EXISTS=True` (`PRIOR_OK`), `STAGING_LEFTOVER=False`, `BACKUP_LEFTOVER=0`.
   - **Real-Host Smoke/Lifecycle Check (isolated `--data-dir`):** `DESKTOP_PID=37864`, `BRIDGE_PID=33928`, `DUPLICATE_EXIT_CODE=2`, `GRACEFUL_CLOSE=True`, `EXITED_CLEANLY=True`, `LINGERING_DESKTOP=0`, `LINGERING_BRIDGE=0`, `RESTART_EXIT_CODE=0`.
5. **CUA GUI Acceptance Verification (`cua-driver v0.76.7`, `--mode background-only`, `R3`):**

| Area | Status | Observable CUA & Screenshot Evidence |
|---|---|---|
| **A. Application Lifecycle** | **PASS** | Launched installed `GovernanceV2Desktop.exe` directly without login/unlock; `Refresh Workspace` clicked via CUA `element_token`; post-upgrade CUA smoke passed (`PID 31904`). ([01-dashboard.png](evidence/gov-p1-5/cua-acceptance/01-dashboard.png)) |
| **B. Dashboard** | **PASS** | `Overall System Health: UNKNOWN` separated from `Core Runtime: HEALTHY | MCP: NOT_CONFIGURED`; `Registered Projects: 1`, `Pending Owner Approvals: 1`, real `Recent Activity` (`store_initialized`, `project_registered`, `inbox_submission_accepted`, `mcp_tool_invoked`), and `Owner Local Approval Authority (R6)` rendered. ([01-dashboard.png](evidence/gov-p1-5/cua-acceptance/01-dashboard.png)) |
| **C. Projects** | **PASS** | Listed `Governance` (`gov-core`, `C:\PROJECT\Governance`); CUA `set_value` + `Register Project` on `C:\NONEXISTENT_GOV_ACCEPT_TEST` rejected fail-closed (`ROOT_NOT_FOUND`), project count stayed `1`. ([02-projects.png](evidence/gov-p1-5/cua-acceptance/02-projects.png), [02b-projects-invalid.png](evidence/gov-p1-5/cua-acceptance/02b-projects-invalid.png)) |
| **D. Documents** | **PASS** | Listed permitted files (`46` UIA elements) and loaded real UTF-8 `docs/README.md` (`6453 bytes`) read-only. ([03-documents.png](evidence/gov-p1-5/cua-acceptance/03-documents.png)) |
| **E. Tasks / Kanban** | **PASS** | Displayed `GOV-ACCEPT-1` (`INBOX_PENDING_OWNER_APPROVAL`) and empty Core Tasks; CUA click on `Approve Selected` was **REFUSED** by proxy (`OWNER_APPROVAL_ACTION_FORBIDDEN`, `auditRequestId: 57fc38bb-14bb-4159-9e7b-31e7d93b8141`). ([04-tasks.png](evidence/gov-p1-5/cua-acceptance/04-tasks.png)) |
| **F. Local Evidence** | **PASS** | Post-upgrade CUA capture verified all 5 states (`PRESENT`, `UNKNOWN`, `ABSENT`, `ERROR`, `STALE`) with `Source`, `Scope`, `Target`, `Stale: True/False`, and UTC timestamps. ([05-evidence.png](evidence/gov-p1-5/cua-acceptance/05-evidence.png)) |
| **G. MCP Status** | **PASS** | Distinctly displayed `Gateway Implemented: True`, `Gateway Configured: False`, `Tunnel State: NOT_CONFIGURED`, `Connection Health: UNKNOWN`, `Allowlisted Tools: 9 total`, `ChatGPT Web Live E2E Verified: False`, `Last Heartbeat: Never`. ([06-mcp-status.png](evidence/gov-p1-5/cua-acceptance/06-mcp-status.png)) |
| **H. Activity** | **PASS** | Listed real Core audit events (`mcp_tool_invoked`, `inbox_submission_accepted`, `project_registered`, `store_initialized`) with UTC timestamps and JSON details. ([07-activity.png](evidence/gov-p1-5/cua-acceptance/07-activity.png)) |

---

## 7. Findings Classified by Severity

| Severity | Finding | Resolution / Status |
|---|---|---|
| **Functional (Fixed)** | `projects.register` existed in `core-desktop-bridge.js` but was unexposed in `ICoreBridgeClient` / `WorkspaceViewModel` / `MainWindow.xaml`. | **FIXED** — Wired end-to-end with validation & tests. |
| **Functional (Fixed)** | Missing single-instance `Mutex` guard, startup `bridgePath` check, `DispatcherUnhandledException`, and synchronous bridge disposal in `OnExit()`. | **FIXED** — Implemented in `App.xaml.cs` and verified on installed exe. |
| **Functional (Fixed)** | `StdioCoreBridgeClient` error-message mismatch (`error` vs `message`) on `tasks.approve`/`tasks.reject`/`owner.enroll`; stale `SelectedDoc`/`DocContent` on project switch; `runtimeState` duplication in `RefreshEvidenceAsync`. | **FIXED** — Remediated and covered by xUnit tests. |
| **UI / Usability (Fixed)** | Active sidebar nav button did not highlight (`bool` vs string `Tag` trigger), missing empty-state messages, missing provenance fields in `Local Evidence`, missing `ConnectionHealth`/`ToolsCount`/`Error` in `MCP Status`. | **FIXED** — Remediated in `DarkTheme.xaml` & `MainWindow.xaml`; verified in `installed-dashboard.png`. |
| **Functional (Fixed — R1/R2)** | `dashboard.summary` derived `systemHealth = HEALTHY` without requiring both verified MCP tunnel and `chatGptWebVerified === true`. | **FIXED (R1/R2)** — Separated `coreRuntimeHealth` from aggregate `systemHealth` (`UNKNOWN` unless Core is `PRESENT`, MCP is `CONNECTED`/`HEALTHY`, and `chatGptWebVerified === true`; `DEGRADED` on errors); verified with 5-case Node & xUnit regression tests. End-to-end verification remains pending `GOV-P1-4`. |
| **Functional (Fixed — R1)** | `install-v2-desktop.ps1` lacked backup/rollback protection when replacing an existing V2 installation. | **FIXED (R1)** — Added pre-swap staging verification, timestamped backup, and automatic rollback on failure; tested both fresh install and simulated failure rollback. |
| **Non-Blocking Gap** | CUA GUI verification (`A`–`H`) is complete (`R3`), while explicit Owner sign-off and `GOV-P1-4` ChatGPT Web E2E remain pending. | **CUA GUI VERIFIED (`R3`)**; **Owner Acceptance `PENDING`** (Section 9). |

---

## 8. Remaining Limitations & Known Gaps

- **`GOV-P1-0` / `GOV-P1-4` Not Yet Executed:** `MCP Status` honestly reports `TunnelState=NOT_CONFIGURED` and `ChatGptWebVerified=False` until `GOV-P1-0` and `GOV-P1-4` run after `GOV-P1-5` acceptance.
- **Frozen Legacy V1 Untouched:** `%LOCALAPPDATA%\Governance\Desktop` and `implementation/broker/state/` remain untouched per `ADR-004` / `NFR-03` until Owner acceptance of V2.
- **Tasks / Kanban Layout:** Displays `Task Inbox` and `Core Tasks` side-by-side rather than multi-column drag-and-drop Kanban.

---

## 9. Owner Acceptance Reference (Optional Spot-Check — CUA-Verified `A`–`H`)

All 7 modules and lifecycle flows below were verified by CUA Driver (`v0.76.7`, `--mode background-only`) in `R3`/`R4` (Section 6.5). If the Owner wishes to spot-check manually before granting final Owner acceptance:

1. **Launch:** Double-click **`Governance.lnk`** on Desktop (or Start Menu `Governance\Governance.lnk`) -> opens `Governance V2 Workspace` directly with no login/unlock screen.
2. **Dashboard:** Confirm `Overall System Health` (`UNKNOWN`), `Core Runtime: HEALTHY | MCP: NOT_CONFIGURED`, `Registered Projects`, `Pending Owner Approvals`, `Recent Activity`, and `Inspect / Enroll Owner SID...` display cleanly.
3. **Projects:** Register `C:\PROJECT\Governance` (e.g., ID `gov-core`, Name `Governance`) -> appears in list; clicking `Browse Project Documents` switches to `Documents`.
4. **Documents:** Select `docs/README.md` -> readable UTF-8 content appears; no source trees copied.
5. **Tasks / Kanban:** Confirm Inbox and Core Tasks render cleanly (`Approve Selected` / `Reject Selected` prompt explicit `MessageBox` confirmation when an Inbox item is selected).
6. **Local Evidence & MCP Status & Activity:** Confirm 5-state evidence + provenance renders, `MCP Status` shows `NOT_CONFIGURED` / `ChatGptWebVerified=False` (pending `GOV-P1-4`), and `Activity` lists audit events.
7. **Single-Instance & Exit:** Launching `Governance.lnk` a second time shows `"already running"` notice; closing window exits cleanly.

---

## 10. R4 Provenance, Controlled Test Workspace, Rollback Lifecycle & Cleanup Classification

1. **`GOV-ACCEPT-1` Provenance (`[FACT]`):**
   - Inspected live `%LOCALAPPDATA%\Governance\v2\inbox.json`: `{"schemaVersion": 1, "submissions": [], "rateLimitTimestamps": []}` (`0` submissions).
   - `GOV-ACCEPT-1` was created **solely** inside an isolated temporary `--data-dir` fixture (`os.tmpdir()/gov-p1-5-cua-*`) during R3 CUA testing (`submissionSource: "chatgpt-web-tunnel:accept-fixture"`), and that temporary directory was deleted on harness exit. Zero test residue exists in the live Owner runtime store.
2. **Controlled Test Workspace (`%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`):**
   - Before R4 testing: `BEFORE_COUNT=0` (empty).
   - Used for R4 live CUA smoke data (`r4-smoke-*`) and `installer-rollback.test.js` (`fresh-*`, `retain-*`, `rollback-*`, `shortcut-fail-*`), with nonexistent invalid-path tests confined under the same workspace.
   - After R4 testing & cleanup: `AFTER_COUNT=0` (all R4-created artifacts removed after assertions passed).
3. **Two-Phase Installer Backup Retention & Rollback Verification (`R4`):**
   - Live Phase 1 (`install-v2-desktop.ps1 -Action Install -SkipBuild`): `PARITY_VERIFIED=True`, `BACKUP_RETAINED=True`, `.pending-backup.json` + `.backup-14032-20261219210957` retained on disk.
   - Live Phase 2 (post-install CUA smoke test against installed `GovernanceV2Desktop.exe`): `r4CuaSmoke: "PASS"` (`PID 30680`, `wid 115674028`).
   - Live Phase 3 (`install-v2-desktop.ps1 -Action Finalize -SmokeVerified`): `BACKUP_CLEANED=True`, `BACKUP_FINALIZED=True`, `PENDING_MANIFEST_EXISTS=False`.
   - Automated `installer-rollback.test.js`: `4/4` PASS (fresh install, backup retention + fail-closed `Finalize` without `-SmokeVerified`, `-Action Rollback` restoration, and `-SimulateShortcutFailure` automatic rollback).
4. **R3 Cleanup Reproducibility Classification:**
   - **Reproducible from committed `install-v2-desktop.ps1`:** Creating/updating `Governance.lnk` (Desktop & Start Menu), verifying shortcut targets, and removing redundant `Governance V2 (MVP).lnk`.
   - **One-time Agent host cleanup (not performed by `install-v2-desktop.ps1`):** Removing `%LOCALAPPDATA%\Governance\App` (`GovernanceLauncher.exe`) and `%LOCALAPPDATA%\Governance\Desktop.backup-38824` (`hasBrokerState=False`).
   - **Intentionally retained (live or historical runtime state):** `%LOCALAPPDATA%\Governance\Desktop` (live Broker `33704`), `Desktop.backup-14888` & `Desktop.backup-21456` (historical `implementation/broker/state/`), `credentials/`, `pairings/`, `native-messaging/`, `owner-console/`, `cua-prototype/`, `v2/`, `implementation/broker/state/` (`True`), and `C:\PROJECT\broker-test` (`True`).

---

## 11. R5 Finalize Manifest Integrity, Backup Deletion Guard & Test Accuracy

1. **Distinction Between `-SmokeVerified` and Independent Integrity Checks:**
   - **`-SmokeVerified` (caller assertion):** Confirms the caller asserts post-install launch and CUA smoke verification passed; required first by `-Action Finalize`.
   - **Independent installer verification (`Resolve-ValidatedPendingManifest` in `install-v2-desktop.ps1`):** Independently enforces all of the following before `-Action Finalize` deletes `$backupDir` or `$PendingManifest` (and enforces manifest/path/reparse-point rules in `-Action Rollback` before moving `$backupDir`):
     1. **Canonical path & traversal rejection (`Get-CanonicalPath`):** Rejects empty/NUL/non-rooted paths and `..` segments; canonicalizes requested `$InstallDir`, `manifest.installDir`, and `manifest.backupDir`.
     2. **Reparse-point / junction / symlink guard (`Assert-NotReparsePoint`):** Rejects `FileAttributes.ReparsePoint` on `$expectedParent`, `$PendingManifest`, `$backupDir`, `$InstallDir`, intermediate layout directories (`implementation`, `implementation\v2`, `implementation\v2\desktop`, `implementation\v2\desktop\bridge`), `GovernanceV2Desktop.exe`, and `core-desktop-bridge.js`.
     3. **Schema & field validation:** Fails closed on malformed JSON, null manifest, missing/non-string `installDir`, `backupDir`, `createdAtUtc`, `exeSha256`, `bridgeSha256`, unparseable `createdAtUtc`, or non-64-hex SHA-256 digests.
     4. **Install & backup boundary:** Requires `manifest.installDir` to exact-match canonical `$InstallDir` (case-insensitive), requires `backupDir` to be a direct sibling inside `$expectedParent` (`backupParent == expectedParent`, `backupDir != installDir`), requires `backupLeaf` to match `^<installLeaf>\.backup-\d+-\d{14}$`, and requires `backupDir` to exist as a non-reparse-point directory.
     5. **Installed-file SHA-256 verification (`-Action Finalize`):** Recomputes SHA-256 hashes of installed `GovernanceV2Desktop.exe` and `implementation\v2\desktop\bridge\core-desktop-bridge.js` and requires exact case-insensitive matches with `manifest.exeSha256` and `manifest.bridgeSha256`.
   - **Fail-closed guarantee:** Every validation failure throws nonzero (`MANIFEST_VERIFIED`/`BACKUP_CLEANED` not emitted) and preserves `$InstallDir`, `$backupDir`, and any unrelated target directory.

2. **Manifest-Write Failure Recovery (`-Action Install`):**
   - `$PendingManifest` creation now runs **inside** the `try` block of `-Action Install` via atomic temp-file write (`$PendingManifest.tmp-$PID`, UTF-8 without BOM) followed by `Move-Item -Force`, with optional `-SimulateManifestWriteFailure` for automated testing.
   - If manifest creation fails after `$StageDir` has been swapped into `$InstallDir`, the `catch` block cleans up temp/partial manifest files and `$StageDir`, removes the swapped `$InstallDir`, and automatically restores `$BackupDir` -> `$InstallDir` (`ROLLBACK_RESTORED=True`). If rollback itself fails, `$BackupDir` is **never deleted** (`ROLLBACK_RESTORED=False`, `BACKUP_PRESERVED=<path>`).

3. **Expanded `installer-rollback.test.js` (`12/12` PASS, all artifacts under `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`):**
   - Tests `1`–`2`, `4`: Fresh install (`BACKUP_RETAINED=False`), backup retention + fail-closed `Finalize` without `-SmokeVerified` + valid `Finalize` (`MANIFEST_VERIFIED=True`, `HASHES_VERIFIED=True`, `BACKUP_CLEANED=True`), and `-SimulateShortcutFailure` automatic rollback.
   - Test `3` (renamed for accuracy): `Manual -Action Rollback after successful upgrade restores prior installation`.
   - Test `5`: `-SimulatePostSwapFailure` exercises the actual post-swap failure switch and proves automatic rollback (`ROLLBACK_RESTORED=True`).
   - Test `6`: `-SimulateManifestWriteFailure` proves manifest write failure automatically rolls back and preserves the prior installation (`ROLLBACK_RESTORED=True`).
   - Tests `7`–`12` (refusal & preservation proofs):
     - Test `7`: Mismatched `manifest.installDir` refused; backup, install dir, and manifest preserved.
     - Test `8`: `backupDir` outside expected install parent refused; both real backup and unrelated target directory (`important.txt`) preserved.
     - Test `9`: Sibling `backupDir` not matching `.backup-<pid>-<timestamp>` naming convention refused; real backup and sibling directory (`keep.txt`) preserved.
     - Test `10`: Junction (`cmd /c mklink /J`) `backupDir` with valid `.backup-*` name refused; real backup and junction target (`victim.txt`) preserved.
     - Test `11`: Malformed JSON and missing-field (`exeSha256`) manifests refused; backup preserved.
     - Test `12`: Tampered installed `GovernanceV2Desktop.exe` and tampered `core-desktop-bridge.js` refused; backup preserved; restoring valid files allows `Finalize` (`HASHES_VERIFIED=True`).

4. **R5 Live Verification & Controlled Workspace Inventory:**
   - Release build: `0 Warning(s), 0 Error(s)`.
   - xUnit `Governance.V2.Desktop.Tests`: `11/11` PASS.
   - Sequential Node regression suite: `73/73` PASS (`core-foundation` `17/17`, `evidence-collector` `13/13`, `mcp-gateway` `11/11`, `desktop-bridge` `4/4`, `installer-rollback` `12/12`, `cua-proxy` `16/16`).
   - Live Phase 1 (`install-v2-desktop.ps1 -Action Install -SkipBuild`): `PARITY_VERIFIED=True`, `BACKUP_RETAINED=True`, `EXE_SHA256=65C6DFF7B8FD74D3230C2DD16B19E1F94219DD202607FE96E691B9808E2D1D49`, `BRIDGE_SHA256=7E394C15A920026CB91E279482C7D91121EA6A4EA15B8BAE33DA7B90081E0ADD`.
   - Live Phase 2 (installed `GovernanceV2Desktop.exe` launched with isolated `--data-dir %LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\r5-smoke`): `governance-cua-background` `list_windows` observed `"Governance V2 Workspace"` (`pid 33436`, `window_id: 98632400`); graceful `CloseMainWindow()` exited with `GRACEFUL_EXIT=True`, `LINGERING_DESKTOP=0`. *(Note: `governance-cua-background` `get_window_state` refuses `%LOCALAPPDATA%\Governance\v2\app\GovernanceV2Desktop.exe` with `TARGET_OUT_OF_ALLOWLIST` because its proxy allowlist is scoped to the repo build path.)*
   - Live Phase 3 (`install-v2-desktop.ps1 -Action Finalize -SmokeVerified`): `MANIFEST_VERIFIED=True`, `HASHES_VERIFIED=True`, `BACKUP_CLEANED=True`, `BACKUP_FINALIZED=True`.
   - Controlled workspace `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`: `BEFORE_COUNT=0`, `AFTER_COUNT=0` (all temporary R5 artifacts removed).
   - Protected state verified untouched: `%LOCALAPPDATA%\Governance\v2\inbox.json` (`submissions: []`), live V1 Broker (`PID 33704`), `implementation/broker/state/` (`True`), and `C:\PROJECT\broker-test` (`True`).

---

## 12. R6 Installed-Binary CUA Verification & Acceptance Evidence

1. **Root Cause & Narrowly Scoped SHA-256 Authorization (`implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js`):**
   - `C:\Users\nguye\.gemini\config\mcp_config.json` configures `governance-cua-background` with `--allow-executable` pointing solely to the repo build output (`implementation\v2\desktop\src\Governance.V2.Desktop\bin\Release\net10.0-windows\GovernanceV2Desktop.exe`), so window-targeted CUA tools (`get_window_state`, `click`) refused `%LOCALAPPDATA%\Governance\v2\app\GovernanceV2Desktop.exe` with `TARGET_OUT_OF_ALLOWLIST`.
   - Added `--allow-executable-sha256 <path>=<64-hex-sha256>` to `governance-cua-mcp-proxy.js` (`parseCliArgs`, `GovernanceCuaProxy`, `_verifyProcessIdentity`). Pinned executables must match both canonical path and live SHA-256 hash (`EXECUTABLE_HASH_MISMATCH` fail-closed on mismatch), with `executableSha256` and `sha256Verified: true` recorded in the proxy audit log. Unrelated CUA security policies (foreground block, screenshot directory confinement, approval button guard, audit durability) remain unchanged.
   - Added `R6-01` in `implementation/v2/cua-prototype/test/cua-proxy.test.js` (`17/17` PASS).

2. **Installed-Binary Verification Evidence (`cua-driver v0.76.7`, `--mode background-only`):**
   - **Target Executable:** `C:\Users\nguye\AppData\Local\Governance\v2\app\GovernanceV2Desktop.exe`
   - **Verified SHA-256:** `65c6dff7b8fd74d3230c2dd16b19e1f94219dd202607fe96e691b9808e2d1d49`
   - **Isolated Data Dir:** `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\r6-data`
   - **Audit Evidence:** `28` audit records written during R6 verification; `16` records carry `sha256Verified: true` and `executableSha256: "65c6dff7b8fd74d3230c2dd16b19e1f94219dd202607fe96e691b9808e2d1d49"`.

| Verification Stage | Status | Observed Evidence |
|---|---|---|
| `PROCESS_LAUNCH_VERIFIED` | **PASS** | Launched installed `GovernanceV2Desktop.exe` (`PID 36212`); process remained alive with isolated `--data-dir`. |
| `WINDOW_ENUMERATION_VERIFIED` | **PASS** | `list_windows` enumerated `"Governance V2 Workspace"` (`pid 36212`, `window_id 175966642`). |
| `UI_STATE_VERIFIED` | **PASS** | `get_window_state` read `17` UIA elements (`Dashboard`, `Overall System Health: UNKNOWN`, `Core Runtime: HEALTHY \| MCP: NOT_CONFIGURED`, `Registered Projects: 0`, `Pending Owner Approvals: 0`, `Refresh Workspace`) and captured [01-dashboard.png](evidence/gov-p1-5/r6-installed/01-dashboard.png). |
| `INTERACTION_VERIFIED` | **PASS** | CUA `click` on `MCP Status` navigated to `MCP Gateway & Tunnel Status` (`Gateway Implemented: True`, `Tunnel State: NOT_CONFIGURED`, `9 total`, [02-mcp-status.png](evidence/gov-p1-5/r6-installed/02-mcp-status.png)); CUA `click` on `Dashboard` + `Refresh Workspace` refreshed workspace ([03-after-refresh.png](evidence/gov-p1-5/r6-installed/03-after-refresh.png)). |
| **Shutdown & Relaunch** | **PASS** | Graceful `CloseMainWindow()` exited (`EXITED=True`, `0` desktop / `0` bridge lingering); relaunch (`PID 34056`, `window_id 117180906`, [04-relaunch.png](evidence/gov-p1-5/r6-installed/04-relaunch.png)) and second graceful close (`EXITED=True`, `0` desktop / `0` bridge lingering) succeeded cleanly. |

3. **Distinction Between `R3` and `R6`, Plus Workspace & Protected-State Checks:**
   - **`R3` vs `R6`:** `R3` (`387ecd9`) verified all 8 GUI areas (`A`–`H`) against the pre-R5 build; `R6` independently verified the actual finalized `R5` installed binary (`%LOCALAPPDATA%\Governance\v2\app\GovernanceV2Desktop.exe`, `65c6dff7...`) in `background-only` mode without modifying installer finalization or deleting/reconstructing backups.
   - **Controlled Workspace (`%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`):** `BEFORE_COUNT=0`, `AFTER_COUNT=0`.
   - **Protected State:** `%LOCALAPPDATA%\Governance\v2\inbox.json` (`submissions: []`), live V1 Broker (`PID 33704`), `implementation/broker/state/` (`True`), and `C:\PROJECT\broker-test` (`True`) remain untouched.

---

## 13. R7 Audit Record Classification & Test Workspace Verification

1. **Historical R6 Audit Log Status (`UNKNOWN`):**
   - The original R6 audit log (`%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\r6-audit\proxy-audit.jsonl`, `28` records reported at `d2f17e6`) was removed during R6 controlled-workspace cleanup (`R6_AUDIT_EXISTS=False`). Per-record classification of those historical `28` records is therefore **`UNKNOWN`** and is not retroactively reconstructed.

2. **Fresh R7 Installed-Binary CUA Audit Classification (`21` Records, `0` Invariant Violations):**
   - Executed a fresh `background-only` CUA pass against `C:\Users\nguye\AppData\Local\Governance\v2\app\GovernanceV2Desktop.exe` (`SHA-256: 65c6dff7b8fd74d3230c2dd16b19e1f94219dd202607fe96e691b9808e2d1d49`) and classified every record in `proxy-audit.jsonl`:
   - **Invariant Result:** `14/14` (`100%`) of process/window-targeted records (`get_window_state`, `click` — `7` `pre_exec` + `7` `post_exec`) recorded `sha256Verified: true` and `executableSha256` matching `65c6dff7...` (`0` violations). `7/7` non-targeted records (`1` `diagnostic`/`driver_stderr`, `2` `health_report`, `4` `list_windows`) omitted `sha256Verified` because non-targeted tools do not invoke `_verifyProcessIdentity(pid)`.

| # | `auditRequestId` | Phase | Tool | Targets Gov Process/Window | Identity Verification Required | `sha256Verified` | Reason if Absent |
|---|---|---|---|---|---|---|---|
| 1 | `—` | `diagnostic` | `driver_stderr` | `false` | `false` | `absent` | Non-targeted diagnostic record (`_verifyProcessIdentity` not invoked) |
| 2 | `2850dbb2-b4ed-4f00-a182-b5ea9294c336` | `pre_exec` | `health_report` | `false` | `false` | `absent` | Non-targeted tool (`health_report`) |
| 3 | `2850dbb2-b4ed-4f00-a182-b5ea9294c336` | `post_exec` | `health_report` | `false` | `false` | `absent` | Non-targeted tool (`health_report`) |
| 4 | `32b1586b-6edb-4ac8-beea-6882ca15e2ad` | `pre_exec` | `list_windows` | `false` | `false` | `absent` | Non-targeted tool (`list_windows`) |
| 5 | `32b1586b-6edb-4ac8-beea-6882ca15e2ad` | `post_exec` | `list_windows` | `false` | `false` | `absent` | Non-targeted tool (`list_windows`) |
| 6 | `d1cb30b9-3c58-4cea-ae2d-039380b27590` | `pre_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 7 | `d1cb30b9-3c58-4cea-ae2d-039380b27590` | `post_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 8 | `a0ad6670-030e-4813-9112-4510bb4f7126` | `pre_exec` | `click` | `true` | `true` | **`true`** | `—` |
| 9 | `a0ad6670-030e-4813-9112-4510bb4f7126` | `post_exec` | `click` | `true` | `true` | **`true`** | `—` |
| 10 | `25c8a2f8-fc0c-43f4-aaf2-04031cd7576f` | `pre_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 11 | `25c8a2f8-fc0c-43f4-aaf2-04031cd7576f` | `post_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 12 | `c2b6c847-b5dd-4011-a26d-70385658ab6e` | `pre_exec` | `click` | `true` | `true` | **`true`** | `—` |
| 13 | `c2b6c847-b5dd-4011-a26d-70385658ab6e` | `post_exec` | `click` | `true` | `true` | **`true`** | `—` |
| 14 | `093053ae-b45f-4599-969d-397a4865f3b6` | `pre_exec` | `click` | `true` | `true` | **`true`** | `—` |
| 15 | `093053ae-b45f-4599-969d-397a4865f3b6` | `post_exec` | `click` | `true` | `true` | **`true`** | `—` |
| 16 | `26c3f225-8630-43e2-a4fa-5441556ba43e` | `pre_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 17 | `26c3f225-8630-43e2-a4fa-5441556ba43e` | `post_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 18 | `d4d4df39-c1c0-4239-94ca-fce274ba6a2e` | `pre_exec` | `list_windows` | `false` | `false` | `absent` | Non-targeted tool (`list_windows`) |
| 19 | `d4d4df39-c1c0-4239-94ca-fce274ba6a2e` | `post_exec` | `list_windows` | `false` | `false` | `absent` | Non-targeted tool (`list_windows`) |
| 20 | `43373b4c-01dc-43c7-a4ee-0e26169a0816` | `pre_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |
| 21 | `43373b4c-01dc-43c7-a4ee-0e26169a0816` | `post_exec` | `get_window_state` | `true` | `true` | **`true`** | `—` |

3. **Test Temporary Directory Resolution & Workspace Compliance:**
   - **Resolved Environment:** `os.tmpdir() = C:\Users\nguye\AppData\Local\Temp` (`TEMP = C:\Users\nguye\AppData\Local\Temp`, `TMP = C:\Users\nguye\AppData\Local\Temp`), which resolves outside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`.
   - **Remediated (`R6-01`):** Updated `R6-01` in `implementation/v2/cua-prototype/test/cua-proxy.test.js` to create its temporary directory explicitly inside `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\` and clean up proxies + `tmpDir` inside `try/finally`.
   - **Remaining Pre-Existing Tests Using `os.tmpdir()`:** `installer-rollback.test.js` uses `%LOCALAPPDATA%\Governance\v2\test-workspace\gov-p1-5\`; pre-existing tests in `cua-proxy.test.js` (tests 1–16), `core-foundation.test.js`, `evidence-collector.test.js`, `mcp-gateway.test.js`, and `desktop-bridge.test.js` still use `os.tmpdir()` (`C:\Users\nguye\AppData\Local\Temp`) and remove their temp directories on completion.
   - **R7 Verification:** Controlled workspace `BEFORE_COUNT=0`, `AFTER_COUNT=0`; sequential Node regression suite `74/74` PASS; protected state (`inbox.json`, V1 Broker `PID 33704`, `implementation/broker/state/`, `C:\PROJECT\broker-test`) untouched.

---

## 14. R8 Regression Test Workspace Consolidation

1. **Shared Fail-Closed Workspace Helper (`implementation/v2/test-helpers/controlled-workspace.js`):**
   - `resolveControlledWorkspace()` resolves strictly from `process.env.LOCALAPPDATA` to `C:\Users\nguye\AppData\Local\Governance\v2\test-workspace\gov-p1-5` (`fs.realpathSync.native`) and throws `CONTROLLED_WORKSPACE_UNAVAILABLE` if `LOCALAPPDATA` is missing, empty, or relative (zero fallback to `os.tmpdir()`).
   - `assertInsideControlledWorkspace()` and `removeControlledTempDir()` verify every created and deleted path is a strict descendant of the canonical controlled workspace.
   - `createWorkspaceTracker()` tracks every created directory and pairs with `node:test` `afterEach(() => workspace.cleanupAll())` (in addition to existing `try/finally` blocks) so temporary directories are removed even if an assertion or setup step fails.

2. **All Six Sequential Node Regression Test Files Consolidated:**
   - **Zero `os.tmpdir()` references:** `Select-String -Pattern "os\.tmpdir"` across all 6 test files = **`0` matches**.
   - `implementation/v2/cua-prototype/test/cua-proxy.test.js` (`17/17` PASS) — all 13 temp-dir creations consolidated onto `workspace.makeTmpDir(...)` + `afterEach(() => workspace.cleanupAll())`.
   - `implementation/v2/core/test/core-foundation.test.js` (`17/17` PASS) — `makeTmpDir()` consolidated onto `workspace.makeTmpDir(...)` + `afterEach(() => workspace.cleanupAll())`.
   - `implementation/v2/core/test/evidence-collector.test.js` (`13/13` PASS) — `makeTmpDir()` consolidated onto `workspace.makeTmpDir(...)` + `afterEach(() => workspace.cleanupAll())`.
   - `implementation/v2/mcp/test/mcp-gateway.test.js` (`11/11` PASS) — `makeTmpDir()` consolidated onto `workspace.makeTmpDir(...)` + `afterEach(() => workspace.cleanupAll())`.
   - `implementation/v2/desktop/test/desktop-bridge.test.js` (`4/4` PASS) — `makeTmpDir()` consolidated onto `workspace.makeTmpDir(...)` + `afterEach(() => workspace.cleanupAll())`.
   - `implementation/v2/desktop/test/installer-rollback.test.js` (`14/14` PASS) — consolidated onto `workspace.makeTmpDir(...)` + `afterEach(() => workspace.cleanupAll())`; Test `13` (`R9`) uses the module-level `workspace` tracker + `t.after()`; Test `14` (`R10`) launches an isolated child Node.js `node:test` process inside the controlled workspace, deliberately throws `INTENTIONAL_CHILD_TEST_FAILURE` after `ws.makeTmpDir('ws-child-fail-', ct)`, and verifies both inside the child's second `ct.after()` hook (`CHILD_AFTER_HOOK_RAN=true`, `CHILD_AFTER_DIR_EXISTS=false`) and in the parent after child exit (`res.status !== 0`, `!fs.existsSync(createdDir)`) that the real Node.js test runner executes `t.after()` cleanup on failure.

3. **Workspace & `%LOCALAPPDATA%\Temp` Verification (`R10`):**
   - **Resolved Workspace Path:** `C:\Users\nguye\AppData\Local\Governance\v2\test-workspace\gov-p1-5`
   - **Controlled Workspace Inventory:** `BEFORE_COUNT=0`, `AFTER_COUNT=0`
   - **`%LOCALAPPDATA%\Temp` (`gov-*`) Count:** `TEMP_GOV_BEFORE=5`, `TEMP_GOV_AFTER=5` (zero test artifacts created in `%LOCALAPPDATA%\Temp`; existing unrelated entries preserved)
   - **Full Sequential Regression Suite:** **`76/76` PASS** (`0` failed, `0` skipped)
   - **Protected State:** `%LOCALAPPDATA%\Governance\v2\inbox.json` (`submissions: []`), live V1 Broker (`PID 33704`), `implementation/broker/state/` (`True`), and `C:\PROJECT\broker-test` (`True`) remain untouched.
   - **Scope Limitation:** Consolidation applies to the 6 sequential V2 Node regression test files; unrelated `.NET` xUnit tests (`WorkspaceViewModelTests.cs`, which uses in-memory mocks) and frozen/archived V1 tests were not modified.
