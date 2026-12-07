# GOV-P2-2.3-EDGE — Microsoft Edge Native Messaging Registration & Live E2E Verification

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-2.3-EDGE`
- **Phase:** `P2 — Component Integration`
- **Profile:** `C — HIGH-RISK / SECURITY / EXTERNAL INTEGRATION`
- **Baseline Commit:** `63300bec60d79ba8f68dfbc8773d618b3ea1ae69` (`HEAD == origin/main`, clean working tree)
- **Target Browser:** Microsoft Edge Stable (`158.0.4370.61`, current Windows user only; Chrome and Opera GX excluded)
- **Completion Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`** (temporary E2E verification only; permanent credential storage, permanent Edge installation, `P2-2.4`, and `P3` remain deferred/unauthorized).

---

## 2. Stage A — Read-Only Preflight (`[VERIFIED]`)

- **Repository:** `HEAD == origin/main == 63300bec60d79ba8f68dfbc8773d618b3ea1ae69`; clean working tree.
- **Microsoft Edge Executable:** `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` (`ProductName: Microsoft Edge`, `ProductVersion: 158.0.4370.61`).
- **Node.js Executable:** `C:\Program Files\nodejs\node.exe` (`v24.16.0`).
- **Pre-Existing Registry State (`com.governance.broker_bridge`):**
  - `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`: `False`
  - `HKLM:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`: `False`
  - `HKCU`/`HKLM` Chrome and Chromium fallback keys: all `False`
- **Edge Policy (`NativeHostsExecutablesLaunchDirectly`):** Both `HKLM:\SOFTWARE\Policies\Microsoft\Edge` and `HKCU:\SOFTWARE\Policies\Microsoft\Edge` were `ABSENT` (default Windows `.cmd` launcher behavior active, compatible with `implementation\extension-host\bin\governance-broker-host.cmd`).
- **Pre-Existing Edge Sessions:** `15` `msedge.exe` processes observed prior to test; preserved untouched throughout and after verification.

---

## 3. Stage B–D — Isolated Broker, Edge Loading & Temporary Registration (`[VERIFIED]`)

- **Temp Workspace (retained):** `C:\Users\nguye\AppData\Local\Temp\Governance-P2-2.3-EDGE-1796667829223-6240`
- **Isolated Broker:** Started on `127.0.0.1:60717` (`PID 22116`, state dir `broker-state-8`), `GET /health` -> `200 {"ok":true,"paused":false,"count":0}`, seeded 1 task (`tsk-41e299539aae`) using distinct ephemeral `worker`, `owner`, and `pet` tokens kept solely in memory/controlled env (zero tokens written to disk, Registry, logs, or reports).
- **Isolated Edge Launch & Extension Loading:**
  - Launched `msedge.exe` (`PID 12156`) with `--user-data-dir=...\edge-profile-8`, `--remote-debugging-port=52945`, `--load-extension=C:\PROJECT\Governance\implementation\browser-extension`, and minimal env containing only `BROKER_PORT=60717` and `BROKER_PET_TOKEN=<ephemeral>` (no `BROKER_API_TOKEN` or `BROKER_OWNER_TOKEN`).
  - Edge loaded `Governance Broker Bridge (Read-Only)` (`v0.1.0`, `state: ENABLED`, actual Extension ID **`oedbgdahjdbpahemcfnmjcleccdhlgpi`**).
- **Generated Manifest (`...\com.governance.broker_bridge.json`):**
  ```json
  {
    "name": "com.governance.broker_bridge",
    "description": "Temporary E2E test manifest for GOV-P2-2.3-EDGE",
    "path": "C:\\PROJECT\\Governance\\implementation\\extension-host\\bin\\governance-broker-host.cmd",
    "type": "stdio",
    "allowed_origins": [
      "chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/"
    ]
  }
  ```
- **Temporary Registry Key & Readback:**
  - Created `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` `(Default) REG_SZ` pointing to the generated manifest and verified via `reg.exe query`.

---

## 4. Stage E — Live Runtime Verification (`[VERIFIED]`)

All live operations were executed directly inside the loaded Edge Extension Service Worker (`chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/src/background.js`) using `chrome.runtime.connectNative('com.governance.broker_bridge')` against the isolated Broker (`127.0.0.1:60717`).

- **Live Host Process Observed (`[VERIFIED]` via `Win32_Process`):**
  - `ProcessId: 24160`, `ParentProcessId: 3448`
  - `CommandLine: node "C:\PROJECT\Governance\implementation\extension-host\bin\..\src\host.js" chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/ --parent-window=0`

### 4.1 Positive Operations & Invalid Operation (`[VERIFIED]`)

| Operation | Request ID | Observed Edge Response |
| --- | --- | --- |
| `health` | `live-h1` | `{"id":"live-h1","ok":true,"op":"health","data":{"ok":true,"paused":false,"count":1}}` |
| `tasks.list` | `live-t1` | `{"id":"live-t1","ok":true,"op":"tasks.list","data":{"paused":false,"count":1,"tasks":[{"id":"tsk-41e299539aae","state":"AWAITING_APPROVAL","executionGen":0}]}}` |
| `tasks.get` (`tsk-nonexistent`) | `live-t2` | `{"id":"live-t2","ok":false,"op":"tasks.get","error":{"code":"NOT_FOUND","statusCode":404,"message":"Task not found."}}` |
| `events.list` (`sinceSeq=0, limit=10`) | `live-e1` | `{"id":"live-e1","ok":true,"op":"events.list","data":{"resyncRequired":false,"oldestAvailableSeq":1,"highWatermarkSeq":1,"events":[{"seq":1,"eventType":"task.created","taskId":"tsk-41e299539aae",...}]}}` |
| `tasks.create` (invalid/disallowed) | `live-bad` | `{"id":"live-bad","ok":false,"error":{"code":"UNKNOWN_OPERATION","message":"Operation is not allowlisted: tasks.create"}}` |

