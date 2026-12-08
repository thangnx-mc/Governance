# GOV-P2-2.4-EDGE-POPUP — Live Edge Extension UI Verification

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-2.4-EDGE-POPUP`
- **Phase:** `P2 — Component Integration`
- **Baseline Commit:** `ab04494bd3e22ab897bba5a81eac0b15067aeb54` (`HEAD == origin/main`, clean working tree)
- **Target Browser:** Microsoft Edge Stable (`158.0.4370.61`, current Windows user only)
- **Node.js Version:** `v24.16.0`
- **Actual Extension ID:** `oedbgdahjdbpahemcfnmjcleccdhlgpi`
- **Final Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 2. Preflight (`[VERIFIED]`)

- **Repository:** Verified `HEAD == ab04494bd3e22ab897bba5a81eac0b15067aeb54`, clean working tree.
- **Registry & Processes Pre-Test:**
  - `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`: `False`
  - Pre-existing `msedge.exe` processes: `13`
- **Unit Tests Re-run:**
  - `implementation/browser-extension`: `node --test test\extension.test.js` -> `10/10 PASS` (`192.8246 ms`)
  - `implementation/extension-host`: `node --test test\host.test.js` -> `11/11 PASS` (`524.1597 ms`)
- **Inspected Popup Capabilities (`implementation/browser-extension/`):**
  - `manifest.json` declares `permissions: ["nativeMessaging"]`, `action.default_popup: "src/popup.html"`, and CSP `default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; connect-src 'none';`.
  - `src/popup.html` and `src/popup.js` implement status display (`#host-state`, `#broker-state`, `#paused-state`, `#task-count`, `#last-error`), three action buttons (`Check Health`, `Refresh Tasks`, `Refresh Events`), and two read-only lists (`#tasks-list`, `#events-list`).
  - `src/popup.html` / `src/popup.js` do **not** implement a task detail view or `tasks.get` UI control.

---

## 3. Isolated Test Environment (`[VERIFIED]`)

- **Retained Temp Directory:** `C:\Users\nguye\AppData\Local\Temp\Governance-P2-2.4-EDGE-POPUP-1796695401702-22988`
- **Isolated Broker:** `127.0.0.1:63927`, state dir `broker-state`, distinct ephemeral in-memory `worker`, `owner`, and `pet` tokens (`GET /health` -> `200 {"ok":true,"paused":false,"count":0}`).
- **Isolated Edge Launch:** `msedge.exe` (`PID 12532`) with `--user-data-dir=...\edge-profile`, `--remote-debugging-port=63928`, `--load-extension=C:\PROJECT\Governance\implementation\browser-extension`, `--no-first-run`, `--no-default-browser-check`, `--disable-features=msEdgeSyncPromo`, and process environment exposing only `BROKER_PORT=63927` and ephemeral `BROKER_PET_TOKEN` (no `BROKER_API_TOKEN` or `BROKER_OWNER_TOKEN`).
- **Temporary Registry Registration:** Created `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` pointing to generated manifest referencing `C:\PROJECT\Governance\implementation\extension-host\bin\governance-broker-host.cmd` and `chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/`.
- **Live Host Process Observed (`Win32_Process`):**
  - `ProcessId: 3248`, `ParentProcessId: 25656`
  - `CommandLine: node  "C:\PROJECT\Governance\implementation\extension-host\bin\..\src\host.js" chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/ --parent-window=0`

---

## 4. Popup UI Verification Matrix & Evidence

All popup scenarios were executed against the real Edge action popup (`chrome.action.openPopup()` -> `chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/src/popup.html`) via CDP DOM button clicks and screenshot capture (`...\screenshots\01-initial.png` through `08-host-unavailable.png`).

| # | Scenario | Classification | Observed Popup UI State | Evidence Screenshot |
| --- | --- | --- | --- | --- |
| 1 | Popup opens and renders without JS errors | **`VERIFIED`** | Rendered `Governance Bridge`, `0` console errors/warnings, `0` uncaught exceptions | `01-initial.png` |
| 2 | Initial connection/health state | **`VERIFIED`** | `Host Transport: DISCONNECTED`, `Broker Health: UNKNOWN`, `Queue Paused: UNKNOWN`, `Task Count: -`, `Last Error: None` | `01-initial.png` |
| 3 | Broker connection becomes healthy | **`VERIFIED`** | After clicking `Check Health`: `Host Transport: CONNECTED`, `Broker Health: HEALTHY`, `Queue Paused: false`, `Task Count: 0`, `Last Error: None` | `02-healthy-empty.png` |
| 4 | Task list loads & renders when tasks exist | **`VERIFIED`** | Seeded `tsk-fa6bd50d8cee`, `tsk-bd8de1aa97bd`; clicked `Check Health`, `Refresh Tasks`, `Refresh Events`: `Task Count: 2`, tasks rendered `[AWAITING_APPROVAL]`, events `#2`/`#1 task.created` | `04-tasks-populated.png` |
| 5 | Empty task state renders correctly | **`VERIFIED`** | Clicked `Refresh Tasks` & `Refresh Events` on empty Broker: `No tasks.`, `No events.` | `03-empty-tasks.png` |
| 6 | Task detail view for existing task | **`NOT IMPLEMENTED IN POPUP UI`** | `popup.html` / `popup.js` expose only `health`, `tasks.list`, and `events.list`; no task detail view or `tasks.get` control exists | N/A |
| 7 | Invalid/nonexistent task handling in popup | **`NOT IMPLEMENTED IN POPUP UI`** | No `tasks.get` input/control exists in `popup.html` (`tasks.get` `404` was verified at Service Worker/Host layer in `GOV-P2-2.3-EDGE`) | N/A |
| 8 | Broker shutdown produces unhealthy state | **`VERIFIED`** | Stopped Broker and clicked `Check Health`: `Host Transport: CONNECTED`, `Broker Health: ERROR`, `Last Error: Broker unavailable (127.0.0.1:63927 connection refused).` | `05-broker-down.png` |
| 9 | Broker recovery restores healthy state | **`VERIFIED`** | Restarted Broker on `127.0.0.1:63927` and clicked `Check Health`: `Broker Health: HEALTHY`, `Task Count: 2`, `Last Error: None` | `06-broker-recovered.png` |
| 10 | Native Host disconnect/unavailable handled without stale healthy state | **`VERIFIED`** | Terminated Host `PID 3248`, reopened popup: `Host Transport: ERROR`, `Broker Health: UNKNOWN`, `Queue Paused: UNKNOWN`, `Task Count: -`, `Last Error: Native host has exited.`; missing-manifest `Check Health` remained `ERROR` / `UNKNOWN` with `0` uncaught errors | `07-host-disconnected.png`, `08-host-unavailable.png` |

