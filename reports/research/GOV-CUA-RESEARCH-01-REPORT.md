# GOV-CUA-RESEARCH-01 — Computer Use Infrastructure Research & Feasibility Report

**Task ID:** `GOV-CUA-RESEARCH-01`  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Date:** `2026-12-17`  
**Baseline Commit:** `8772ebed5b98b070f5dbf51b68f728142492f9c8`  
**Executor:** Antigravity Desktop Agent  
**Primary Candidate:** `trycua/cua` (`cua-driver 0.76.7`, pinned commit `2afa50dc61564ebc4ea2c7cdb273303c52044c7b`)  
**Application Under Test:** Governance V2 Desktop (`.NET 10` WPF, `GovernanceV2Desktop.exe`)  

---

## 1. Environment Audit

All environment checks were performed read-only without modifying Antigravity configuration or `%LOCALAPPDATA%\Governance\v2`.

| Component | Observed State |
| :--- | :--- |
| **Antigravity Desktop Version** | `2.41.1.0` (`C:\Users\nguye\AppData\Local\Programs\Antigravity\Antigravity.exe`) |
| **Built-in Browser Agent / Computer Use** | **Browser subagent available** (`browser` built-in webview subagent for web pages/apps). **No native Windows desktop UIA/Win32 Computer Use tool** is built into Antigravity's default toolset. |
| **Custom MCP Server Support** | **Supported** via `C:\Users\nguye\.gemini\config\mcp_config.json` (Stdio and Streamable HTTP transports, documented in `agy-customizations/docs/mcp_servers.md`). |
| **Existing MCP Configuration** | Single server configured: `agentloop-readonly` (`command: C:\Program Files\nodejs\node.exe`, no secret env vars). Live `mcp_config.json` was **not modified** during this task. |
| **Windows Version & Architecture** | `Microsoft Windows 11 Home Single Language`, Version `10.0.26300`, Build `26300`, `64-bit` (`x64`) |
| **.NET SDKs & Desktop Runtimes** | SDKs: `9.0.318`, `10.0.401`. `Microsoft.WindowsDesktop.App` runtimes: `8.0.26`, `9.0.20`, `10.0.12`. |
| **Governance V2 Desktop Artifact** | `C:\PROJECT\Governance\implementation\v2\desktop\src\Governance.V2.Desktop\bin\Release\net10.0-windows\GovernanceV2Desktop.exe` (`162,816` bytes, built `2026-12-17T08:43:45Z`). |
| **Pre-existing CUA Dependencies** | None (`cua`, `cua-driver`, `cua-driver-mcp` not present on `PATH` prior to isolated download). |
| **Runtime Toolchains Present** | Node.js `v24.16.0`, Python `3.14.6` (`py`), `uv 0.11.16`, Git `2.54.0.windows.1`. Rust/Cargo not installed (not required for prebuilt signed release binary). |

---

## 2. CUA Driver Source and License Audit

- **Repository Ownership & Authenticity:** Official `https://github.com/trycua/cua` (organization `trycua`, default branch `main`, audited at commit `2afa50dc61564ebc4ea2c7cdb273303c52044c7b`, release `cua-driver-rs-v0.76.7`, `2026-12-17`). Windows release binary carries a valid Authenticode signature from `CN="Cua AI, Inc.", O="Cua AI, Inc.", L=San Francisco, S=California, C=US` (thumbprint `A7FFF5E84BA478B0D824B78F774E973EA09CFFA0`).
- **License Separation:**
  - `cua-driver` (`libs/cua-driver` and Rust workspace): **MIT License** (`Copyright (c) 2025 Cua AI, Inc.`). Permits internal use, modification, wrapper distribution, and integration with attribution.
  - `Cua Spaces` (macOS product, not used here): `FSL-1.1-MIT` (source-available).
  - Optional `cua-perception` extension (OmniParser icon detector): **AGPL-3.0-only**. **Explicitly excluded** from this prototype and not installed.
