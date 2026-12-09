# GOV-P2-4.7-C1 — End-User UX Research & Complete Desktop UI Redesign

**Phase:** Research & Design Only (No Implementation)  
**Status:** `RESEARCH COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline:** `03bc3343cb44e01614718be6b95d5f37db0a0e32` (`GOV-P2-4.7` Phase 3)  
**Implementation Status:** NOT STARTED (zero application source, credential, registry, or installer files modified)

---

## Executive Summary

Manual inspection by the Owner confirmed that the `.NET 10 LTS` WPF application (`GovernanceHost.exe` + `GovernanceConsole.exe`) launches natively without any browser, **but fails as a consumer desktop product** on two fronts:

1. **Critical UI Correctness Bugs (`[FACT]`):**
   - `ConsoleViewModel.cs` uses `.ConfigureAwait(false)` on async API calls, causing `ObservableCollection<T>.Clear()` / `Add()` (`Warnings`, `FilteredTasks`, `FilteredEvents`, `CredentialRoles`, `DiagnosticChecks`, `WebhookConnections`) to execute on ThreadPool threads and throw WPF's `NotSupportedException: This type of CollectionView does not support changes to its SourceCollection from a thread different from the Dispatcher thread.`
   - Because `UpdateDerivedOverviewAndTelemetry()` updates `OverallVerdict` (`READY`) and `EnginePillText` (`Broker Running`) **before** `Warnings.Clear()` throws, execution jumps to `catch` and skips `NotifyAllDerived()` — leaving `BrokerStateLabel`, `ExtensionStateLabel`, `PetPolicyLabel`, `McpStateLabel`, and `BrokerPidLabel` frozen at `UNKNOWN` / `Not running` while the header claims `READY`.
2. **Developer-Centric UX & Missing Consumer Controls:**
   - All 5 current pages expose internal infrastructure terms (`RUNNING_SUPERVISED`, `VERIFIED_OK`, `127.0.0.1:5761`, `Broker-Central`, `DPAPI`, `NTFS ACL`, `host.js`, `broker-mcp.js`).
   - **PET** and **Browser Extensions** lack dedicated consumer pages and independent **ON/OFF** switches, and are currently coupled in the backend (`host.js` authenticates as `role === 'pet'`, so `petEnabled` in `broker.js:249` currently gates `host.js`).

This report specifies a complete **consumer-first Desktop UI redesign** inspired by ChatGPT Desktop's clarity and simple ON/OFF switches, adapted to Governance's **Dark-First Precision Instrument** aesthetic, while preserving 100% of existing capabilities inside **Settings** and **Advanced Diagnostics**.

---

## 1. Comprehensive Audit of Current WPF Application

| Surface / File | Current Implementation (`[FACT]`) | End-User Assessment |
|---|---|---|
| **Overview** (`MainWindow.xaml`, `ConsoleViewModel.cs`) | Displays `System Verdict: READY` card, 4 infrastructure rows (`Governance Broker`, `PET & Edge Extension Bridge`, `MCP Bridge (broker-mcp.js)`, `Antigravity Desktop`), `Actionable Warnings`, and `Recent Activity` summary. | Too technical; raw enum badges (`RUNNING_SUPERVISED`, `UNKNOWN`); directly affected by cross-thread `Warnings.Clear()` crash that freezes row labels at `UNKNOWN`. |
| **Services & Integrations** (`MainWindow.xaml`) | Displays `Governance Broker` (`Process ID`, `Session Policy`, `Last Operation`, 4–6 lifecycle buttons), `PET & Edge Extension Bridge` (4-column mini-cards, `Probe Host`, `Pause Monitoring`, zero ON/OFF toggle), and `MCP Bridge` (`Probe MCP`, `Pause Monitoring`). | Exposes raw PIDs, supervisor ownership, and probe buttons to ordinary users; conflates PET with Edge Extension; lacks ON/OFF switches. |
| **Activity** (`MainWindow.xaml`, `ConsoleViewModel.cs`) | Segmented `Tasks` / `Events` toggle with raw `DataGrid` (`Task ID`, `Gen`, `State`, `Updated`, `Summary` / `Seq`, `Timestamp`, `Type`, `Outcome`, `Summary`) and filter dropdown/search box. | Raw `executionGen` and internal event types; default WPF `DataGrid` styling clashes with dark theme; affected by cross-thread `FilteredTasks`/`FilteredEvents` exception. |
| **Security & Credentials** (`MainWindow.xaml`) | Displays `Windows DPAPI Role Credentials` (`owner`, `worker`, `pet` with `Key ID`, `Created`, `NTFS ACL Healthy`), plus `Session & Authorization Boundaries` (`127.0.0.1 loopback`, `HttpOnly + SameSite=Strict`, `CSRF`). | Purely administrative/developer telemetry; ordinary users do not know what DPAPI, Key IDs, or `worker`/`pet` roles mean. |
| **Diagnostics & Recovery** (`MainWindow.xaml`) | `Run Diagnostics` button + checks list, `Edge Native Messaging Registration & Manifest Inspection`, and collapsed `<Expander Header="3. Bridge Readiness Probe Telemetry">` with `MaxHeight="350"` `TextBox` and `Copy Telemetry`. | Useful for troubleshooting, but currently a top-level navigation item equal in weight to Overview. |
| **Navigation & Sidebar** (`MainWindow.xaml`) | 5 `NavButtonStyle` buttons with no active-item highlight, `EnginePillText`, `Light Mode` / `Dark Mode` button, `Quit Governance` red button, and `127.0.0.1 · Broker-Central · .NET 10` footer. | Missing active tab visual indicator; red `Quit Governance` sits next to theme toggle; footer shows internal `Broker-Central` jargon. |
| **Header & Status Indicators** (`MainWindow.xaml`) | `ViewTitle`, `ViewSubtitle`, `127.0.0.1:5761` pill, `Updated HH:mm:ss`, `Commands (Ctrl+K)`, `Refresh`. | Exposes loopback port `127.0.0.1:5761` in the primary header; `Refresh` shows no loading spinner. |
| **Command Palette (`Ctrl+K`)** (`CommandPaletteDialog.xaml`) | Modal list of 12 commands (`Go to ...`, `Run Auto-start All`, `Probe MCP Bridge`, `Probe Extension Host (PET)`, `Run Full Diagnostics`, theme toggle, `Quit Governance`). | Exposes `Run Auto-start All` and `Probe ...` infrastructure commands; lacks plain consumer actions. |
| **Confirmation Dialogs** (`ConfirmDialog.xaml`) | Modal dialog with `Title`, `Body`, `Meta` box, `Cancel`, and `Confirm` (blue or red). | Solid foundation, but uses system white title bar chrome on Windows dark mode and technical wording (`session manual-stop flag`). |
| **Theme Settings** (`DarkTheme.xaml`, `LightTheme.xaml`, `App.xaml.cs`) | Runtime dictionary swap between Dark and Light themes via sidebar button. | Not persisted across restarts (`prefs.json` not implemented yet); `DataGrid`, `ComboBox`, and `Window` chrome lack dark-mode control templates. |
| **Loading / Error / Empty / Disconnected** (`MainWindow.xaml`, `ConsoleViewModel.cs`) | Single `BannerMessage` + `ToastMessage` + `IsAuthenticated` bootstrap fallback panel + `HasQuit` panel. | No loading skeleton/spinner; no empty-state guidance on Activity; `ToastMessage` never auto-dismisses; `AuthFallbackMessage` mentions `Named Pipe bootstrap code`. |
| **Window Startup, Close, Restore, Quit** (`App.xaml.cs`, `MainWindow.xaml.cs`, `DesktopHostCoordinator.cs`) | `GovernanceHost.exe` starts `server.js` hidden, launches `GovernanceConsole.exe`, focuses existing window on `ACTIVATE_CONSOLE`, and exits on `Quit Governance` while Broker stays alive. | `OnClosingAsync` in `MainWindow.xaml.cs:111` is `async void`, creating a teardown race before `LogoutAsync()` completes. |

---

## 2. Forensic Root-Cause Analysis of Current UI & Workflow Problems

### 2.1 `[FACT]` Cross-Thread WPF `CollectionView` Exception
- **Symptom:** Visible warning banner: `This type of CollectionView does not support changes to its SourceCollection from a thread different from the Dispatcher thread.`
- **Exact Root Cause:** In `implementation/desktop/src/Governance.Console/ViewModels/ConsoleViewModel.cs`, `RefreshCurrentViewAsync()` (lines `366, 374, 390, 391, 400, 411, 423`) and action methods (lines `444–580`) await with **`.ConfigureAwait(false)`**. After the first `await`, execution resumes on a **`.NET ThreadPool` thread**, not the WPF UI `Dispatcher` thread.
- When `UpdateDerivedOverviewAndTelemetry()` calls `Warnings.Clear()` / `Warnings.Add(...)` (or `ApplyActivityFilters()`, `UpdateCredentialRoles()`, `UpdateWebhooks()`, `DiagnosticChecks.Clear()`), WPF's bound `CollectionView` throws `NotSupportedException`.
- **Why Automated Tests Missed It:** `ConsoleViewModelTests.cs` instantiated `ConsoleViewModel` without a WPF `ItemsControl`/`DataGrid` bound to `ObservableCollection<T>`, so WPF's `CollectionView` thread-affinity check never ran.

### 2.2 `[FACT]` Contradictory Status Reporting
- **Symptom:** Overview shows `READY` and the sidebar footer shows `Broker Running (...)` while Services/Overview rows show `UNKNOWN` and `Broker Not running`.
- **Exact Root Cause:** Look at `RefreshCurrentViewAsync()` in `ConsoleViewModel.cs`:
  1. Line `386`: `UpdateDerivedOverviewAndTelemetry()` sets `OverallVerdict = ComputeOverallStatus(...)` (`READY`) and `EnginePillText` (`Broker Running (...)`) **first** (raising `PropertyChanged` for those two scalar properties).
  2. Immediately afterward (inside `UpdateDerivedOverviewAndTelemetry()`), `Warnings.Clear()` executes on the ThreadPool thread and **throws `NotSupportedException`**.
  3. Execution jumps straight to `catch (Exception ex)` (line `433`), displaying the `CollectionView` error in `BannerMessage` and **skipping `NotifyAllDerived()` on line `426`**.
  4. Consequently, `BrokerStateLabel`, `BrokerPidLabel`, `ExtensionStateLabel`, `PetPolicyLabel`, `McpStateLabel`, and `EdgeNmStatusLabel` never receive `PropertyChanged` and remain stuck at their initial fallback values (`"UNKNOWN"` / `"Not running"`).

### 2.3 `[FACT]` Additional Structural & UX Defects
- **Window Close `async void` Race (`MainWindow.xaml.cs:111`):** `OnClosingAsync` is `async void`; WPF can tear down the window/process before `await _authClient.LogoutAsync()` completes.
- **No Active Navigation Indicator:** All 5 sidebar buttons look identical regardless of `ActiveView`.
- **Non-Dismissing Toast:** `ToastMessage` stays visible indefinitely until another action overwrites it.
- **Unstyled Dark Controls:** `DataGrid`, `ComboBox`, and `ScrollBar` inherit default light Windows/WPF chrome inside the dark theme.
- **Consumer Friction:** Users are confronted with `DPAPI`, `NTFS ACL`, `127.0.0.1:5761`, `Broker-Central`, `host.js`, and `broker-mcp.js` on primary screens.

---

## 3. Proposed Consumer Information Architecture & Capability Mapping

### 3.1 Navigation Structure (5 Primary Consumer Sections + Hidden Advanced Diagnostics)

1. **Home** — Calm, plain-language readiness summary ("Governance is Ready" / "Needs Attention" / "Paused"), quick ON/OFF toggles for **PET** and **Browser Extensions**, AI Tool Bridge summary, primary consumer action (e.g., *Start Protection* if stopped, *Open Browser Setup* if not connected), and concise recent activity.
2. **PET** — Dedicated consumer feature page for the Governance PET capability: independent **ON/OFF** switch, plain explanation of what PET does, current persisted status, confirmation dialog when disabling, and explicit reassurance that turning PET off does not delete credentials or affect Browser Extensions.
3. **Browser Extensions** — Dedicated independent feature page: independent **ON/OFF** switch (controlling Governance's acceptance of browser extension traffic), clear explanation of Governance vs. browser responsibilities, list of supported/installed browsers (**Microsoft Edge** supported/verified; **Google Chrome** design-ready; **Opera GX** experimental), honest 4-state status display, and plain-language setup & troubleshooting steps.
4. **Activity** — Consumer-friendly **Tasks** and **Recent Activity** log with plain-language titles, simple search/filter, helpful empty state, and optional expandable details (no raw `executionGen` columns by default).
5. **Settings** — Appearance (`Dark` / `Light` theme, persisted), Startup & Window Close behavior, Security Protection summary (plain-language status without raw Key IDs), About/Version, and a discreet **"Advanced Diagnostics"** button for troubleshooting.
6. **Advanced Diagnostics** *(accessed via Settings or a subtle footer/palette link — hidden from normal consumer workflows)* — Houses all technical/admin capabilities without dropping any functionality:
   - Service lifecycle controls (`Start` / `Stop` / `Restart` Broker, `Run Auto-start All`, `Verify External Identity`, `Recover Stale Lock`).
   - Bridge probe controls (`Probe MCP`, `Probe Host`, `Pause Monitoring`).
   - `Run Diagnostics` checks + `4-Layer Communication Trace`.
   - `DPAPI Role Credentials & NTFS ACL` table (Key IDs, timestamps, ACL health).
   - `Edge Native Messaging Registration & Manifest` inspector.
   - Collapsed-by-default `Bridge Readiness Probe Telemetry` (`MaxHeight="350"`, scrollable) + `Copy Telemetry`.

### 3.2 Complete Existing Capability → Proposed Destination Mapping

| Existing Screen / Capability | Proposed Destination | Notes / Consumer Adaptation |
|---|---|---|
| Overview → System Verdict & 4 status rows | **Home** | Translated to plain-language cards; zero raw enum names or PIDs on Home. |
| Overview → Actionable Warnings & Recent Activity | **Home** + **Activity** | Plain-language warnings with 1-click guided action. |
| Services → PET policy status (read-only in P3) | **PET** | Upgraded to dedicated page with independent **ON/OFF** switch backed by Broker policy. |
| Services → Extension Bridge / Edge NM status | **Browser Extensions** | Upgraded to dedicated page with independent **ON/OFF** switch & 4-state browser model. |
| Services → Broker Start/Stop/Restart/Auto-start/Adopt/Stale-lock | **Advanced Diagnostics** (+ *Start* CTA on **Home** only if stopped) | Ordinary users should not manage Broker processes manually. |
| Services → MCP Probe / Pause & Host Probe / Pause | **Advanced Diagnostics** | Surfaced on **Home** only as plain-language readiness ("AI Tool Bridge: Ready"). |
| Activity → Tasks & Events DataGrids | **Activity** | Simplified consumer columns + clean empty/loading states; full JSON detail on demand. |
| Security & Credentials → DPAPI table & Session boundaries | **Settings** (summary) + **Advanced Diagnostics** (full table) | Settings shows "Protection Active"; full Key ID / ACL table lives in Advanced Diagnostics. |
| Diagnostics & Recovery → Checks, Edge NM, Telemetry + Copy | **Advanced Diagnostics** | Preserved 100% including collapsed `<Expander>` + `Copy Telemetry`. |
| Sidebar → Theme toggle & Quit Governance | **Settings** (Theme) + Sidebar/Menu (**Quit Governance**) | Theme persisted; `Quit Governance` styled calmly with clear explanation. |
| `Ctrl+K` Command Palette | **Global (`Ctrl+K`)** | Prioritizes consumer actions (*Go to Home/PET/Extensions/Activity/Settings*, *Toggle Theme*, *Open Advanced Diagnostics*, *Quit Governance*). |

---

## 4. PET & Browser Extension Toggle Semantics and Backend Contracts

### 4.1 `[FACT]` Critical Backend Coupling Discovered in Existing Code
- In `implementation/broker/src/broker.js:249`:
  `if (role === 'pet' && !store.isPetEnabled()) { sendJson(res, 403, { error: 'PET access is disabled by Owner policy.', code: 'PET_DISABLED' }); }`
- In `implementation/extension-host/src/host.js:105`:
  `host.js` loads `pet-token.dpapi.json` (`role === 'pet'`).
- **Implication:** Currently, turning `petEnabled = false` on Broker **also blocks `host.js` (the Browser Extension Native Messaging Host) with `403 PET_DISABLED`**, and turning `manualStopFlags.extension = true` in `autostart-coordinator.js:433` only pauses Console's readiness probe—it does **not** block real browser extension requests!
- Therefore, **making PET and Browser Extensions truly independent, non-UI-only toggles requires decoupling them in Broker + BFF.**

### 4.2 PET Toggle Semantics
- **Switch Controls:** Whether Governance's PET capability is enabled (`petEnabled` in Broker `policy.json`).
- **Backend Contract:**
  - Read: `GET /api/pet/status` → Broker `GET /policy/pet` (Owner token).
  - Write: `POST /api/pet/enable` and `POST /api/pet/disable` (`{ confirm: true }`, Owner session + `Origin` + `Host` + `X-Governance-CSRF`) → Broker `POST /policy/pet` (`{ enabled: true|false }`).
- **Invariants:**
  - Persists across Broker restarts in `policy.json`.
  - Disabling PET enforces fail-closed `403 PET_DISABLED` on Broker for PET role requests, **never deletes or rotates `pet-token.dpapi.json`**, and **never alters Browser Extension policy**.
  - UI updates strictly from authoritative Broker response (never optimistic local state; if Broker is unreachable or returns error, switch reverts and explains why).

### 4.3 Browser Extensions Toggle Semantics (Independent of PET)
- **Honest Boundary:** The Browser Extensions ON/OFF switch controls **whether Governance accepts requests from browser extension hosts**. It **never** claims to uninstall or toggle the extension inside Edge/Chrome's own `edge://extensions` UI.
- **Recommended Backend Decoupling (2 Options for Owner Approval in Section 12):**
  - **Path A (Recommended — Strongest Cryptographic Independence):**
    1. Add `browserExtensionEnabled` (default `true`) to Broker `policy.json` (`GET/POST /policy/browser-extension` for `owner`, BFF `GET /api/browser-extensions/status`, `POST /api/browser-extensions/enable`, `POST /api/browser-extensions/disable` with `{ confirm: true }` + CSRF).
    2. Add a dedicated read-only `extension` DPAPI credential role (`extension-token.dpapi.json`, prefix `ext_`) for `host.js` (with fallback/migration guidance), so Broker enforces `petEnabled` on `role === 'pet'` and `browserExtensionEnabled` on `role === 'extension'` (`403 BROWSER_EXTENSION_DISABLED`).
  - **Path B (Transitional — Zero New Credential File):**
    1. Persist both `petEnabled` and `browserExtensionEnabled` in Broker `policy.json`.
    2. `host.js` sends a read-only client context or uses existing `pet` role while Broker gates extension-host endpoints via `browserExtensionEnabled` and PET/Companion endpoints via `petEnabled`. *(Explicitly notes weaker same-user cryptographic separation if tokens are shared.)*
