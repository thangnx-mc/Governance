# GOV-P2-4.7-C2 — Unified Consumer Experience: Native Desktop + Browser Extension

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Phase:** P2 — Component Integration (`GOV-P2-4.7-C2`)  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline:** `b5ceff74446f9d05d56d0d6c4ade158a05f5f7bc`  
**Runtime Target:** `.NET 10 LTS` (`net10.0-windows`, WPF) + Node.js `v24.16.0`

---

## 1. Executive Summary

GOV-P2-4.7-C2 delivers the Owner-authorized unified consumer experience across **Governance Desktop** (`GovernanceHost.exe` / `GovernanceConsole.exe`) and the **Governance Browser Extension** (`implementation/browser-extension/`), backed by **Path A: independent `pet` and `extension` Broker authorization roles and policies**:

1. **Path A Independent Authorization Roles & Dual Persisted Policies**:
   - Introduced dedicated `extension` role (`extension-token.dpapi.json`, prefix `ext_`, DPAPI entropy `Governance.Broker.ExtensionToken.v1`, `BROKER_EXTENSION_TOKEN`).
   - Preserved `pet-token.dpapi.json` (`pet` role) and all existing `owner`/`worker`/`pet` credentials untouched.
   - Added persisted `browserExtensionEnabled` alongside `petEnabled` in Broker `policy.json` (backward-compatible load defaulting `browserExtensionEnabled: true`), Owner-only `GET/POST /policy/extension`, and `403 EXTENSION_DISABLED` enforcement.
   - Switched Native Messaging Host (`host.js`) and Extension Host readiness probe (`bridge-probes.js`) to authenticate strictly via `extension-token.dpapi.json` with fail-closed behavior and zero fallback to `pet-token.dpapi.json`.
   - Added BFF routes `GET /api/browser-extensions/status`, `POST /api/browser-extensions/enable`, and `POST /api/browser-extensions/disable` (enforcing `gov_session`, `Host`, `Origin`, `X-Governance-CSRF`, and `{ confirm: true }`), completely decoupled from `/api/pet/*`.

2. **Governance Desktop Consumer Redesign (`.NET 10 LTS` WPF)**:
   - Replaced the technical 5-tab admin UI with the approved 6-section consumer Information Architecture: **Home**, **PET**, **Browser Extensions**, **Activity**, **Settings**, and discreet **Advanced Diagnostics**.
   - Fixed all C1 WPF defects: eliminated cross-thread `CollectionView` `NotSupportedException` via `IUiDispatcher` (`WpfUiDispatcher` / `InlineUiDispatcher`) and atomic `ConsoleStateSnapshot` commits; fixed `MainWindow` close lifecycle via two-stage cancel-await-close with bounded 2s `LogoutAsync`; persisted non-secret theme preference (`%LOCALAPPDATA%\Governance\console\prefs.json`); added custom consumer `ToggleSwitch` controls, active sidebar highlights, auto-dismissing toasts, and consistent Dark/Light styles for `DataGrid`, `ComboBox`, `TextBox`, and `PasswordBox`.
   - Preserved all technical controls (Broker Start/Stop/Restart/Adopt/Recover Stale Lock, Auto-start All, MCP Probe/Pause, Extension Host Probe/Pause, 4-role DPAPI table, Read-Only Diagnostics, Copy Telemetry) inside **Advanced Diagnostics**.

3. **Browser Extension Consumer Redesign (`implementation/browser-extension/`)**:
   - Redesigned `popup.html`, `popup.css`, `popup.js`, `background.js`, and `protocol.js` to match Governance Desktop's Dark-First Precision Instrument visual system and plain-language status model.
   - Displays 4 clear, independent rows (**Governance**, **Browser Connection**, **Browser Extension**, **PET**), contextual recovery banners, `Refresh` and `Load Activity` actions, and `Tasks` / `Recent Activity` tabs using strictly `textContent` (zero `innerHTML`, zero `chrome.storage`, zero `fetch`, zero raw tokens/PIDs/ports).

---

## 2. Path A Authorization Audit & 4-Combo Independence Matrix

### 2.1 Route & Role Isolation Summary