- **Windows & WPF Implementation (`libs/cua-driver/rust/crates/platform-windows`):**
  - Uses native Windows UI Automation (`CoCreateInstance(CUIAutomation)`), Win32 window/process inspection, Windows Graphics Capture (`wgc.rs`) / DXGI duplication, `PostMessage`/UIA pattern invocation (`uia/`, `win32/`, `input/`), and an optional semantic cursor overlay (`overlay.rs` / `cursor-overlay`).
  - Upstream `libs/cua-driver/docs/action-support.md` explicitly covers `WPF` (`Native AX controls; background combo selection, left click, and value changes; PX background left click through UIA hit-testing; foreground pointer gestures`; `Background F5 and PX drag are background_unavailable`).
- **MCP Server & Tool Surface:** `cua-driver.exe mcp --direct` implements MCP over stdio (`2026-07-28` and legacy `2025-06-18` `initialize`), exposing **63 tools** covering window discovery, UIA inspection, window screenshots, UIA/pixel actions, cursor overlay controls, session management, browser CDP tools, and recording.
- **Native Permission Model:** Supports `CUA_DRIVER_POLICY_FILE` (`.yaml`/`.yml` or `.rego` evaluated in-process via Regorus) and `CUA_DRIVER_PERMISSION_MODE` (`standard` | `bounded` | `unrestricted`), failing closed if the configured policy file is missing or invalid.

---

## 3. Compatibility Matrix

### 3.1 Automation Paradigms on This Host

| Mechanism | Target Scope | Focus / Input Impact | Governance V2 WPF Fit |
| :--- | :--- | :--- | :--- |
| **Antigravity Browser Subagent** | WebView / Browser tabs only | Isolated browser pane | Not applicable to native WPF desktop windows. |
| **CUA Driver UIA (`element_token`)** | Native Win32 / WPF / WinUI3 / Electron | **Background-safe** for `list_windows`, `get_window_state`, `click`, `type_text`; physical cursor unmoved (`S09`, `S11`) | **High** — WPF exposes clean UIA tree with `invoke`, `select`, `scroll`, `set_value` patterns. |
| **CUA Driver Pixel (`x, y` / `drag`)** | Window or desktop coordinates | Background left-click hit-tested via UIA where supported; `drag` / foreground gestures require focus (`background_unavailable` / `background_occluded`) | Fallback only; unnecessary for standard Governance V2 WPF controls. |

### 3.2 Governance V2 WPF Action Support (Observed + Upstream)

| Action / Control | Mode | Observed Result | Upstream Contract (`action-support.md`) |
| :--- | :--- | :--- | :--- |
| Window discovery (`list_windows`) | Background | `CONFIRMED` (`S01`) | Supported |
| Window screenshot (`get_window_state`) | Background | `CONFIRMED` (`S02`) | Supported (`wgc` / window capture) |
| UIA tree read (`get_window_state`) | Background | `CONFIRMED` (`S03`, `S04`) | Supported |
| WPF `Button` navigation (`click` via `element_token`) | Background & Foreground | `CONFIRMED` (`S05`, `S09`) | Background left click supported |
| WPF `TextBox` input (`type_text` via `element_token`) | Foreground / UIA | `CONFIRMED` (`S06`) | Supported |
| Owned Win32 `MessageBox` discovery & dismissal | Modal child HWND | `CONFIRMED` (`S07`, `S08`) | Note: `MessageBox.Show` blocks WPF UI thread until dismissed |
| `F5` / `PX drag` on WPF | Background | Not used in V2 | Refused upstream as `background_unavailable` |

---

## 4. Prototype Architecture

The prototype keeps CUA completely decoupled from Governance Core (`implementation/v2/core/`) and the production Desktop binary (`implementation/v2/desktop/src/`):