- **4-State Browser Extension Model (Displayed in Ordinary Language):**

| Dimension | Possible Values (Plain Language) | Backend Truth Source |
|---|---|---|
| **1. Governance Integration** | `Enabled` / `Disabled` | Authoritative Broker `browserExtensionEnabled` policy (never optimistic UI state). |
| **2. Extension / Registration** | `Installed & Ready` / `Not Set Up` / `Needs Repair` / `Browser Not Installed` | Per-browser HKCU Native Messaging & manifest check (`VERIFIED_OK`, `NOT_REGISTERED`, etc.). |
| **3. Extension Connection** | `Not Connected (Browser-Managed)` / `Unavailable` | Remains honest `Not Verified / Browser-Managed` (`UNKNOWN` internally) unless an active Host session is independently verified — **never** reported as `Connected` solely from registry keys. |
| **4. Browser Availability** | `Available` / `Not Installed` | Browser binary/registry presence (Edge verified; Chrome/Opera GX optional). |

---

## 5. Consumer User Journeys

1. **Enable or Disable PET:** Open **PET** → toggle **ON/OFF** → (if disabling) confirm clear modal explaining what stops and confirming credentials stay safe → BFF persists via Broker → switch reflects authoritative Broker state + confirmation toast.
2. **Enable or Disable Browser Extension Integration:** Open **Browser Extensions** → toggle **ON/OFF** → (if disabling) confirm modal explaining Governance will reject browser extension requests while leaving the browser's own extension installed → Broker persists `browserExtensionEnabled` independently of PET.
3. **Check Whether a Browser Is Connected:** Open **Browser Extensions** → view per-browser row (e.g., *Microsoft Edge: Integration Enabled · Extension Registered · Connection: Browser-Managed (Not Actively Verified)*) with plain-language tooltip explaining why Governance cannot read Edge's internal extension tab state.
4. **View Recent Tasks and Activity:** Open **Activity** → view **Tasks** or **Recent Activity** in plain English, filter by status (`Needs Attention`, `Running`, `Completed`, `Failed`), or click a row to expand details.
5. **Understand Whether Governance Is Ready:** Open **Home** → single top readiness banner (*"Governance is Ready"*, *"Attention Needed"*, or *"Paused"*), plus 3 concise feature rows (**PET**, **Browser Extensions**, **AI Tool Bridge**) with zero contradictions.
6. **Resolve Common Problems:** Banner shows plain-language problem + single primary button (e.g., *Start Governance*, *Re-enable PET*, *Open Troubleshooting*) without forcing the user to read logs; power users can click *Open Advanced Diagnostics*.
7. **Change Application Settings:** Open **Settings** → switch Theme (`Dark` / `Light`, saved immediately to `%LOCALAPPDATA%\Governance\console\prefs.json`), view protection summary, or open **Advanced Diagnostics**.
8. **Close vs. Quit Governance:** Clicking `X` closes the window cleanly while background protection continues; clicking **Quit Governance** (calmly placed in Settings & Sidebar footer with confirmation) closes the Console and Desktop Host while keeping Governance Broker running.

