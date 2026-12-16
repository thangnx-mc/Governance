# GOV-P2-2.6-EDGE-PRODUCTION-SETUP — Permanent Edge Registration & Daily-Use Verification

## 1. Task Metadata & Baseline

- **Task ID:** `GOV-P2-2.6-EDGE-PRODUCTION-SETUP`
- **Phase:** `P2 — Component Integration`
- **Baseline Commit:** `e23a467327aa0797ec5438adf62c1b3d87a2e6c9` (`HEAD == origin/main`, clean working tree)
- **Target Browser:** Microsoft Edge Stable (`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`, `158.0.4370.61`)
- **Installed Extension ID:** `oedbgdahjdbpahemcfnmjcleccdhlgpi` (`C:\PROJECT\Governance\implementation\browser-extension`)
- **Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`**

---

## 2. Preflight Findings (`[VERIFIED]`)

- **Edge Version & Profile:** Microsoft Edge Stable `158.0.4370.61`; `Default` profile (`%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Secure Preferences`) contains `oedbgdahjdbpahemcfnmjcleccdhlgpi` (`path: C:\PROJECT\Governance\implementation\browser-extension`, `location: 4`), enabled by Owner. `25` pre-existing `msedge.exe` processes observed and preserved untouched throughout.
- **Pre-Mutation Registry & Policies:** `HKCU`/`HKLM` `com.governance.broker_bridge` keys absent (`False`); `HKLM`/`HKCU\SOFTWARE\Policies\Microsoft\Edge` absent (`False` -> `NativeHostsExecutablesLaunchDirectly` absent, `.cmd` launcher compatible).
- **Pre-Mutation Credential Store:** `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` absent (`False`).

---

## 3. Production Credential Provisioning & ACL Verification (`[VERIFIED]`)

- **Command:** `node implementation/extension-host/bin/manage-pet-credential.js provision`
- **Result:** `{"ok":true,"operation":"provision","keyId":"pet-2026-12-08T0751-bcd2a1","filePath":"C:\\Users\\nguye\\AppData\\Local\\Governance\\credentials\\pet-token.dpapi.json"}`
- **Status Check (`status`):** `PROVISIONED`, `keyId: pet-2026-12-08T0751-bcd2a1`, `createdAt: 2026-12-08T07:51:28.934Z`.
- **NTFS ACL Verification (`verifyRestrictiveAcl`):**
  - Directory (`%LOCALAPPDATA%\Governance\credentials`): `{"bad":[],"ok":true,"allowedSids":["S-1-5-18","S-1-5-21-2312461299-2908483082-334141820-1001"],"protected":true}`
  - File (`pet-token.dpapi.json`): `{"bad":[],"ok":true,"allowedSids":["S-1-5-18","S-1-5-21-2312461299-2908483082-334141820-1001"],"protected":true}`
- **Security Note:** DPAPI `DataProtectionScope.CurrentUser` + restrictive NTFS ACLs prevent plaintext disk/Registry/env exposure and cross-user access, but do **not** isolate against malicious processes running under the same Windows `CurrentUser` account.

---

## 4. Permanent Edge Native Messaging Registration (`[VERIFIED]`)

- **Manifest Path (user-local, outside repo):** `C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json`
- **Manifest Contents:**
  ```json
  {
    "name": "com.governance.broker_bridge",
    "description": "Governance Broker read-only Native Messaging Host for Microsoft Edge",
    "path": "C:\\PROJECT\\Governance\\implementation\\extension-host\\bin\\governance-broker-host.cmd",
    "type": "stdio",
    "allowed_origins": [
      "chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/"
    ]
  }
  ```
- **Registry Key (`reg.exe query`):**
  - `HKEY_CURRENT_USER\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`
  - `(Default) REG_SZ C:\Users\nguye\AppData\Local\Governance\native-messaging\com.governance.broker_bridge.edge.json`

---

## 5. Production Broker Startup & Real Edge Popup E2E Verification (`[VERIFIED]`)

- **Broker Startup Path:** `node implementation/broker/bin/start-broker-with-pet.js` listening on `127.0.0.1:5761` (`BROKER_PET_TOKEN` loaded directly from `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` into Broker memory; `BROKER_API_TOKEN` and `BROKER_OWNER_TOKEN` supplied only to Broker; Edge and Host environments had **no** `BROKER_PET_TOKEN`, `BROKER_API_TOKEN`, or `BROKER_OWNER_TOKEN`).
- **Live Host Process (`Win32_Process`):**
  - `ProcessId: 16488`, `ParentProcessId: 28404`
  - `CommandLine: node  "C:\PROJECT\Governance\implementation\extension-host\bin\..\src\host.js" chrome-extension://oedbgdahjdbpahemcfnmjcleccdhlgpi/ --parent-window=0`
