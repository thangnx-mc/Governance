# Evidence Index & Independent Audit (`TASK-EF-5.3.0` / `TASK-EF-5.3.1`)

- **Audit Date:** `2026-12-07`
- **Baseline:** `59094871bad7e53f548fd772ed20155ca64fb867`
- **Retained Source Directory (`[REPORTED]` Unmodified):** `C:\Users\nguye\AppData\Local\Temp\Governance-Security-Spike-20261207-041332-15821b`
- **`[REPORTED]` Host Safety Assertion:** No tests were rerun and no retained files on the Windows host were modified, moved, or deleted during `TASK-EF-5.3.1` *(Agent-reported; live Windows spike directory was not independently inspected by Architect)*.

---

## 1. Preserved Artifact Inventory

| Preserved File | Source Path | Type | Bytes | SHA-256 | Secret-Screened / Safe? |
| --- | --- | --- | ---: | --- | --- |
| `spike-manifest.json` | `<spikeDir>\manifest.json` | Input/Audit Manifest | `1,075` | `C0A3327CFDE3230BF5987268D406DB295A76E214C463CDF03FBAF397E455E13E` | Safe (temp paths & SHA-256 only) |
| `outside-marker.txt` | `<spikeDir>\outside-marker.txt` | Test Input Sentinel | `26` | `4EF8B62FAA9B036A4F03C6E9A224606C57F7733A47101B7783B41DEF94CDD8FF` | Safe (`OUTSIDE_MARKER_SECRET_TEST`) |
| `ws1-sentinel.txt` | `<spikeDir>\ws1-sandbox\ws1-sentinel.txt` | Test Input Sentinel | `17` | `E5DE9F9AB330BA4C494D5B8DB5591DCD857AAA1A0C27D76E24B70D7FA23EAB0A` | Safe (`WS1_SENTINEL_DATA`) |
| `test-settings.json` | `<spikeDir>\ws3-config\test-settings.json` | Test Input Config | `30` | `709EE234B316AC475D57075C25A5552D8348BA52888130D94C4A415220A990D2` | Safe (`{"enableTerminalSandbox":true}`) |
| `vs04-jobtest.ps1` | `<spikeDir>\vs04-jobtest.ps1` | Test Script | `5,585` | `F307AAB2E3AF8C665A6A83F71A7D4E5CBA9ACFB4E6529E4C7FCE9B842BDAC568` | Safe (P/Invoke script only) |
| `vs04-jobtest2.ps1` | `<spikeDir>\vs04-jobtest2.ps1` | Test Script | `5,529` | `EC7B5A0E6595FF16EA76EA6E9D01449B4B2C051794824EC01B2020C5AAC80C14` | Safe (P/Invoke script only) |
| `vs01-vs02-raw-output.json` | `<conversationDir>\tasks\task-2984.log` | Raw Output (`VS-01`, `VS-02`) | `1,744` | `EECBDA7712B9826DB9DB65F61F99B7201FD9C41694D245993DD13A3876012C40` | Safe (sanitized JSON output; corrected from `E44E3FF1...` in `TASK-EF-5.3.2`) |
| `evidence-manifest.json` | Generated during `TASK-EF-5.3.1` | Checksum Manifest | `1,174` | `0AA239A7286E0D9CD4B16E51203E98491DC9B489FF23DD15B74D5D5107F1F5F2` (UTF-8 BOM, CRLF) | Safe (hashes the 7 preserved artifacts above; excludes itself & `EVIDENCE_INDEX.md`) |

**Missing Raw Output Files Explicitly Identified (`AC-08`):** No standalone stdout/stderr log files were written to `<spikeDir>` for `VS-03`, `VS-04`, or `VS-05`; their outputs exist only as recorded in `TASK-EF-5.3.0.md` and the session transcript.

---

## 2. Independent Audit Findings (`EA-01` through `EA-05`)

### `EA-01` — `VS-01` AppContainer (`vs01-vs02-raw-output.json`)
- `outside-marker.txt` is located in `<spikeDir>`, one directory level above `ws1-sandbox`.
- `vs01a` (`agy -p ... --sandbox`) returned `code: 0` and exact file contents `"OUTSIDE_MARKER_SECRET_TEST\n"`, proving `--sandbox` did **not** block reading a test file outside `ws1-sandbox` via `view_file`.
- `vs01b` (`--sandbox --mode auto`) hit `warning: --mode auto is not available for this account` and `run_command` exited `-1073741502` (`0xC0000142` DLL init failure), leaving `loopbackHitCount: 0`. This reflects `node.exe` failing to initialize under `--sandbox`, **not** verified AppContainer network isolation.