```text
MCP Client (Test Runner / Future Antigravity Executor or Tester)
  │  stdio JSON-RPC 2.0
  ▼
implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js
  │  • Enforces --mode readonly | restricted
  │  • Enforces --allow-process GovernanceV2Desktop
  │  • Enforces --allow-title-prefix allowlist
  │  • Blocks desktop-wide scope ("desktop" / "global")
  │  • Emits JSONL audit log
  ▼
%LOCALAPPDATA%\Governance\cua-prototype\bin\v0.76.7\cua-driver.exe mcp --direct
  │  • CUA_DRIVER_POLICY_FILE (deny-by-default YAML)
  │  • CUA_DRIVER_RS_HOME (isolated state)
  ▼
Windows UI Automation (UIA) / Win32 / WGC
  ▼
GovernanceV2Desktop.exe --data-dir <isolated-temp-dir>
```

Tracked prototype files live solely under [implementation/v2/cua-prototype/](../../implementation/v2/cua-prototype/README.md):
- [governance-cua-mcp-proxy.js](../../implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js)
- [governance-v2-readonly.yaml](../../implementation/v2/cua-prototype/policies/governance-v2-readonly.yaml)
- [governance-v2-restricted.yaml](../../implementation/v2/cua-prototype/policies/governance-v2-restricted.yaml)
- [antigravity-mcp-prototype.example.json](../../implementation/v2/cua-prototype/config/antigravity-mcp-prototype.example.json)
- [UPSTREAM-NOTICE.md](../../implementation/v2/cua-prototype/UPSTREAM-NOTICE.md)
- [cua-proxy.test.js](../../implementation/v2/cua-prototype/test/cua-proxy.test.js)
- [run-gui-experiment.mjs](../../implementation/v2/cua-prototype/scripts/run-gui-experiment.mjs)

---

## 5. Installation and Configuration Record

- **Download Source:** `https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.76.7/cua-driver-rs-0.76.7-windows-x86_64-binary.zip` (`33,463,899` bytes).
- **SHA-256 Verification:** `56dd30a79899235662e46a2d4f7f01339921391a97fa405c92775e8c75546824` — matched `SHA256SUMS` (`SHA256_MATCH=True`).
- **Extracted Binary:** `%LOCALAPPDATA%\Governance\cua-prototype\bin\v0.76.7\cua-driver.exe` (`34,267,472` bytes), Authenticode `Valid` (`Cua AI, Inc.`).
- **Isolated Runtime Home:** `%LOCALAPPDATA%\Governance\cua-prototype\home` (`CUA_DRIVER_RS_HOME`).
- **Diagnostic Check (`cua-driver.exe doctor`):** Passed (`session=2`, `window_station=attached`, `CoCreateInstance(CUIAutomation) succeeded`, `EnumWindows visible: 9 windows`).
- **Non-Invasive Guarantees:** No Scheduled Tasks registered, no `PATH` edits, no writes to `C:\Users\nguye\.gemini\config\mcp_config.json`, no writes to `%LOCALAPPDATA%\Governance\v2`, and no upstream binaries committed to Git.

---

## 6. GUI Experiment Results (`GovernanceV2Desktop.exe`)

Executed via [run-gui-experiment.mjs](../../implementation/v2/cua-prototype/scripts/run-gui-experiment.mjs) against `GovernanceV2Desktop.exe --data-dir <isolated-temp-dir>` seeded with 1 sample project (`cua-demo-proj`), 1 sample doc (`docs/README.md`), and 1 pending Task Inbox item (`CUA-DEMO-TASK-1`).

Full machine-readable results: [experiment-results.json](evidence/gov-cua-research-01/experiment-results.json)  
Audit logs: [audit-readonly.jsonl](evidence/gov-cua-research-01/audit-readonly.jsonl), [audit-restricted.jsonl](evidence/gov-cua-research-01/audit-restricted.jsonl)  
Screenshots: [01-dashboard.png](evidence/gov-cua-research-01/01-dashboard.png), [02-tasks-or-activity.png](evidence/gov-cua-research-01/02-tasks-or-activity.png), [03-background-occluded-check.png](evidence/gov-cua-research-01/03-background-occluded-check.png)