---

## 6. Visual Design System & Representative Wireframes

### 6.1 Visual Tokens & Controls (Dark-First Precision Instrument + ChatGPT Desktop Clarity)
- **Palette:** Dark-first (`#0B0F17` canvas, `#111827` sidebar, `#161E2E` card surface, `#1E293B` elevated/hover, `#243045` 1px hairline border, `#3B82F6` primary accent, `#10B981` healthy, `#F59E0B` attention/paused, `#EF4444` error); matching Light theme (`#F8FAFC` / `#FFFFFF` / `#E2E8F0`).
- **Typography:** `Segoe UI Variable Text` / `Segoe UI`: Page Title `20px SemiBold`, Section Heading `15px SemiBold`, Body `13.5px Regular`, Secondary/Hint `12px`, Monospace (`Cascadia Code` / `Consolas`) reserved for **Advanced Diagnostics** and **Activity** IDs.
- **Consumer `ToggleSwitch` Control:** 44×24px pill track (`#3B82F6` when ON, `#334155` when OFF, `Opacity=0.5` when Disabled/Busy) with 18px thumb, keyboard-focusable (`Space`/`Enter`), inline busy spinner when awaiting Broker persistence, and explicit `ON` / `OFF` label.

### 6.2 Representative Wireframes

```text
+----------------------------------------------------------------------------------+
| Governance                         [ Governance is Ready ]   [Ctrl+K] [Refresh]  |
+----------------------+-----------------------------------------------------------+
|  * Home              |  Governance is Ready                                      |
|    PET               |  Background protection is active. No action needed.       |
|    Browser Ext...    |-----------------------------------------------------------|
|    Activity          |  Features                                                 |
|    Settings          |  +-----------------------------------------------------+  |
|                      |  | PET                         [ON  (o)]  Manage ->    |  |
|                      |  | Desktop companion & PET access is enabled.          |  |
|                      |  +-----------------------------------------------------+  |
|                      |  | Browser Extensions          [ON  (o)]  Manage ->    |  |
|                      |  | Edge is set up · Connection: Browser-managed        |  |
|                      |  +-----------------------------------------------------+  |
|                      |  | AI Tool Bridge              Ready      Details ->   |  |
|                      |  +-----------------------------------------------------+  |
|                      |                                                           |
|  [o] Protection On   |  Recent Activity                           View All ->    |
|  Advanced Diagnostics|  - No active tasks · 2 recent events                      |
+----------------------+-----------------------------------------------------------+
```