### 4.1 Console & Exception Output (`[VERIFIED]`)

- `Runtime.consoleAPICalled` / `Log.entryAdded`: `0` entries.
- `Runtime.exceptionThrown`: `0` uncaught exceptions across both popup sessions.

### 4.2 Sanitized Broker Log (`broker-state\logs\broker.log`)

```text
2026-12-08T02:03:21.719Z broker_started port=63927
2026-12-08T02:03:25.436Z task_created taskId=tsk-fa6bd50d8cee state=AWAITING_APPROVAL
2026-12-08T02:03:25.451Z task_created taskId=tsk-bd8de1aa97bd state=AWAITING_APPROVAL
2026-12-08T02:03:25.983Z broker_stopped
2026-12-08T02:03:26.183Z broker_started port=63927
2026-12-08T02:03:38.812Z broker_stopped
```

Zero tokens or credentials appear in Broker logs, Host command lines, or captured evidence.

---

## 5. Acceptance Criteria (`AC-01`–`AC-08`)

| ID | Classification | Notes |
| --- | --- | --- |
| `AC-01` | **`VERIFIED`** | Microsoft Edge Stable `158.0.4370.61` loaded unpacked `implementation/browser-extension/` (`oedbgdahjdbpahemcfnmjcleccdhlgpi`). |
| `AC-02` | **`VERIFIED`** | Real action popup (`chrome.action.openPopup()`) opened and rendered with `0` JS errors. |
| `AC-03` | **`VERIFIED`** | Live Broker health (`HEALTHY`, `paused=false`, `count`) displayed via `Check Health`. |
| `AC-04` | **`VERIFIED`** | Live seeded tasks and events rendered in `#tasks-list` and `#events-list`. |
| `AC-05` | **`VERIFIED`** | Empty (`No tasks.`), Broker down (`ERROR`), Broker recovery (`HEALTHY`), and Host disconnect (`UNKNOWN` / `ERROR`, cleared metrics) all verified. |
| `AC-06` | **`VERIFIED`** | Zero extension source/permission/CSP modifications; ephemeral `BROKER_PET_TOKEN` only; no HKLM/policy/Chrome/Opera GX changes. |
| `AC-07` | **`VERIFIED`** | Temp Registry removed (`False`), listening port `63927` count `0`, leftover test/Host processes `0`, `13` pre-existing `msedge` processes preserved. |
| `AC-08` | **`VERIFIED`** | Complete DOM captures, 8 PNG screenshots, sanitized logs, and explicit scope boundaries recorded. |

---

## 6. Cleanup & Explicit Verification Boundary

- **Cleanup Verified:**
  - `Test-Path 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge'` -> `False`
  - `Get-NetTCPConnection -LocalPort 63927 -State Listen` -> `0`
  - Leftover test Edge or `extension-host/src/host.js` processes -> `0`
  - Pre-existing user `msedge.exe` processes -> `13` (untouched)
  - Retained temp evidence directory: `C:\Users\nguye\AppData\Local\Temp\Governance-P2-2.4-EDGE-POPUP-1796695401702-22988`
- **Verified vs. Unverified Boundary:**
  - **Verified:** Real Edge Stable popup rendering, button-driven `health` / `tasks.list` / `events.list` flows, empty state, populated state, Broker shutdown & recovery, and Host disconnect/unavailable clearing.
  - **Not Applicable / Not Implemented in Current Popup:** Interactive task detail view (`tasks.get`) UI and nonexistent task error UI inside `popup.html` (no such controls exist in the `GOV-P2-2.2` minimal MV3 popup).
  - **Out of Scope / Deferred:** Permanent Edge registration, DPAPI credential storage, Chrome/Opera GX registration, and Broker mutations.
- **Changed Files:** Only `reports/agentloop/GOV-P2-2.4-EDGE-POPUP.md` created.