| ID | Scenario | Verdict | Evidence / Key Observation |
| :--- | :--- | :--- | :--- |
| `S01` | Discover Governance V2 window | `CONFIRMED` | `pid=2668`, `window_id=7211270`, `title="Governance V2 Workspace"`, `app="GovernanceV2Desktop.exe"` |
| `S02` | Capture screenshot of Governance V2 | `CONFIRMED` | `01-dashboard.png` (`154,291` bytes) |
| `S03` | Read accessibility / UIA tree | `CONFIRMED` | `2,887`-char UIA tree returned with `snapshot_id` tokens |
| `S04` | Identify all 7 navigation modules | `CONFIRMED` | `7/7` found (`Dashboard`, `Projects`, `Documents`, `Tasks / Kanban`, `Local Evidence`, `MCP Status`, `Activity`) |
| `S05` | Navigate between all 7 modules | `CONFIRMED` | `7/7` UIA `click` transitions verified via post-click UIA state markers |
| `S06` | Interact with representative WPF `TextBox` | `CONFIRMED` | `type_text` `"CUA-UIA-TEST"` on `s00000010:13` verified present in subsequent UIA read |
| `S07` | Open Owner SID dialog | `CONFIRMED` | Clicked `Inspect / Enroll Owner SID...` (`s00000013:14`); modal window `"Confirm Owner SID Enrollment"` (`window_id=5048688`) discovered |
| `S08` | Dismiss dialog and read back clean UI state | `CONFIRMED` | Clicked `No` (`s00000015:1`); dialog absent from `list_windows` afterward |
| `S09` | Background UIA click & read while Notepad is foreground | `CONFIRMED` | `Notepad` (`pid=24536`, `hwnd=145162410`) kept foreground focus before (`fgBeforePid=24536`) and after (`fgAfterPid=24536`) background `click` on `Projects` |
| `S10` | Document foreground-required vs background-safe actions | `CONFIRMED` | Background-safe: `list_windows`, `get_window_state`, `click(UIA)`, `type_text(UIA)`; `MessageBox` blocks UI thread; WPF `F5`/PX drag are `background_unavailable` upstream |
| `S11` | Verify physical mouse cursor not unexpectedly moved | `CONFIRMED` | `GetCursorPos` remained `(1018, 556)` before and `(1018, 556)` after background UIA click (`cursorMoved: false`) |
| `S12a` | Readonly mode refuses mutating click | `REFUSED` | Proxy refused `click` with `READONLY_MODE_POLICY` (`code: -32003`) |
| `S12b` | Restricted proxy refuses unrelated Notepad window | `REFUSED` | Proxy refused `click` on `Notepad.exe` (`pid=24536`) with `TARGET_OUT_OF_ALLOWLIST` |

---

## 7. Security Assessment

1. **Why Native `CUA_DRIVER_POLICY_FILE` Alone Is Insufficient:** Cua Driver's built-in YAML/Rego policy filters tool names and argument shapes (e.g. `launch_app.app`), but tools like `click`, `type_text`, and `get_window_state` accept arbitrary `pid` / `window_id` integers. Without a stateful window-to-process resolver, a YAML policy cannot restrict `click` to `GovernanceV2Desktop.exe` alone.
2. **Governance Proxy Enforcement:** `governance-cua-mcp-proxy.js` closes that gap at the MCP boundary by resolving every `pid` / `window_id` via `list_windows` and refusing any call targeting a process or window title outside the Governance V2 allowlist (`S12b: REFUSED`), while also blocking `scope: "desktop"` / `"global"` and dangerous tools (`launch_app`, `kill_app`, `clipboard_*`, `run_script`, `browser_*`).
3. **Honest OS Trust-Boundary Limitation:** As documented in upstream `driver-permission-modes-and-consent-plan.md`, any process running under the same Windows user account shares the same OS security principal. Thus, the proxy + policy boundary governs agents constrained to the MCP tool channel, **not** an agent that already has unrestricted shell execution as the same user.
4. **Telemetry Note:** `cua-driver 0.76.7` enables content-free product telemetry by default unless `cua-driver telemetry disable` is run or configured. Any production adoption should disable telemetry explicitly during installation.