```text
PET Page:                                   Browser Extensions Page:
+----------------------------------------+  +----------------------------------------+
| PET                                    |  | Browser Extensions                     |
| Floating desktop companion & PET role  |  | Allow browsers to read Governance info |
|----------------------------------------|  |----------------------------------------|
| PET Feature               [ ON (o) ]   |  | Browser Integration       [ ON (o) ]   |
| Status: Enabled (Saved on Broker)      |  | Controls whether Governance accepts    |
|                                        |  | requests from browser extensions.      |
| What PET does:                         |  |----------------------------------------|
| - Enables Governance PET access        |  | Browsers                               |
| - Turning OFF blocks PET requests      |  | - Microsoft Edge  [Set Up]  Managed    |
|   without deleting credentials.        |  | - Google Chrome   [Not Set Up]         |
|                                        |  | - Opera GX        [Experimental]       |
+----------------------------------------+  +----------------------------------------+
```

---

## 7. Unified Status Model & Consistency Rules

To eliminate contradictory indicators permanently:

1. **Single Atomic Snapshot (`ConsoleStateSnapshot`):** Background refresh builds a complete immutable `ConsoleStateSnapshot` off-thread, then swaps it **once** on the WPF `Dispatcher` thread—updating scalar properties and `ObservableCollection<T>` items together. If a refresh throws, the previous valid snapshot is preserved alongside an explicit error banner, never half-updated.
2. **Strict Readiness Invariants:**
   - Overall state may report **`Ready`** **ONLY** when: (a) latest refresh succeeded without error, (b) Broker is `RUNNING_SUPERVISED` or `ATTACHED_EXTERNAL` with `healthVerified == true`, and (c) no required local bridge is in `ERROR`.
   - If Broker is `STOPPED` → **`Paused`** / **`Stopped`** (never `Ready`).
   - If Broker is `UNKNOWN`, unreachable, or refresh failed → **`Disconnected`** / **`Attention Needed`** (never `Ready`).
   - If PET or Browser Extensions are intentionally turned **OFF** by the Owner → that feature reports **`Off`**, while overall Governance reports **`Ready (With Disabled Features)`** or **`Ready`** rather than `Error` (respecting Owner choice).