- **Popup E2E Results (`chrome.action.openPopup()`, `0` console errors, `0` uncaught exceptions):**
  - **Initial:** `Host Transport: DISCONNECTED`, `Broker Health: UNKNOWN`, `Queue Paused: UNKNOWN`, `Task Count: -`, `Last Error: None`
  - **Check Health (empty):** `Host Transport: CONNECTED`, `Broker Health: HEALTHY`, `Queue Paused: false`, `Task Count: 0`, `Last Error: None`
  - **Empty Queue:** `Refresh Tasks` -> `No tasks.`; `Refresh Events` -> `No events.`
  - **Seeded Task (`tsk-3845c35a75c6`, isolated temp state):** `Task Count: 1`, `tsk-3845c35a75c6 [AWAITING_APPROVAL]`, `#1 task.created (tsk-3845c35a75c6)`
  - **Broker Shutdown:** `Host Transport: CONNECTED`, `Broker Health: ERROR`, `Last Error: Broker unavailable (127.0.0.1:5761 connection refused).`
  - **Broker Restart (`start-broker-with-pet.js`):** `Broker Health: HEALTHY`, `Task Count: 1`, `Last Error: None`
  - **Host Termination:** Reopened popup -> `Host Transport: ERROR`, `Broker Health: UNKNOWN`, `Queue Paused: UNKNOWN`, `Task Count: -`, `Last Error: Native host has exited.` (no stale health/metrics).
- **Evidence Temp Dir (retained in `%TEMP%`):** `C:\Users\nguye\AppData\Local\Temp\Governance-P2-2.6-PROD-VERIFY-1796716406771-9028` (screenshots `01-initial.png`..`07-host-disconnected.png`, `prod-verify-evidence.json`).

---

## 6. Post-Verification State & Rollback / Revocation Procedures

- **Post-Verification State (`[VERIFIED]`):**
  - `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` -> `True` (intact)
  - `%LOCALAPPDATA%\Governance\native-messaging\com.governance.broker_bridge.edge.json` -> `True` (intact)
  - `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` -> `True` (intact)
  - Port `5761` listening sockets -> `0` (temporary test Broker stopped); leftover test/Host processes -> `0`; pre-existing user `msedge.exe` processes -> `25` (untouched).
- **Rollback Procedures:**
  1. Remove Registry registration: `reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge" /f`
  2. Remove production manifest: `Remove-Item "$env:LOCALAPPDATA\Governance\native-messaging\com.governance.broker_bridge.edge.json"`
  3. Disable/remove unpacked extension in Edge via `edge://extensions`.
- **Safe Credential Revocation Procedure (Distinguishing Local Deletion vs. Server-Side Revocation):**
  1. Stop the running Broker process holding the in-memory PET token.
  2. Delete the local encrypted DPAPI file: `node implementation/extension-host/bin/manage-pet-credential.js revoke` (local deletion alone does **not** revoke an already-running Broker or cached Host session).
  3. Start the Broker without a PET credential (or run `rotate` and start Broker with the replacement) so old tokens receive `401 Unauthorized` and unprovisioned Host sessions fail closed with `CREDENTIAL_NOT_PROVISIONED`.

---

## 7. Changed-File Inventory & Remaining Limitations

- **Repository Changed Files:** Only `reports/agentloop/GOV-P2-2.6-EDGE-PRODUCTION-SETUP.md` updated (no source, permission, policy, Chrome, or Opera GX changes).
- **Remaining Limitation:** The Owner's already-running `Default` Edge window (`25` processes without `--remote-debugging-port`) was preserved untouched, so the final live-session UI click inside that specific window remains for Owner visual confirmation once `start-broker-with-pet.js` is started.
