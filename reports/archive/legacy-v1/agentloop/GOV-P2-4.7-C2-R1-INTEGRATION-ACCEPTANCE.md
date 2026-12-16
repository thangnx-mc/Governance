# GOV-P2-4.7-C2-R1 — Integration Acceptance & C5 Deployment Verification

- **Task ID:** GOV-P2-4.7-C2-R1-C5 (Owner Desktop Deployment & Production Verification)
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **C5 Baseline Commit SHA:** `78cc099d7d1c1188e379ee5a279f88ca6f4730e2` (`HEAD == origin/main`)
- **Deployment Attempt Timestamp:** `2026-12-16T01:29:07.0937690Z`
- **Completion Status:** `BLOCKED — DEPLOYMENT FAILED`

> [!CAUTION]
> Official installer `implementation/desktop/packaging/install-desktop.ps1` failed with **exit code 1** because the independently running **Broker (PID 33704)** holds a directory handle on `C:\Users\nguye\AppData\Local\Governance\Desktop\implementation\broker`. The existing installed Desktop version was safely restored from `Desktop.backup-14888` without terminating Broker, modifying credentials, or editing registry keys. **Do NOT close C2-R1 yet.**

---

## 1. Deployment Execution Result

1. **Graceful Desktop Shutdown (PASS):**
   - Closed `GovernanceHost.exe` (PID 16796) and `server.js` (PID 3380) via the official authenticated flow (`arm_launch_unlock` → `POST /api/auth/launcher-exchange` → `POST /api/lifecycle/quit` with `X-Governance-CSRF`, HTTP `200`, `brokerStopped: false`).
   - Verified `GovernanceHost.exe` and `server.js` exited.
   - Verified **Broker (PID 33704)** and **Opera GX Native Messaging Host (PID 33652)** remained running untouched.
2. **Official Installer Execution (FAIL — Exit Code `1`):**
   - Command: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\PROJECT\Governance\implementation\desktop\packaging\install-desktop.ps1`
   - Error (line 88):
     ```
     Move-Item : Cannot remove item C:\Users\nguye\AppData\Local\Governance\Desktop\implementation\broker:
     The process cannot access the file 'C:\Users\nguye\AppData\Local\Governance\Desktop\implementation\broker'
     because it is being used by another process.
     ```
   - **Secondary Installer Defect Found:** `Move-Item` partially moved root executables/DLLs into `C:\Users\nguye\AppData\Local\Governance\Desktop.backup-14888` before hitting the locked `implementation\broker` folder, and the `catch` block skipped rollback because `Test-Path $InstallDir` was still `True`.
3. **Safe Restoration of Existing Installation (PASS):**
   - Restored all 13 root files from `Desktop.backup-14888` back to `C:\Users\nguye\AppData\Local\Governance\Desktop` without touching `implementation\broker` or killing Broker PID 33704.
   - Verified restored hashes match pre-deployment binaries:
     - `GovernanceHost.exe`: `D8B513A71045A76EDFAF6727AD2800ACC97E24B32E476C3B7B528ABEC0FFE3EE`
     - `GovernanceConsole.exe`: `E21D328B57B328BC35AE2A6AC0EB8B52188B681C7CC6DFDB550C63AEFF17F5DB`
     - `Governance.Client.dll`: `0DED2DACA8778AE515432A7444C1D5B5648E930C58DCB7DABF5648161436F726`
   - **Proposed Separate Correction (NOT modified in this task):**
     - Update `install-desktop.ps1` to (a) avoid moving a directory locked by an independently running Broker (either coordinate a graceful Broker stop/restart via Supervisor or update non-locked artifacts in-place atomically), and (b) restore partial moves inside `catch`.

---

## 2. Installed vs Source Artifact Parity

Because `install-desktop.ps1` aborted on the locked `implementation\broker` directory:
- `GovernanceHost.exe`, `GovernanceConsole.exe`, and `Governance.Client.dll` were safely restored to the pre-C5 deployment state.
- C5 updates to `browser-pairing.js`, `host.js`, and `install-metadata.json` are **committed in the repository (`78cc099d7d1c1188e379ee5a279f88ca6f4730e2`)** but **NOT yet deployed** into `%LOCALAPPDATA%\Governance\Desktop`.
- **Note:** Opera GX's production Native Messaging manifest (`com.governance.broker_bridge.opera_gx.json`) points directly to `C:\PROJECT\Governance\implementation\extension-host\bin\governance-broker-host.cmd`, so Opera GX's **live** Native Messaging Host (PID 33652) is already running the repository C5 `host.js`!

---

## 3. Actual Extension IDs & Production Browser States

| Browser | Actual Extension ID | Registration Status | Pairing State | Live Host / Evidence |
| --- | --- | --- | --- | --- |
| **Microsoft Edge** | `oedbgdahjdbpahemcfnmjcleccdhlgpi` | `VERIFIED_OK` | `PAIRED_OFFLINE` (`paired: true`, `pairedAt: 2026-12-10T00:44:39.992Z`, `lastConnectedAt: 2026-12-16T01:19:42.985Z`) | Existing pairing preserved untouched. |
| **Opera GX** | `dnpmkioefoecaoapmjfjhkebihlpeeen` | `VERIFIED_OK` (all 4 Governance IDs authorized) | `UNPAIRED` (`paired: false`) | Live Native Messaging Host **PID 33652** actively running (`chrome-extension://dnpmkioefoecaoapmjfjhkebihlpeeen/`) — `Access to the specified native messaging host is forbidden.` is **RESOLVED**. Awaiting Owner Connect/Pair confirmation after Desktop redeployment. |
| **Google Chrome** | N/A | `NOT_REGISTERED` | `UNPAIRED` | `installed: false` (mock tests only). |
| **Mozilla Firefox** | N/A | `NOT_REGISTERED` | `UNPAIRED` | `installed: false` (runtime unverified). |