3. **Single Source of Truth Across Header, Sidebar, Home, and Feature Pages:** Footer pill (`Protection Active` / `Protection Paused` / `Disconnected`) derives from the exact same `ConsoleStateSnapshot.Overall` object as the **Home** card.

---

## 8. WPF Implementation Recommendations

1. **Fix Cross-Thread `CollectionView` Permanently:**
   - Remove `.ConfigureAwait(false)` from `ConsoleViewModel.cs` UI-bound operations.
   - Inject `IUiDispatcher` (`WpfUiDispatcher` wrapping `Application.Current.Dispatcher.InvokeAsync` in production; `InlineUiDispatcher` in unit tests) so all `ObservableCollection<T>` mutations and `PropertyChanged` notifications are guaranteed to run on the UI thread.
   - Add an **`[StaFact]`** xUnit test that binds a real WPF `CollectionViewSource.GetDefaultView(vm.Warnings)` and `FilteredTasks` and triggers `RefreshCurrentViewAsync()` from a background `Task.Run(...)` to prove zero cross-thread exceptions occur.
2. **Custom Dark-First WPF Styles:**
   - Add `ToggleSwitch` custom `ControlTemplate` + `NavButtonStyle` active state (`Tag="Active"` or `RadioButton` group) + dark `DataGrid`, `ComboBox`, `Expander`, and `ScrollBar` styles in `Themes/Controls.xaml`.