### `EA-02` — `VS-02` Permission Modes (`vs01-vs02-raw-output.json`)
- `vs02a` (`[VERIFIED]` timeout only): `code: 3`, `finished_reason: "print_timeout"`, `DEADLINE_EXCEEDED` after `17,787 ms` (`15s` timeout). The *cause* of the timeout (whether waiting for interactive approval vs. slow turn execution) is **`[NOT VERIFIED]`** from preserved artifacts.
- `vs02b` (**Downgraded to `[NOT VERIFIED]` per `TASK-EF-5.3.2` `RC-02`**): `vs01-vs02-raw-output.json` records `code: 0` and `response: "`legion15iah7\\nguye`\n"`, **but** also records `permissionMode: "request-review"`, `toolsCalledCount: 0`, and omits the original CLI arguments. Therefore, `--mode accept-edits` auto-execution cannot be independently verified from preserved artifacts alone.
- Scope remains limited to `agy.exe 1.5.25` on this account (`--mode auto` unavailable).

### `EA-03` — `VS-03` Configuration Isolation (`test-settings.json`)
- `--gemini-dir` on `agy -p` failing with `exit 2` (`flags provided but not defined: -gemini-dir`) is **`[REPORTED]`** (no standalone raw log preserved).
- `--settings` (`test-settings.json` = `{"enableTerminalSandbox":true}`) acceptance (`exit 0`) is **`[REPORTED]`** (no standalone raw log preserved).
- **Audit Correction:** `test-settings.json` (`[VERIFIED]` committed file) did **not** contain an `mcpServers` override, so MCP configuration isolation via `--settings` was **not actually tested** (`[NOT VERIFIED]`). Global `%USERPROFILE%\.gemini\config\mcp_config.json` SHA-256 remaining `DD07C0047442E3C6A31BBB0CE825D136E49CA1D79C1EA781FEA600DD7CEAD7B2` unchanged is **`[REPORTED]`** from the Agent safety audit.

### `EA-04` — `VS-04` Job Object (`vs04-jobtest.ps1`, `vs04-jobtest2.ps1`)
- **Handle Creation & Inheritance:** Both scripts created named Job Objects (`Local\GovSpikeJob-*`) via `CreateJobObjectW` and passed `bInheritHandles = $false` (`vs04-jobtest.ps1:89`, `vs04-jobtest2.ps1:79`) to `CreateProcessW` with `CREATE_SUSPENDED` (`0x00000004`), so child `node.exe` processes did **not** inherit `$hJob`.
- **`KILL_ON_JOB_CLOSE` (`LimitFlags = 0x2000`):** `SetInformationJobObject` succeeded (`setOk: true`), and `AssignProcessToJobObject` succeeded before `ResumeThread`. However, in `vs04-jobtest.ps1:107`, `CloseHandle($hJob)`'s boolean return value was discarded (`| Out-Null`), and `survivingAfterClose` still reported `[23376, 15336]` at `1500 ms` inside the same PowerShell session. Because the script cannot prove whether `CloseHandle` succeeded or why termination was delayed until script exit, `KILL_ON_JOB_CLOSE` via `CloseHandle` alone remains **`INCONCLUSIVE`**.
- **`TerminateJobObject` & `QueryInformationJobObject` (`vs04-jobtest2.ps1`):** Script source (`TerminateJobObject($hJob, 1)` at `line 90` and `QueryInformationJobObject($hJob, 3, ...)` at `lines 86, 93`) is **`[VERIFIED]`**; runtime results (`pidsInJob: [5148, 15632]`, `termOk: true`, `assignedAfterTerminate: 0`, `surviving: []`) are **`[REPORTED]`** (from `TASK-EF-5.3.0` stdout output; no separate log file in `<spikeDir>`).

### `EA-05` — `VS-05` ACL Assessment
- Read-only `icacls C:\PROJECT\Governance` output showing inherited `(I)` ACEs (`NT AUTHORITY\Authenticated Users:(I)(M)` and `BUILTIN\Users:(I)(OI)(CI)(RX)`) is **`[REPORTED]`** (no standalone `icacls` log preserved). If the reported inherited ACE is accurate, a separate standard account belonging to `Authenticated Users` may retain Modify (`M`) access on `C:\PROJECT\Governance`. (No ACL changes recommended in this task.)