### 4.2 Failure & Recovery Paths (`[VERIFIED]`)

1. **Broker Unavailable:** Closed isolated Broker -> `health` (`fail-b1`) returned `{"id":"fail-b1","ok":false,"op":"health","error":{"code":"BROKER_UNAVAILABLE","message":"Broker unavailable (127.0.0.1:60717 connection refused)."}}`.
2. **Broker Restored:** Restarted isolated Broker on `127.0.0.1:60717` -> `health` (`rec-b1`) returned `{"id":"rec-b1","ok":true,"op":"health","data":{"ok":true,"paused":false,"count":1}}`.
3. **Host Disconnect:** Stopped task-owned Host `PID 24160` -> Edge port `onDisconnect` fired with `"Native host has exited."`.
4. **Host Unavailable:** Pointed `HKCU` Registry key to a nonexistent manifest -> `connectNative` failed with `{"ok":false,"disconnected":true,"error":{"code":"HOST_DISCONNECTED","message":"Specified native messaging host not found."}}`.

---

## 5. Stage F — Cleanup & State Verification (`[VERIFIED]`)

- Removed `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`; `Test-Path` returned **`False`**.
- Closed isolated Edge (`PID 12156`), stopped isolated Broker (`PID 22116`), verified `LEFTOVER_TEST_EDGE=0`, `LEFTOVER_HOST=0`, `127.0.0.1:60717` `PORT_CLOSED`, and `USER_MSEDGE_COUNT=15` (pre-existing Edge processes untouched).
- Retained `C:\Users\nguye\AppData\Local\Temp\Governance-P2-2.3-EDGE-1796667829223-6240` (including sanitized `e2e-evidence.json`).

---

## 6. Acceptance Criteria (`AC-01`–`AC-12`)

| ID | Classification | Notes |
| --- | --- | --- |
| `AC-01` Baseline | **`VERIFIED`** | `63300bec60d79ba8f68dfbc8773d618b3ea1ae69` verified; zero frozen source/test files modified. |
| `AC-02` Preflight | **`VERIFIED`** | Edge `158.0.4370.61`, Node `v24.16.0`, `.cmd` launcher, Registry, and Edge policies inspected pre-mutation. |
| `AC-03` Isolation | **`VERIFIED`** | Dedicated `edge-profile-8`, `broker-state-8`, `127.0.0.1:60717`, ephemeral tokens. |
| `AC-04` Extension Loading | **`VERIFIED`** | Unpacked Extension loaded in Edge; actual ID `oedbgdahjdbpahemcfnmjcleccdhlgpi` recorded. |
| `AC-05` Registration | **`VERIFIED`** | `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` created and read back. |
| `AC-06` Host Launch | **`VERIFIED`** | Edge launched `host.js` (`PID 24160`, `ParentProcessId 3448`). |
| `AC-07` Broker Connectivity | **`VERIFIED`** | Host reached isolated Broker using ephemeral `BROKER_PET_TOKEN` only. |
| `AC-08` Read-Only Operations | **`VERIFIED`** | `health`, `tasks.list`, `tasks.get` (`404`), and `events.list` verified from Edge Extension Service Worker. |
| `AC-09` Failure Paths | **`VERIFIED`** | Broker down, Broker restored, Host disconnect, Host unavailable, and disallowed `tasks.create` verified. |
| `AC-10` Security Scope | **`VERIFIED`** | Zero real credentials, zero policy/HKLM/Chrome/Opera GX changes, zero unrelated processes touched. |
| `AC-11` Cleanup | **`VERIFIED`** | Temp Registry key removed (`False`), `LEFTOVER_TEST_EDGE=0`, `LEFTOVER_HOST=0`, `PORT_CLOSED`. |
| `AC-12` Evidence | **`VERIFIED`** | All runtime outputs, PIDs, and sanitized logs captured with zero secret leakage. |

---

## 7. Unresolved Limitations & Temporary vs. Permanent Distinction

- **Popup UI Automation Limitation (`[VERIFIED]` observation):** When `popup.html` was opened as a browser tab via CDP `Target.createTarget`, `background.js:244` rejected `sender.tab` with `UNAUTHORIZED_SENDER` (`"External or tab senders are forbidden."`), and `chrome.action.openPopup()` on an unattended fresh profile with `edge://sync-confirmation-dialog/` auto-dismissed the toolbar popup target before CDP attached. All live E2E Native Messaging calls were therefore verified directly from the loaded Edge Extension Service Worker (`chrome.runtime.connectNative`).
- **Temporary E2E vs. Permanent User Setup:** This task verified **temporary** isolated E2E integration only (`BROKER_PET_TOKEN` in launched Edge process tree). Permanent daily-use Edge setup requires a separate future design for persistent credential provisioning (e.g., DPAPI/ACL storage) and pinned Extension IDs.
- **Changed Files:** Only `reports/agentloop/GOV-P2-2.3-EDGE.md` created.