3. **Fix Window Close & Preferences:**
   - Replace `async void OnClosingAsync` with deterministic bounded logout (`Task.Run(() => _authClient.LogoutAsync()).Wait(1200)` or `Closing` cancellation + `DispatcherFrame`-free bounded wait) so session revocation completes reliably.
   - Auto-dismiss `ToastMessage` via `DispatcherTimer` (`4.5s`).
   - Persist non-secret UI preferences (`theme`, `rememberWindowBounds`) in `%LOCALAPPDATA%\Governance\console\prefs.json`.

---

## 9. Accessibility & Error-State Design

- **Keyboard & Screen Readers:** Full `Tab` order across sidebar, feature `ToggleSwitch`es, primary buttons, and `Advanced Diagnostics` `<Expander>`; `Space`/`Enter` toggles switches; `Ctrl+K` opens Command Palette; `Escape` closes dialogs; `AutomationProperties.Name` and `HelpText` on every switch and status badge.
- **Visual Contrast:** All text/background pairs in `DarkTheme.xaml` and `LightTheme.xaml` meet WCAG AA (`>= 4.5:1`).
- **Explicit UX States:**
  - **Loading:** Non-blocking top progress bar / subtle "Updating..." indicator without wiping cached cards.
  - **Empty:** Friendly message on Activity ("No tasks yet — tasks submitted to Governance will appear here").
  - **Disconnected:** Calm recovery card ("Governance background service is not running" + *Start Governance* button).
  - **Error:** Plain-language explanation + *Retry* + *Open Advanced Diagnostics* link (never raw stack traces on Home).

