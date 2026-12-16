# GOV-P2-4.7-C2-R1-C6-R1 — Atomic Journal Replacement & Deferred Broker Update Lifecycle

- **Task ID:** GOV-P2-4.7-C2-R1-C6-R1
- **Repository:** `C:\PROJECT\Governance` (`thangnx-mc/Governance`)
- **Branch:** `main`
- **Baseline:** `c78262872a3f404351d2ca1b79e93458af485e88`
- **Status:** `PARTIAL — OWNER ACTION REQUIRED`

> [!IMPORTANT]
> Both C6-R1 architecture fixes (atomic `ReplaceFileW` journal replacement and Broker Supervisor deferred update lifecycle integration) are implemented, verified (`89/89` tests PASS), and deployed to production (`exitCode: 0`) while **Broker PID `33704`** stayed alive untouched. C2-R1 overall status remains **`PARTIAL — OWNER ACTION REQUIRED`** until the Owner opens Governance Desktop in their interactive session and completes the single **Connect / Pair** confirmation for **Opera GX**.

---

## 1. Atomic Journal Replacement (`install-desktop.ps1`)

Replaced the remove-then-move `Write-JsonAtomic()` implementation with a crash-safe Windows atomic replacement primitive:

1. **Temp File Write & Flush (`WriteThrough` + `FlushFileBuffers`):**
   - Opens `$tmp` (`$TargetPath.tmp.<pid>.<guid>`) using `[System.IO.FileStream]` with `FileMode.CreateNew`, `FileAccess.Write`, `FileShare.None`, `FileOptions.WriteThrough`.
   - Writes UTF-8 bytes and calls `$fs.Flush($true)` before disposing.
2. **Separate First-Time Creation vs Replacement:**
   - **First-time creation** (`!Test-Path $TargetPath`): `[System.IO.File]::Move($tmp, $TargetPath)`.
   - **Replacement of existing journal** (`Test-Path $TargetPath`): `[System.IO.File]::Replace($tmp, $TargetPath, $prevBak, $true)` (`ReplaceFileW`), which never deletes `$TargetPath` prior to atomic commit. `$prevBak` is removed best-effort only after `Replace` succeeds.
3. **Orphan Cleanup:**
   - `finally` cleans up `$tmp` and `$prevBak` on normal exceptions.
   - `Invoke-TransactionRollback` sweeps orphaned `*.tmp.*` and `*.prev.*` files on startup recovery after a hard crash.

### Crash & Fault-Injection Test Evidence (`implementation/desktop/test/installer.test.js`, Test #3)
All 6 fault-injection cases verified both **journal JSON integrity** and **exact installation file SHA256 hashes**:
1. `TempWriteFail` (partial write + exception): fails, rolls back to v1, removes temp/journal, exact v1 SHA256 preserved.
2. `BeforeReplace` (post-flush exception before `File.Replace`): fails, rolls back to v1, removes temp/journal, exact v1 SHA256 preserved.
3. `ReplaceFail` (atomic replace failure): fails, previous valid journal preserved for rollback, rolls back to v1 cleanly.
4. `AfterReplace` (exception immediately after `File.Replace` commits `PROMOTING`): fails, rolls back using the newly committed journal, exact v1 SHA256 preserved.
5. `InterruptDuringUpdate` (`[Environment]::Exit(98)` hard exit during journal replacement): previous valid `BACKING_UP` journal remains intact and parseable JSON on disk; v1 files untouched.
6. Recovery on next installer invocation: detects preserved `BACKING_UP` journal, logs `Previous incomplete transaction rolled back cleanly`, restores cleanly, and completes v2 upgrade with verified SHA256 hashes.

---

## 2. Deferred Broker Update Lifecycle (`implementation/owner-console/src/broker-supervisor.js`)

Integrated deferred Broker updates directly into the **sole existing Broker lifecycle owner** (`createBrokerSupervisor`) — zero duplicate lifecycle owners, zero forced Broker kills:

### Lifecycle Sequence
1. Desktop installer detects live Broker (`LIVE_BROKER_PROCESS_PID_33704`) → leaves `implementation\broker` untouched and stages payload + SHA256 manifest in `.pending-updates\broker\pending-update.json` (`PENDING_BROKER_EXIT`).
2. Broker continues running normally.
3. When Broker exits through its normal lifecycle (`stopBrokerProcess()`, `restartBrokerProcess()`, `startBrokerProcess()` from `STOPPED`, or normal `child.once('exit')` with `code === 0` outside `withOperationLock`):
   - `applyPendingBrokerUpdateIfReady({ deferCleanup })` verifies Broker is stopped (no active child, no external attachment, no `.broker.lock`, port closed; otherwise returns `BROKER_STILL_ACTIVE`).
   - Verifies every staged file in `payload\` against its SHA256 in `pending-update.json`.
   - Invokes `install-desktop.ps1 -ApplyPendingBrokerOnly` (passing `-DeferPendingCleanup` when restarting/starting).
   - Verifies every promoted file in `brokerRepoRoot` against its expected SHA256.
4. On `restartBrokerProcess()` / `startBrokerProcess()`:
   - Starts Broker via existing `spawnAndVerifyBroker(creds)`.
   - **Only after `/health` passes:** `finalizePendingBrokerUpdateCleanup()` removes `.pending-updates\broker\` and the transaction backup.
   - **If `/health` fails:** `.pending-updates\broker\` (`APPLIED_PENDING_HEALTH`) and `backupDir` are **preserved**; `attemptedPendingUpdateKeys` prevents infinite retry loops (`DEFERRED_UPDATE_RETRY_EXHAUSTED`).

### Deferred Broker Lifecycle Test Evidence (`implementation/owner-console/test/deferred-broker-update.test.js`, `2/2` PASS)
Verified all 10 requirements: Broker stays alive while pending; active Broker returns `BROKER_STILL_ACTIVE`; normal `stopBrokerProcess` applies and verifies SHA256; normal `restartBrokerProcess` stops → applies → restarts via Supervisor → verifies `/health` → clears metadata only after `/health`; `/health` failure preserves `.pending-updates\broker` + `backupDir` and blocks infinite retry loops (`DEFERRED_UPDATE_RETRY_EXHAUSTED`); interrupted deferred update journal recovers cleanly; repeated processing is idempotent; no duplicate Broker process created; zero credential/state/pairing mutations.

---

## 3. Full Regression Suite Results (`89/89` Passed, `0` Failed, `0` Skipped)

| Suite | Passed | Failed | Skipped | Duration |
| --- | --- | --- | --- | --- |
| `implementation/desktop/test/installer.test.js` (incl. 6 journal crash cases) | 3 | 0 | 0 | 43.8s |
| `implementation/owner-console/test/deferred-broker-update.test.js` | 2 | 0 | 0 | 19.9s |
| `browser-pairing.test.js` (9) + `extension.test.js` (13) + `pet-policy` & `ef51` (10) | 32 | 0 | 0 | 44.0s |
| `implementation/extension-host/test/host.test.js` | 22 | 0 | 0 | 165.6s |
| Owner Console (`autostart`, `phase2`, `owner-console`, `dashboard`) | 19 | 0 | 0 | 80.6s |
| `implementation/desktop/Governance.Desktop.sln` (`dotnet test --no-restore`) | 10 | 0 | 0 | 64.0s |
| `implementation/extension-host/test/live-browser-runtime.test.js` (Edge + Opera GX) | 1 | 0 | 0 | 300.3s |
| **Total** | **89** | **0** | **0** | — |

---

## 4. Production Deployment & Safety Verification

- **Official Installer Execution (`2026-12-16T11:20:25Z`):** `exitCode: 0`.
- **Before/After Process State:**
  - **Broker PID `33704`:** Alive before, during, and after deployment (`LIVE_BROKER_PROCESS_PID_33704`).
  - **Pending Broker Update:** `PENDING_BROKER_EXIT` (`9` files staged cleanly; will apply automatically on the next normal Broker stop/restart via Supervisor).
- **Installed Artifact SHA256 Parity (`7/7 MATCH=True`):**
  - `broker-supervisor.js`: `3CA75676923C8E62FB3172149E796B2B62FF9F5A315608C12DF0FB97BFAD31D4`
  - `browser-pairing.js`: `6EECA6EB9D86AAC467B37DFB9FA9FF0971B50A1AA9FA626FD83D2FBCE816B424`
  - `host.js`: `45C1AC7887919961B564C4D9DFF9BA212F379C3B96425CE970514115499E6843`
  - `packages/chromium/manifest.json`: `D732F1203777E45A2573125473DAA15FCCA4A5E111F304BB659AD166387195ED`
  - `packages/firefox/manifest.json`: `41259231DC525B1969C0069EFC67AA6718060857C266224576DE3807E8FB1990`
  - `GovernanceHost.exe`: `D8B513A71045A76EDFAF6727AD2800ACC97E24B32E476C3B7B528ABEC0FFE3EE`
  - `GovernanceConsole.exe`: `E21D328B57B328BC35AE2A6AC0EB8B52188B681C7CC6DFDB550C63AEFF17F5DB`
- **Credentials, Pairing & State Preservation (100% Unchanged):**
  - `owner-token.dpapi.json`: `4B4A322AA767541DC32B4BBE17703A6FD6DE8653A27CB17264E95688BEF04DCF`
  - `worker-token.dpapi.json`: `B4A2CAC3140AF60B1AD6F1B8387558CC4E4FC767072763491B3A92DD6473CEE0`
  - `pet-token.dpapi.json`: `A4FA9B560E0BDF2F3B417E28165695717336706FDF9294BD143D8667D2860321`
  - `extension-token.dpapi.json`: `FFE04C1E587A424E05AB08DE14509C0CE5929FA4A42757FDD1D3F0C410CEAC45`
  - Legacy `GovernanceLauncher.exe`: `8D66D8E9673D917D697E4634898477A927A9B627ED01AAA2710849374E82AD04`
  - Edge (`oedbgdahjdbpahemcfnmjcleccdhlgpi`): `VERIFIED_OK`, `PAIRED_OFFLINE` (`paired: true`, `pairedAt: 2026-12-10T00:44:39.992Z`).
  - Opera GX (`dnpmkioefoecaoapmjfjhkebihlpeeen`): `VERIFIED_OK`, `UNPAIRED`.
  - `implementation/broker/state/`: preserved untouched.

---

## 5. Remaining Owner Interaction

1. Open **Governance Desktop** from the Desktop shortcut (`Governance.lnk`).
2. Go to **Browser Extensions → Opera GX** and click **Connect / Pair** (confirm Owner pairing).
3. Confirm both **Edge** and **Opera GX** show `PAIRED_CONNECTED` while idle and remain independent when one browser is closed.
