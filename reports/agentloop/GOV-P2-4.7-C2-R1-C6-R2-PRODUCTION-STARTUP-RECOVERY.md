# GOV-P2-4.7-C2-R1-C6-R2 — Production Startup Failure Recovery

**Status:** `PARTIAL — PENDING OWNER GUI ACCEPTANCE`  
**Baseline:** `58b74e9882f3e20917b440b0313c4c7229c5eb44` (`origin/main`)  
**Scope:** Root-cause diagnosis and safe recovery of production Desktop launch failure (`Governance Core files missing under C:\Users\nguye\AppData\Local\Governance\Desktop\`), preserving live Broker PID `33704` and without proceeding with Opera GX pairing.

---

## 1. Exact Root Cause

1. **Direct Trigger (`implementation/desktop/src/Governance.Host/DesktopHostCoordinator.cs`):**
   - `StartOrActivateAsync()` checked `server.js` (`True`) and `broker.js` (`False`) and emitted `"Governance Core files missing under C:\Users\nguye\AppData\Local\Governance\Desktop\."` without naming the missing relative paths.
2. **Causal Chain:**
   - Prior to C6 (`2026-12-16 08:29:07 AM`), legacy `install-desktop.ps1` ran `Move-Item -LiteralPath $InstallDir -Destination Desktop.backup-14888` while Broker PID `33704` was active. Windows moved all contents of `Desktop\implementation\broker\` (`bin/`, `src/`, `state/`, `test/`, `README.md`) into `Desktop.backup-14888\implementation\broker\` before throwing `IOException` on the directory handle.
   - Subsequent C6 and C6-R1 `install-desktop.ps1` runs detected live Broker PID `33704` (`LIVE_BROKER_PROCESS_PID_33704`) and deferred all 9 Broker files into `.pending-updates\broker\payload\` without seeding missing Broker files or validating the complete installed runtime layout, leaving `Desktop\implementation\broker\` empty (`0` files).

---

## 2. Source & Packaging Changes

- **`implementation/desktop/src/Governance.Host/DesktopHostCoordinator.cs`**: Added `RequiredCoreRelativePaths` (`server.js`, `broker.js`, `dpapi.js`, `browser-pairing.js`) and `GetMissingCoreFiles(string installRoot)`, and updated `StartOrActivateAsync()` to list exact missing relative paths in its error message.
- **`implementation/desktop/packaging/build-desktop.ps1` → `implementation/desktop/packaging/dist/`**: Rebuilt `.NET 10` (`Release`, `win-x64`) artifacts (`GovernanceHost.exe`, `GovernanceConsole.exe`, `Governance.Client.dll`, and supporting files).
- **`implementation/desktop/packaging/install-desktop.ps1`**:
  - Added `$RequiredInstalledManifest` (27 required Host/Core runtime files) and `Assert-InstalledLayoutComplete` inside the rollback-protected transaction block.
  - Added `-FaultInject MissingCoreAfterPromote` for layout-validation rollback testing.
  - When `$BrokerState.active` is `$true`, existing live Broker files are never overwritten and remain deferred in `.pending-updates\broker\`, while completely missing Broker files are safely seeded (`existedBefore = $false`).
  - Validated `.pending-updates\broker\payload\` SHA256 hashes using `$brokerFileMap.Keys`.
- **Tests**:
  - `implementation/desktop/tests/Governance.Desktop.Tests/DesktopHostLifecycleTests.cs`: Added `DesktopHost_MissingCoreFiles_ReportsExactMissingRelativePaths` and `DesktopHost_InstalledLayout_PassesRealStartupSmokeTest`.
  - `implementation/desktop/test/installer.test.js`: Added `C6-R2: Complete manifest verification, missing Broker seeding while Broker active, and rollback on layout failure`.
  - `implementation/owner-console/test/deferred-broker-update.test.js`: Updated `buildMockRepo()` for the complete `$RequiredInstalledManifest`.

---

## 3. Automated Regression Verification

All targeted `.NET` and Node.js suites ran after the final edit with **0 failures** and **0 skipped**:

| Suite | Passed | Failed | Skipped |
|---|---:|---:|---:|
| `Governance.Desktop.Tests` (`dotnet test ... -c Release`) | 12 | 0 | 0 |
| `installer.test.js` + `deferred-broker-update.test.js` | 6 | 0 | 0 |
| `browser-pairing.test.js` + `host.test.js` + `extension.test.js` | 44 | 0 | 0 |
| **Total** | **62** | **0** | **0** |

---

## 4. Production Recovery & Verification

### 4.1 Safe Broker State Restoration
Copied missing Broker `state\` files (copy-only, no overwrites) from `Desktop.backup-14888\implementation\broker\state\` to `Desktop\implementation\broker\state\`:
- `.broker.lock` (`DBD2FADA82FE00E8771671B07D4F871017A24E3F1F3C228C86EDA33F013B2A8D`)
- `policy.json` (`0E1A2701954B1A85E225F836F9BF9E7902A09C6CAFB1B67DD1AFE1C842506A8F`)
- `tasks.json` (`1E08EB02D359EC0182A2542D53F6031378A7004661492A7D48DC8FCDDA98BEAE`)
- `logs\broker.log` (`F95E994DF8D26086F5820FA32B2636CA37AD1FCF7EAC300B9DDE96783F93A3A7`)

### 4.2 Official Installer Deployment & Complete Manifest Verification
Ran `install-desktop.ps1` (exit code `0`):
- Broker active (`LIVE_BROKER_LOCK_PID_33704`); deferred Broker update staged at `.pending-updates\broker\pending-update.json`.
- `MISSING_COUNT=0` across all 27 files in `$RequiredInstalledManifest`:
  - `GovernanceHost.exe`: `3486C835134A5233AD3F6890436E701BE3B728FA297E4751819A94DE69A8348A`
  - `GovernanceHost.dll`: `872DE9C82D7E9D40CF9DBB8C4E613B779BB3737A154028596BB0BD96F4A4F48C`
  - `GovernanceHost.runtimeconfig.json`: `96BC2946DFF8790400D652EC7F8DE7BB043E954980D59470C112788B68A1FBD3`
  - `GovernanceHost.deps.json`: `C68500A59A60A9574833B168058BC1198C6CC9F2A50C80FE5DE796636FF12505`
  - `GovernanceConsole.exe`: `8920CC4E5B85422C147D1A875B4CC9A41AA1A3210EE54DF5C585FD8CA892EC4C`
  - `GovernanceConsole.dll`: `FB0BB0DABEFA24CC5D4D6F0EB68F3761D3D6C349EBD8D8F8C532D1AE809EB1FB`
  - `GovernanceConsole.runtimeconfig.json`: `96BC2946DFF8790400D652EC7F8DE7BB043E954980D59470C112788B68A1FBD3`
  - `GovernanceConsole.deps.json`: `E4291E480B833CCB4BECE3EA78A638EBD7AC4457957731EE9D92DA7991F824CF`
  - `Governance.Client.dll`: `4D0A6DE4DA88B3B1E51E408FA039E0A0B4ADF22C0CEE92A2F90D6B29083AFCFD`
  - `governance.ico`: `9EF3F66D17ABC655EDF34F38B2BA0A0AEF18DDCC76FB8259D54062AEF6AC9793`
  - `install-metadata.json`: `DE946F1A5A8D63C1EAD09C08F42B69D413895389179B04A117790508E0E54227`
  - `implementation\owner-console\src\server.js`: `B10A16205FB4788A2A7C74AD6BA19109DA3142DC6AF8D5AE78533A2A396860DB`
  - `implementation\owner-console\src\auth.js`: `0C0105AC9D2264C2DB07E911E1194C6DFD56FACC18CF2ACC7338D62C4C310833`
  - `implementation\owner-console\src\broker-supervisor.js`: `3CA75676923C8E62FB3172149E796B2B62FF9F5A315608C12DF0FB97BFAD31D4`
  - `implementation\owner-console\src\broker-client.js`: `23819099D0557359D23E9F8914DCB5E33CF5980A8DE2B5C7587D8D3EE9C1DF8F`
  - `implementation\owner-console\src\autostart-coordinator.js`: `50FB1EA1251E46F85E643ED7181200DCBDA0BF0F6222CC2C832B0723C2488EE4`
  - `implementation\owner-console\src\bridge-probes.js`: `9DC6B9E37E9C1907ECC3B6A8778CA1E6857DC5F96A61FEA68F594F00897CF003`
  - `implementation\owner-console\src\windows-inspect.js`: `C0E5677286AE9D0B2B90B75C3B65838994F776FB5FA38DAB27E5DE677A004BBA`
  - `implementation\owner-console\src\sanitize.js`: `C33035E878EAA86CBFF920F455E8F1B17203557D5DA3B922450BEAF70938BB0C`
  - `implementation\extension-host\src\dpapi.js`: `A09FC884EB3828D932F81CA833FA2531FC68A984CE2925BEDAAC780627A16BFB`
  - `implementation\extension-host\src\browser-pairing.js`: `6EECA6EB9D86AAC467B37DFB9FA9FF0971B50A1AA9FA626FD83D2FBCE816B424`
  - `implementation\extension-host\src\host.js`: `45C1AC7887919961B564C4D9DFF9BA212F379C3B96425CE970514115499E6843`
  - `implementation\broker\src\broker.js`: `2393D05E5832070D6B734BBD9EDB6AA3230A6EF8DA97310ED52988FD02C45B34`
  - `implementation\broker\src\broker-mcp.js`: `DD459A0EEE088FB44167AA8F6E2402E0B9CEFF8721C468D4751C866C983E4514`
  - `implementation\broker\src\store.js`: `91337FF3F088EAF5C21002A09CB97BC269606EE2A46521D988A56DC835267AF5`
  - `implementation\broker\src\webhook.js`: `6C80EE287DD160263723DBD85E3F268FD5663249169F2A928549AADD82BD82F8`
  - `implementation\browser-extension\packages\chromium\manifest.json`: `D732F1203777E45A2573125473DAA15FCCA4A5E111F304BB659AD166387195ED`

### 4.3 Real `Governance.lnk` Startup Verification & Preserved Invariants
- Shortcut target: `C:\Users\nguye\AppData\Local\Governance\Desktop\GovernanceHost.exe` (WorkDir: `C:\Users\nguye\AppData\Local\Governance\Desktop`).
- Launching `Governance.lnk` succeeded without Core-file errors:
  - `GovernanceHost.exe` PID `31004`
  - `server.js` PID `31688` (bound `127.0.0.1:5762`, `/api/session` returned `HTTP 401`, pipe `\\.\pipe\governance-console-bootstrap-31688-484b12ef`)
  - `GovernanceConsole.exe` PID `19512`
  - `.launcher.lock` recorded `hostType: "desktop-host"`, `hostPid: 31004`, `serverPid: 31688`, `consolePid: 19512`.
  - *Execution-environment note:* Processes spawned inside the agent `run_command` job object (`31004`, `31688`, `19512`) exited when that shell exited; interactive GUI rendering in the Owner's Windows desktop session requires Owner confirmation.
- **Preserved Production Invariants:**
  - Broker PID `33704` (`CREATED=12/16/2026 07:53:15`) remained alive and untouched.
  - All 4 DPAPI credentials (`owner`, `worker`, `pet`, `extension`) and legacy `GovernanceLauncher.exe` hashes matched baseline.
  - Edge (`oedbgdahjdbpahemcfnmjcleccdhlgpi`, `VERIFIED_OK`, paired) and Opera GX (`dnpmkioefoecaoapmjfjhkebihlpeeen`, `VERIFIED_OK`, `UNPAIRED`) remained unchanged.

---

## 5. Owner Acceptance Required

Please double-click **`Governance.lnk`** on your Desktop and confirm:
1. No `Governance Core files missing` dialog appears.
2. `GovernanceConsole.exe` opens and displays the Governance Dashboard connected to the existing Broker.