---

## 10. Incremental Migration Plan from Current WPF UI

1. **Slice 1 — Correctness & Thread-Safety Foundation:** Introduce `IUiDispatcher` + `ConsoleStateSnapshot`, remove `.ConfigureAwait(false)` in `ConsoleViewModel.cs`, fix `OnClosing` logout race, add `[StaFact]` real WPF `CollectionView` regression test.
2. **Slice 2 — Independent PET & Browser Extension Policies (Broker + BFF):** Implement the Owner-approved decoupling path (Path A or Path B from Section 4.3) with full Broker + BFF + `host.js` security/regression tests.
3. **Slice 3 — Consumer UI & Design System:** Implement `ToggleSwitch`, active sidebar navigation, dark `DataGrid`/`ComboBox` templates, and the **Home**, **PET**, **Browser Extensions**, **Activity**, **Settings**, and **Advanced Diagnostics** views + updated `ConsoleViewModelTests`.
4. **Slice 4 — Polish, Build & Deployment:** Persist `prefs.json`, auto-dismiss toasts, run full `.NET 10` + Node.js regression suites, build & deploy via `build-desktop.ps1` / `install-desktop.ps1`, verify SHA256 parity and credential/Edge preservation, and hand off to Owner for visual verification.

---

## 11. Implementation Acceptance Criteria