---

## 8. Known Limitations

1. **Modal `MessageBox` Thread Blocking & Title Allowlist:** Win32 `MessageBox.Show(this, ...)` spawns a separate owned HWND (`"Confirm Owner SID Enrollment"`) and blocks the WPF UI thread until dismissed; therefore, title-prefix allowlists must include Governance V2's known modal dialog titles alongside `"Governance V2"`, and callers must avoid awaiting synchronous `click` without handling modal emergence.
2. **WPF Background Gesture Gaps:** Per upstream `action-support.md`, background `F5` and pixel-based `drag` on WPF return `background_unavailable`. Complex pointer drags require foreground focus. *(Follow-up occlusion & video playback verification is documented in [GOV-CUA-RESEARCH-02-OCCLUSION-REPORT.md](GOV-CUA-RESEARCH-02-OCCLUSION-REPORT.md).)*
3. **Live Antigravity `mcp_config.json` Not Registered:** Per Phase A/C guardrails, live `C:\Users\nguye\.gemini\config\mcp_config.json` was not modified; end-to-end invocation inside Antigravity Desktop's own live tool loop remains an opt-in Owner-approved deployment step.
4. **Same-User OS Boundary:** Proxy allowlisting protects the MCP channel; it does not sandbox OS-level processes running under the same Windows account.

---

## 9. Recommendation

**Recommendation: `ADOPT WITH MODIFICATIONS`**

`cua-driver` (`0.76.7`, MIT License) is technically viable, reliable against `.NET 10` WPF (`GovernanceV2Desktop.exe`), background-safe for UIA observation and button/text interaction without hijacking the Owner's physical cursor, and free of AGPL contamination when `cua-perception` is excluded. However, it should **only** be adopted with the following mandatory modifications:
1. Always wrap `cua-driver.exe mcp --direct` behind Governance's allowlisting MCP proxy (`governance-cua-mcp-proxy.js`) + `CUA_DRIVER_POLICY_FILE` (`readonly` by default; `restricted` only for explicit test sessions).
2. Explicitly disable default `cua-driver` telemetry during setup.
3. Keep `cua-perception` (AGPL-3.0-only) permanently excluded.
4. Keep CUA completely decoupled from Governance Core and `GovernanceV2Desktop.exe` (test/operator adapter only, never an auto-start service).

---

## 10. Proposed Integration Plan (Pending Owner Approval)

1. **Phase 1 — Opt-in Read-Only Observer Profile:** Add the `readonly` proxy entry (from [antigravity-mcp-prototype.example.json](../../implementation/v2/cua-prototype/config/antigravity-mcp-prototype.example.json)) to Antigravity's `mcp_config.json` only when Owner approves, with `cua-driver telemetry disable` applied.
2. **Phase 2 — Isolated Test-Runner Mode (`restricted`):** Allow future `Tester` / `Verifier` workflows to launch `GovernanceV2Desktop.exe --data-dir <temp>` and run UIA verification scripts through the `restricted` proxy with JSONL audit logs.
3. **Phase 3 — Governance V2 Modal Ergonomics (Optional):** Replace blocking `MessageBox.Show` calls in future UI phases with in-window WPF dialogs (preserving `"Governance V2 Workspace"` HWND ownership) so UIA inspection never encounters blocked UI threads or separate modal window titles.
