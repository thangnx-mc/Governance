# GOV-P2-4.7-C2-R1-C6-R2-R1 — Broker Seeding & Production State Reconciliation

**Status:** `PARTIAL — PENDING ARCHITECT REVIEW AND OWNER GUI ACCEPTANCE`  
**Baseline:** `19a47313169bdce40a2cb8620eb803c61ca281b1` (`origin/main`)  
**Scope:** Reconcile Architect Findings 1 and 2 against the committed source (`19a47313169bdce40a2cb8620eb803c61ca281b1`) and live production state, without modifying live Broker state or terminating Broker PID `33704`.

---

## 1. Finding 1 Reconciliation — Broker Core Seeding Implementation

1. **Committed vs. Deployed Parity:**
   - `git diff 19a47313169bdce40a2cb8620eb803c61ca281b1 -- implementation/desktop/packaging/install-desktop.ps1` is empty (`0` differences); `HEAD == origin/main`.
2. **Exact Seeding, Validation & Rollback Code in `implementation/desktop/packaging/install-desktop.ps1` (`19a47313169bdce40a2cb8620eb803c61ca281b1`):**
   - **Lines `515–536` (`if (-not $BrokerState.active) { ... } else { ... }`):** When `$BrokerState.active` is `$true`, the `else` branch iterates `$brokerFiles` and checks `if (-not (Test-Path -LiteralPath $liveBrokerFile))`. Only **absent** Broker files are added to `$promotionTargets`; any existing live Broker file is never added and never overwritten.
   - **Lines `541–555`:** Each seeded absent file is journaled in `.install-transaction.json` with `existedBefore = $false`, `originalSha256 = $null`, `backupPath = $null`.
   - **Lines `589–606`:** Step 4 promotes `$journal.entries` (including seeded Broker files).
   - **Lines `622–633`:** Step 5 executes `Assert-InstalledLayoutComplete -TargetDir $InstallDir` and per-entry SHA256 validation **after** seeding/promotion (and before Step 6 deferred staging and Step 7 commit).
   - **Lines `210–212` (`Invoke-TransactionRollback`):** On any failure, entries with `existedBefore = $false` are deleted (`Remove-Item -LiteralPath $targetPath -Force`), leaving zero untracked partial files.
   - **Single Lifecycle Owner Preserved:** `createBrokerSupervisor()` in `implementation/owner-console/src/broker-supervisor.js` remains the sole Broker lifecycle owner; the installer only seeds absent files on disk and stages `.pending-updates\broker\`.
3. **Additional Regression Proof (`implementation/desktop/test/installer.test.js`):**
   - Added Step `3a` inside test `C6-R2` proving that when `broker.js` is absent while a live Broker process holds `broker-mcp.js`, a layout validation failure (`-FaultInject MissingCoreAfterPromote`) keeps the live Broker alive, leaves `broker-mcp.js` untouched, and rolls back the seeded `broker.js` cleanly (`exists === false`, `.install-transaction.json` removed).
   - `node --test implementation/desktop/test/installer.test.js`: **4/4 passed, 0 failed, 0 skipped**.

---

## 2. Finding 2 Reconciliation — Live Broker PID 33704 & Restored State

1. **Live Broker Process Identity:**
   - `ProcessId`: `33704` (`ParentProcessId`: `3380`)
   - `ExecutablePath`: `C:\Program Files\nodejs\node.exe`
   - `CommandLine`: `"C:\Program Files\nodejs\node.exe" C:\Users\nguye\AppData\Local\Governance\Desktop\implementation\broker\src\broker.js`
   - `CreationDate`: `12/16/2026 7:53:15 AM` (`+07:00`, i.e. `2026-12-16T00:53:15Z`)
2. **Resolved State Directory (`implementation/broker/src/broker.js:145`):**
   - `const stateDir = options.stateDir || process.env.BROKER_STATE_DIR || path.resolve(__dirname, '..', 'state');`
   - For Broker PID `33704`, `__dirname` is `...\Desktop\implementation\broker\src`, so `stateDir` resolves to `C:\Users\nguye\AppData\Local\Governance\Desktop\implementation\broker\state`.
3. **Restored State Files & Exact Identity Match (Read-Only Verified):**
   - `.broker.lock` (`162 B`, `LastWrite=2026-12-16T00:53:15.3419291Z`, `SHA256=DBD2FADA82FE00E8771671B07D4F871017A24E3F1F3C228C86EDA33F013B2A8D`):
     `{ "lockVersion": 1, "pid": 33704, "hostId": "LEGION15IAH7", "startedAt": "2026-12-16T00:53:15.341Z", "ownerToken": "19e7a94bae691089fb034ccbc3a2d80c" }` — **matches live Broker PID `33704` and creation timestamp `00:53:15Z`**.
   - `policy.json` (`209 B`, `LastWrite=2026-12-16T00:55:25.9095608Z`, `SHA256=0E1A2701954B1A85E225F836F9BF9E7902A09C6CAFB1B67DD1AFE1C842506A8F`): `petEnabled: true`, `browserExtensionEnabled: true`.
   - `tasks.json` (`1113 B`, `LastWrite=2026-12-16T00:55:25.9115359Z`, `SHA256=1E08EB02D359EC0182A2542D53F6031378A7004661492A7D48DC8FCDDA98BEAE`): `lastCommittedSeq: 2`, `paused: false`.
   - `logs\broker.log` (`175 B`, `LastWrite=2026-12-16T00:55:25.9105362Z`, `SHA256=F95E994DF8D26086F5820FA32B2636CA37AD1FCF7EAC300B9DDE96783F93A3A7`).
4. **Absent-Only Restoration & No Stale-Lock Risk:**
   - Before recovery, `Desktop\implementation\broker\` contained `0` files and `0` directories (because pre-C6 `Move-Item` had moved Broker `33704`'s own `state\` files into `Desktop.backup-14888` at `08:29:07 AM`).
   - Recovery used `if (-not (Test-Path -LiteralPath $dst)) { Copy-Item ... }` — strictly absent-only, zero overwrites, byte-for-byte identical to `Desktop.backup-14888` (`MATCH=True`).
   - Because `.broker.lock` records the currently live `pid: 33704` (`00:53:15.341Z`) and `policy.json`/`tasks.json` are the exact state written by Broker `33704` at `00:55:25Z`, there is no stale lock or stale state mismatch.

---

## 3. Re-verified 27-File Installed Manifest & Preserved Invariants

Read-only verification confirmed `MISSING_COUNT=0` across all 27 files in `C:\Users\nguye\AppData\Local\Governance\Desktop`:

| Relative Path | SHA256 |
|---|---|
| `GovernanceHost.exe` | `3486C835134A5233AD3F6890436E701BE3B728FA297E4751819A94DE69A8348A` |
| `GovernanceHost.dll` | `872DE9C82D7E9D40CF9DBB8C4E613B779BB3737A154028596BB0BD96F4A4F48C` |
| `GovernanceHost.runtimeconfig.json` | `96BC2946DFF8790400D652EC7F8DE7BB043E954980D59470C112788B68A1FBD3` |
| `GovernanceHost.deps.json` | `C68500A59A60A9574833B168058BC1198C6CC9F2A50C80FE5DE796636FF12505` |
| `GovernanceConsole.exe` | `8920CC4E5B85422C147D1A875B4CC9A41AA1A3210EE54DF5C585FD8CA892EC4C` |
| `GovernanceConsole.dll` | `FB0BB0DABEFA24CC5D4D6F0EB68F3761D3D6C349EBD8D8F8C532D1AE809EB1FB` |
| `GovernanceConsole.runtimeconfig.json` | `96BC2946DFF8790400D652EC7F8DE7BB043E954980D59470C112788B68A1FBD3` |
| `GovernanceConsole.deps.json` | `E4291E480B833CCB4BECE3EA78A638EBD7AC4457957731EE9D92DA7991F824CF` |
| `Governance.Client.dll` | `4D0A6DE4DA88B3B1E51E408FA039E0A0B4ADF22C0CEE92A2F90D6B29083AFCFD` |
| `governance.ico` | `9EF3F66D17ABC655EDF34F38B2BA0A0AEF18DDCC76FB8259D54062AEF6AC9793` |
| `install-metadata.json` | `DE946F1A5A8D63C1EAD09C08F42B69D413895389179B04A117790508E0E54227` |
| `implementation\owner-console\src\server.js` | `B10A16205FB4788A2A7C74AD6BA19109DA3142DC6AF8D5AE78533A2A396860DB` |
| `implementation\owner-console\src\auth.js` | `0C0105AC9D2264C2DB07E911E1194C6DFD56FACC18CF2ACC7338D62C4C310833` |
| `implementation\owner-console\src\broker-supervisor.js` | `3CA75676923C8E62FB3172149E796B2B62FF9F5A315608C12DF0FB97BFAD31D4` |
| `implementation\owner-console\src\broker-client.js` | `23819099D0557359D23E9F8914DCB5E33CF5980A8DE2B5C7587D8D3EE9C1DF8F` |
| `implementation\owner-console\src\autostart-coordinator.js` | `50FB1EA1251E46F85E643ED7181200DCBDA0BF0F6222CC2C832B0723C2488EE4` |
| `implementation\owner-console\src\bridge-probes.js` | `9DC6B9E37E9C1907ECC3B6A8778CA1E6857DC5F96A61FEA68F594F00897CF003` |
| `implementation\owner-console\src\windows-inspect.js` | `C0E5677286AE9D0B2B90B75C3B65838994F776FB5FA38DAB27E5DE677A004BBA` |
| `implementation\owner-console\src\sanitize.js` | `C33035E878EAA86CBFF920F455E8F1B17203557D5DA3B922450BEAF70938BB0C` |
| `implementation\extension-host\src\dpapi.js` | `A09FC884EB3828D932F81CA833FA2531FC68A984CE2925BEDAAC780627A16BFB` |
| `implementation\extension-host\src\browser-pairing.js` | `6EECA6EB9D86AAC467B37DFB9FA9FF0971B50A1AA9FA626FD83D2FBCE816B424` |
| `implementation\extension-host\src\host.js` | `45C1AC7887919961B564C4D9DFF9BA212F379C3B96425CE970514115499E6843` |
| `implementation\broker\src\broker.js` | `2393D05E5832070D6B734BBD9EDB6AA3230A6EF8DA97310ED52988FD02C45B34` |
| `implementation\broker\src\broker-mcp.js` | `DD459A0EEE088FB44167AA8F6E2402E0B9CEFF8721C468D4751C866C983E4514` |
| `implementation\broker\src\store.js` | `91337FF3F088EAF5C21002A09CB97BC269606EE2A46521D988A56DC835267AF5` |
| `implementation\broker\src\webhook.js` | `6C80EE287DD160263723DBD85E3F268FD5663249169F2A928549AADD82BD82F8` |
| `implementation\browser-extension\packages\chromium\manifest.json` | `D732F1203777E45A2573125473DAA15FCCA4A5E111F304BB659AD166387195ED` |

- **Preserved Invariants:** Broker PID `33704` alive (`12/16/2026 07:53:15`); all 4 DPAPI credentials (`owner`, `worker`, `pet`, `extension`) and `GovernanceLauncher.exe` unchanged; Edge (`VERIFIED_OK`, paired) and Opera GX (`VERIFIED_OK`, `UNPAIRED`) unchanged.
- **Interactive GUI Limitation:** Interactive WPF GUI verification in the Owner's Windows desktop session remains **unverified** from the agent shell (job-object lifetime terminates launched child processes when `run_command` exits) and requires Owner confirmation.