1. Zero cross-thread `CollectionView` exceptions under live WPF binding (verified by `[StaFact]` test + manual navigation).
2. Zero contradictory status indicators across header, sidebar footer, Home, and detail pages.
3. **Ready** is never shown when Broker is stopped, unreachable, `UNKNOWN`, or when refresh failed.
4. **PET** has an independent **ON/OFF** switch persisted in Broker `policy.json` (`403 PET_DISABLED` when OFF), preserving `pet-token.dpapi.json`.
5. **Browser Extensions** has an independent **ON/OFF** switch that genuinely enforces Governance-side acceptance/rejection without claiming to uninstall browser extensions or conflating registration with active connection.
6. Zero raw infrastructure terms (`DPAPI`, `NTFS ACL`, `Named Pipe`, `BFF`, `127.0.0.1:5761`, `host.js`, `broker-mcp.js`, `PID`) on **Home**, **PET**, **Browser Extensions**, **Activity**, or **Settings**; all technical tools remain available in **Advanced Diagnostics**.
7. Existing security boundaries (`Host`, `Origin`, `Sec-Fetch-Site`, `X-Governance-CSRF`, `gov_session`, Named Pipe ACL) remain 100% intact.

---

## 12. Risks, Unresolved Questions & Decisions Requiring Owner Approval

| # | Decision / Question | Options | Recommendation |
|---|---|---|---|
| **D1** | **PET vs. Browser Extension Backend Decoupling** | **Path A:** Add `browserExtensionEnabled` in Broker `policy.json` + dedicated read-only `extension` DPAPI role for `host.js` (strongest isolation). **Path B:** Add `browserExtensionEnabled` in `policy.json` while keeping 3 existing DPAPI files (faster, shares token). | **Path A** (cleanest long-term separation; preserves `pet-token.dpapi.json` untouched while giving `host.js` its own role). |
| **D2** | **Advanced Diagnostics Entry Point** | **Option 1:** Subtle footer link in sidebar + button inside **Settings** (recommended). **Option 2:** Only inside **Settings**. | **Option 1** (easy to reach for support without cluttering primary nav). |
| **D3** | **Window Close (`X`) Default Behavior** | **Option 1:** Close window (`LogoutAsync`), keep Host & Broker alive (current). **Option 2:** Minimize to tray (Phase 4 Companion handles tray). | **Option 1** for Phase 3; Phase 4 Companion adds tray/PET restore. |
| **D4** | **Browser Extensions List Scope** | **Option 1:** Show **Microsoft Edge** (Supported) + **Google Chrome** (Not Set Up / Coming Soon) + **Opera GX** (Experimental). **Option 2:** Show only **Microsoft Edge** until Phase 5. | **Option 1** with honest status badges so users see platform direction without false promises. |
| **D5** | **UI Preferences Persistence** | Persist Dark/Light theme in `%LOCALAPPDATA%\Governance\console\prefs.json` (non-secret UI state only). | **Approve** (zero security impact). |