---

## 4. Full Post-Fix Regression Test Results (84/84 Passed, 0 Failed, 0 Skipped)

All suites executed **in full** after the final C5 commit (`78cc099d7d1c1188e379ee5a279f88ca6f4730e2`):

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/extension-host/test/browser-pairing.test.js` | 9 | 0 | 0 | 2.8s |
| `implementation/extension-host/test/host.test.js` (FULL) | 22 | 0 | 0 | 157.0s |
| `extension.test.js` + `broker/test/{pet-policy,ef51}.test.js` | 23 | 0 | 0 | 15.2s |
| Owner Console (`autostart`, `phase2`, `owner-console`, `dashboard`) | 19 | 0 | 0 | 77.6s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 63.0s |
| `implementation/extension-host/test/live-browser-runtime.test.js` (Edge + Opera GX) | 1 | 0 | 0 | 264.6s |
| **Total** | **84** | **0** | **0** | — |

---

## 5. Production Safety & Preservation

- **Broker (PID 33704)** remained running independently throughout Desktop shutdown, failed install, and restoration.
- **No manual registry edits, no destructive rollback, no Chrome/Firefox installed.**
- **All 4 DPAPI credentials and legacy `GovernanceLauncher.exe` SHA256 hashes verified unchanged:**
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
  - Legacy `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`
- Stray test browser processes: **NONE**.
- `implementation/broker/state/`: preserved untouched.

---

## 6. Next Steps Required Before Closing C2-R1

1. Authorize a small corrective task to fix `install-desktop.ps1` (handle an independently running Broker lock safely + fix partial-`Move-Item` rollback inside `catch`), without asking the Owner to run terminal commands.
2. Re-run deployment through the fixed installer and reopen Governance Desktop.
3. Complete the single Owner confirmation step to pair Opera GX (`dnpmkioefoecaoapmjfjhkebihlpeeen`) via Governance Desktop → **Browser Extensions → Opera GX → Connect / Pair**.
4. Confirm live `PAIRED_CONNECTED` idle persistence and independent operation for both Edge and Opera GX.
