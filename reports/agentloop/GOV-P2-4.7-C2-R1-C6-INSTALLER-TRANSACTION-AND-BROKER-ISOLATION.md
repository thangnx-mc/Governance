# GOV-P2-4.7-C2-R1-C6 — Broker-Safe Desktop Installer & Transactional Rollback

- **Task ID:** GOV-P2-4.7-C2-R1-C6
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `72d2320d29e9d752b768a30130e68767fa1d3d6e` (C5 source: `78cc099d7d1c1188e379ee5a279f88ca6f4730e2`)
- **Status:** `PARTIAL — OWNER ACTION REQUIRED`

> [!IMPORTANT]
> C5/C6 Desktop deployment **succeeded** (`exitCode: 0`) while the independently running **Broker (PID 33704)** remained alive untouched, with 6/6 installed artifact SHA256 parity and deferred Broker update staged cleanly. Status remains **`PARTIAL — OWNER ACTION REQUIRED`** until the Owner opens Governance Desktop in their interactive Windows session and clicks **Connect / Pair** for **Opera GX** (plus confirms idle `PAIRED_CONNECTED` for both Edge and Opera GX).

---

## 1. Root-Cause Analysis

The previous `install-desktop.ps1` failed during C5 deployment due to two defects:
1. **Whole-directory rename while Broker is alive:** `Move-Item -LiteralPath $InstallDir -Destination $BackupDir` attempted to move `C:\Users\nguye\AppData\Local\Governance\Desktop` while the independent Broker (`node.exe` PID `33704`) held an open handle under `$InstallDir\implementation\broker`.
2. **Incomplete `catch` rollback on partial `Move-Item`:** `catch` only restored `$BackupDir` when `(-not (Test-Path $InstallDir))`. When `Move-Item` partially moved root files into `$BackupDir` before failing on `implementation\broker`, `$InstallDir` remained present and `catch` skipped rollback.

---

## 2. Chosen Deployment Architecture & Transaction Design

Implemented **Per-File Transactional Replacement + Explicit JSON Transaction Journal + Deferred Broker Staging** in `implementation/desktop/packaging/install-desktop.ps1`:

- **No whole-directory rename:** Never renames or deletes `$InstallDir` or `$InstallDir\implementation\broker`.
- **Live Broker Detection (`Test-BrokerActiveInInstallDir`):** Checks `$SimulateBrokerRunning`, running `node.exe` command lines referencing `$InstallDir\implementation\broker`, live `.broker.lock` PID liveness, and exclusive file-lock probes inside `$InstallDir\implementation\broker`. **Never terminates Broker.**
- **Complete Pre-Commit Staging:** Builds complete Desktop staging tree (`$StageDir`) and Broker staging tree (`$BrokerStageDir`), validating all required artifacts and computing SHA256 hashes before modifying any live file.
- **Explicit Transaction Journal (`$InstallDir\.install-transaction.json`) & Backup (`$InstallDir\.install-backups\tx-<id>`):**
  - Records every target file (`relPath`, `existedBefore`, `originalSha256`, `expectedSha256`, `backupPath`, `promoted`).
  - Backs up all pre-existing target files BEFORE promoting any file.
  - Promotes staged files per-file, then validates every promoted file's SHA256 against `expectedSha256`.
  - Deletes backup/staging/journal **only after** post-install SHA256 validation succeeds.
- **Idempotent Crash-Safe Rollback (`Invoke-TransactionRollback`):**
  - Triggered both in `catch` on any failure AND automatically at installer startup if an incomplete `.install-transaction.json` (`BACKING_UP`, `PROMOTING`, `VALIDATING`, `ROLLING_BACK`) is found from a prior interrupted run.
  - Restores every `existedBefore: true` file (verifying `originalSha256`) and removes every `existedBefore: false` file, leaving unowned files, credentials, and `implementation\broker\state\*` untouched.