| Endpoint / Surface | `owner` | `worker` | `pet` | `extension` | Policy Gate |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET /health` | Allow | Allow | Allow (if `petEnabled`) | Allow (if `browserExtensionEnabled`) | Returns non-secret `petEnabled` & `browserExtensionEnabled` |
| `GET /tasks`, `GET /tasks/:id`, `GET /events` | Allow | Allow | Allow (if `petEnabled`) | Allow (if `browserExtensionEnabled`) | Strictly read-only |
| `POST /consumers/pet/ack`, `/consumers/pet/resync` | 403 | 403 | Allow (if `petEnabled`) | **403 Forbidden** | `extension` cannot touch `pet` cursors |
| `GET /policy/pet`, `POST /policy/pet` | Allow | 403 | 403 | 403 | Owner-only |
| `GET /policy/extension`, `POST /policy/extension` | Allow | 403 | 403 | 403 | Owner-only |
| Task mutations, `/pause`, `/shutdown`, `/subscriptions` | Allow | Scoped | 403 | 403 | Strictly blocked for `pet` and `extension` |

### 2.2 4-Combination Policy Behavior

| PET Policy | Extension Policy | `pet` Requests | `extension` Requests | Extension Popup Display |
| :--- | :--- | :--- | :--- | :--- |
| `true` | `true` | `200 OK` | `200 OK` | `Ready` · Extension `Enabled` · PET `Enabled` |
| `false` | `true` | `403 PET_DISABLED` | `200 OK` (`petEnabled: false`) | `Ready` · Extension `Enabled` · PET `Disabled` |
| `true` | `false` | `200 OK` (`browserExtensionEnabled: false`) | `403 EXTENSION_DISABLED` | `Disabled` · Extension `Disabled in Desktop` · PET `Unknown` |
| `false` | `false` | `403 PET_DISABLED` | `403 EXTENSION_DISABLED` | `Disabled` · Extension `Disabled in Desktop` · PET `Unknown` |

---

## 3. Controlled Credential Migration & Rollback Evidence

### 3.1 Pre-Migration & Post-Migration SHA256 Verification

| File (`%LOCALAPPDATA%\Governance\credentials\`) | Pre-Migration SHA256 | Post-Migration SHA256 | Status |
| :--- | :--- | :--- | :--- |
| `owner-token.dpapi.json` | `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF` | `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF` | **Unchanged** |
| `worker-token.dpapi.json` | `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0` | `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0` | **Unchanged** |
| `pet-token.dpapi.json` | `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321` | `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321` | **Unchanged** |
| `extension-token.dpapi.json` | *Not provisioned* | `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45` | **Provisioned (`ext-2026-12-09T2156-3ef217`, DPAPI CurrentUser + restrictive NTFS ACL)** |

### 3.2 Rollback & Recovery Procedure

- **Rollback**: Legacy Edge App Mode launcher remains intact at `%LOCALAPPDATA%\Governance\App\GovernanceLauncher.exe` (SHA256 `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`). Revoking `extension-token.dpapi.json` via `node implementation/extension-host/bin/manage-credential.js extension revoke` removes only the new credential without affecting `owner`, `worker`, or `pet`.
- **Recovery**: If `extension-token.dpapi.json` is missing or ACL-corrupt, Broker Supervisor and `host.js` fail closed with `CREDENTIAL_NOT_PROVISIONED` / `CREDENTIAL_ACL_INVALID`, and recovery is a single command: `node implementation/extension-host/bin/manage-credential.js extension provision` (or `rotate` if corrupt).

---

## 4. Visual Redesign Showcase

### 4.1 Governance Desktop (`.NET 10 LTS` WPF)

| Home | PET |
| :---: | :---: |
| ![Governance Desktop Home](assets/gov-p2-4.7-c2/desktop-home.png) | ![Governance Desktop PET](assets/gov-p2-4.7-c2/desktop-pet.png) |

| Browser Extensions | Settings |
| :---: | :---: |
| ![Governance Desktop Browser Extensions](assets/gov-p2-4.7-c2/desktop-browser-extensions.png) | ![Governance Desktop Settings](assets/gov-p2-4.7-c2/desktop-settings.png) |

| Advanced Diagnostics |
| :---: |
| ![Governance Desktop Advanced Diagnostics](assets/gov-p2-4.7-c2/desktop-diagnostics.png) |

### 4.2 Governance Browser Extension (`implementation/browser-extension/`)

| Ready (PET Enabled) | Ready (PET Disabled — Independent) |
| :---: | :---: |
| ![Extension Ready](assets/gov-p2-4.7-c2/extension-ready.png) | ![Extension PET Disabled](assets/gov-p2-4.7-c2/extension-pet-disabled.png) |

| Disabled in Desktop | Offline / Disconnected |
| :---: | :---: |
| ![Extension Disabled](assets/gov-p2-4.7-c2/extension-disabled.png) | ![Extension Offline](assets/gov-p2-4.7-c2/extension-offline.png) |

---

## 5. Automated Test Results

All suites were executed sequentially after final code edits:

| Suite | Scope | Passed | Failed | Skipped |
| :--- | :--- | :---: | :---: | :---: |
| `implementation/browser-extension/test/extension.test.js` | MV3 manifest, protocol allowlist, independent PET/Extension state rendering, XSS-safe `textContent`, zero secrets/storage/fetch | **10** | 0 | 0 |
| `implementation/broker/test/pet-policy.test.js` & `ef51.test.js` | EF-5.1 + 4-combo PET × Extension policy matrix, cross-role isolation, persistence across restart, fail-closed store errors | **10** | 0 | 0 |
| `implementation/broker/test/phase1.test.js` | Core Broker P1-01..P1-16 & EF-1..EF-4.4.1 (run after graceful shutdown of prior Broker on `5761`) | **1** (31 checks) | 0 | 0 |
| `implementation/extension-host/test/host.test.js` | Native framing, `extension` DPAPI lifecycle, `host.js` `EXTENSION_DISABLED` & `PET_DISABLED` propagation, Windows `DeletePending` lock fix | **21** | 0 | 0 |
| `implementation/owner-console/test/` (`autostart`, `phase2`, `owner-console`, `dashboard`) | Autostart coordinator, credential caching, BFF security, UI regression | **19** | 0 | 0 |
| `implementation/owner-console/test/` (`probes`, `launcher`) | Win32 probe handles, launcher handshake, independent `/api/pet/*` & `/api/browser-extensions/*` integration | **22** | 0 | 0 |
| `implementation/owner-console/test/lifecycle.test.js` | Broker Supervisor 4-role DPAPI, adoption, fail-closed shutdown verification | **5** | 0 | 0 |
| `implementation/desktop/tests/Governance.Desktop.Tests` (`dotnet test`) | Auth/Client, Packaging, Live `DesktopHostLifecycleTests`, `ConsoleViewModelTests` (including real STA WPF `CollectionView` thread-safety test) | **10** | 0 | 0 |

---

## 6. Integrated Deployment & Production-Safety Verification

- **Build & Install**: Executed `build-desktop.ps1` and `install-desktop.ps1` cleanly after gracefully stopping the prior Phase 3 `Broker` + `GovernanceHost` processes.
- **Installed Parity (`%LOCALAPPDATA%\Governance\Desktop`)**:
  - `GovernanceHost.exe`: `3EBDD4C7C90DA20F6765A3E946D6BE7073805962F204A6A4724A2353C5C175BB` (matches `dist\GovernanceHost.exe`)
  - `GovernanceConsole.exe`: `52569DEE0085B1B05E46D55F0EB28DC529BD47278F8FA5C6D142C56448FAD2AC` (matches `dist\GovernanceConsole.exe`)
- **Shortcuts**: Desktop (`Governance.lnk`) and Start Menu (`Programs\Governance\Governance.lnk`) target `%LOCALAPPDATA%\Governance\Desktop\GovernanceHost.exe`.
- **Live Launch**: Launched `%LOCALAPPDATA%\Governance\Desktop\GovernanceHost.exe` directly; confirmed `GovernanceHost.exe` (PID `27236`), `GovernanceConsole.exe` (PID `6540`), BFF `server.js`, and supervised `broker.js` running cleanly with all 4 DPAPI credentials intact.
- **Untouched Production Artifacts**:
  - Edge HKCU Native Messaging registration: `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` → `C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json` (unchanged).
  - Legacy rollback: `%LOCALAPPDATA%\Governance\App\GovernanceLauncher.exe` (`8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`, unchanged).

---

## 7. Remaining Limitations & Owner Manual Verification Checklist

1. **Edge Browser Extension Reload**: Microsoft Edge caches unpacked extensions in memory; in `edge://extensions`, click **Reload** on the Governance extension loaded from `C:\PROJECT\Governance\implementation\browser-extension` to pick up the redesigned popup UI.
2. **Chrome & Opera GX**: Honestly marked **Planned — Not Yet Supported** in Governance Desktop; only Microsoft Edge is currently registered and verified.
3. **Owner Manual Verification Steps**:
   - Open **Governance Desktop** (`Governance` shortcut): confirm **Home** shows `Ready` and independent **PET** / **Browser Extensions** ON/OFF switches.
   - Toggle **PET** OFF → confirm **Browser Extensions** remains ON and Edge extension popup still shows `Ready` (Extension `Enabled`, PET `Disabled`).
   - Toggle **Browser Extensions** OFF → confirm Edge extension popup shows `Disabled in Desktop` while **PET** remains unaffected, then turn both back ON.
   - Close **Governance Desktop** (`X`) and reopen: confirm clean reopen and persisted Dark/Light theme preference.