### Deferred Broker Update Lifecycle
- When Broker IS running during Desktop install:
  - Broker files are staged to `$InstallDir\.pending-updates\broker\payload\` with `$InstallDir\.pending-updates\broker\pending-update.json` (`schemaVersion: 1`, `status: 'PENDING_BROKER_EXIT'`, per-file SHA256 map).
  - Live `$InstallDir\implementation\broker` is left completely untouched.
- Once Broker exits normally through its lifecycle:
  - Running `install-desktop.ps1 -ApplyPendingBrokerOnly` (or a normal installer run while Broker is stopped) verifies every staged payload file against `pending-update.json`, promotes them transactionally, validates SHA256, and clears `.pending-updates\broker\`.
  - Refuses fail-closed if Broker is still running.

---

## 3. Automated Test Evidence (`86/86` Passed, `0` Failed, `0` Skipped)

### New C6 Installer Transaction & Recovery Suite (`implementation/desktop/test/installer.test.js` — `2/2` PASS, all 12 cases verified by file content + SHA256)
1. Live child process holding exclusive handle in `implementation\broker\src\broker.js` → Desktop deployment succeeds without stopping Broker.
2. Desktop binaries & non-Broker files updated with exact SHA256 parity while Broker stays alive.
3. Broker update staged in `.pending-updates\broker\pending-update.json` + `payload\` (SHA256 verified); live Broker file stays at v1.
4. After Broker exits normally, `-ApplyPendingBrokerOnly` applies deferred Broker update (SHA256 verified) and clears `.pending-updates\broker\`.
5. Fault during backup (`-FaultInject DuringBackup`) restores all original files (exact SHA256).
6. Fault after partial promotion (`-FaultInject MidPromote`) restores all original files and removes newly created v2-only files.
7. Fault during post-install validation (`-FaultInject DuringValidation`) restores all original files.
8. Process interruption mid-promote (`-FaultInject InterruptMidPromote`, exit 99) leaves journal → next installer run rolls back cleanly and completes upgrade.
9. Unowned files (`custom-owner-note.txt`, `unowned.txt`) remain completely untouched.
10. Credentials (`owner-token.dpapi.json`) and `implementation\broker\state\tasks.json` remain untouched.
11. Repeated installer execution is idempotent with exact SHA256 parity.
12. No non-Desktop process (including the live test Broker) is terminated.

### Complete Regression Suites After Final C6 Code Change

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/desktop/test/installer.test.js` | 2 | 0 | 0 | 23.8s |
| `browser-pairing.test.js` + `extension.test.js` + `pet-policy.test.js` + `ef51.test.js` | 32 | 0 | 0 | 15.2s |
| `implementation/extension-host/test/host.test.js` | 22 | 0 | 0 | 163.2s |
| Owner Console (`autostart`, `phase2`, `owner-console`, `dashboard`) | 19 | 0 | 0 | 77.1s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 64.0s |
| `implementation/extension-host/test/live-browser-runtime.test.js` (Edge + Opera GX) | 1 | 0 | 0 | 201.9s |
| **Total** | **86** | **0** | **0** | — |

---

## 4. Production Deployment & Live Verification

- **Deployment Timestamp:** `2026-12-16T09:39:16.2223267Z` (`exitCode: 0`)
- **Before/After Process State:**
  - **Broker PID `33704`:** Alive before, during, and after deployment (`node.exe ...\Desktop\implementation\broker\src\broker.js`).
  - **Opera GX Native Messaging Host PID `33652`:** Alive (`chrome-extension://dnpmkioefoecaoapmjfjhkebihlpeeen/`).
  - **GovernanceHost.exe:** Launched PID `20980` via `Win32_Process.Create` (running in background; interactive GUI + `server.js` session should be opened from the Owner's Desktop shortcut for the final UI Connect/Pair click).
- **Deferred Broker Update State:** `PENDING_BROKER_EXIT` (`createdAt: 2026-12-16T09:39:28.0199074Z`, `brokerReason: LIVE_BROKER_PROCESS_PID_33704`, `9` files staged cleanly).

### Installed Artifact SHA256 Parity (`6/6 MATCH=True`)

| Artifact | SHA256 | Parity |
| --- | --- | --- |
| `implementation/extension-host/src/browser-pairing.js` | `6EECA6EB9D86AAC467B37DFB9FA9FF0971B50A1AA9FA626FD83D2FBCE816B424` | `MATCH=True` |
| `implementation/extension-host/src/host.js` | `45C1AC7887919961B564C4D9DFF9BA212F379C3B96425CE970514115499E6843` | `MATCH=True` |
| `implementation/browser-extension/packages/chromium/manifest.json` | `D732F1203777E45A2573125473DAA15FCCA4A5E111F304BB659AD166387195ED` | `MATCH=True` |
| `implementation/browser-extension/packages/firefox/manifest.json` | `41259231DC525B1969C0069EFC67AA6718060857C266224576DE3807E8FB1990` | `MATCH=True` |
| `GovernanceHost.exe` | `D8B513A71045A76EDFAF6727AD2800ACC97E24B32E476C3B7B528ABEC0FFE3EE` | `MATCH=True` |
| `GovernanceConsole.exe` | `E21D328B57B328BC35AE2A6AC0EB8B52188B681C7CC6DFDB550C63AEFF17F5DB` | `MATCH=True` |

- `install-metadata.json`: `sourceRepoRoot: "C:\\PROJECT\\Governance"`, `installerModel: "transactional-v1"`.

---

## 5. Production Browser & Credential Preservation

- **Microsoft Edge (`oedbgdahjdbpahemcfnmjcleccdhlgpi`):** `VERIFIED_OK`, `PAIRED_OFFLINE` (`paired: true`, `pairedAt: 2026-12-10T00:44:39.992Z`, `lastConnectedAt: 2026-12-16T01:19:42.985Z`). Untouched.
- **Opera GX (`dnpmkioefoecaoapmjfjhkebihlpeeen`):** `VERIFIED_OK` (all 4 verified Governance IDs authorized), live Native Messaging Host PID `33652` running (zero `forbidden` error), pairing state **`UNPAIRED`** pending Owner UI confirmation.
- **Google Chrome & Mozilla Firefox:** Not installed (`installed: false`).
- **All 4 DPAPI credentials & legacy `GovernanceLauncher.exe` SHA256 hashes unchanged:**
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
  - Legacy `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`

---

## 6. Remaining Owner Interaction

1. Open **Governance Desktop** from the Desktop shortcut (`Governance.lnk`).
2. Navigate to **Browser Extensions → Opera GX** and click **Connect / Pair** (confirming Owner pairing).
3. Confirm both **Microsoft Edge** and **Opera GX** show `PAIRED_CONNECTED` and remain connected while idle (and independently when one browser is closed).
