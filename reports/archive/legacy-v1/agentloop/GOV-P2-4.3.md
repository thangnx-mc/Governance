# GOV-P2-4.3 — MCP & Extension Bridge Readiness Probes

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW`  
**Baseline:** `be7ed72ef7f0d0ef01fcb5d3ee207f39254d3ac0`  
**Scope:** Bounded, read-only `stdio` readiness probes for `broker-mcp.js` (`worker` DPAPI) and `host.js` (`pet` DPAPI), coordinator integration, `manualStopFlags.mcp`/`.extension` session pause/resume, and `/api/mcp/*` + `/api/extension/*` authenticated endpoints (no Dashboard component cards or `Quit Governance`).

---

## 1. Architecture & Ownership Boundaries

- **MCP Bridge (`broker-mcp.js`):**
  - Probe process is short-lived and Governance-owned (`probeOwnership: GOVERNANCE_SHORT_LIVED_STDIO`), authenticating to Broker via DPAPI `worker` credential (`BROKER_API_TOKEN`) inside an isolated child environment (`SystemRoot`, `ComSpec`, `PATH`, `BROKER_PORT`, `BROKER_API_TOKEN`).
  - Antigravity Desktop MCP client lifecycle remains strictly **`EXTERNAL_CLIENT_MANAGED`** (`externalClientConnected: null`); a `READY` probe verifies `broker-mcp.js` + `worker` DPAPI + Broker connectivity only.
- **Extension Bridge (`host.js`):**
  - Probe process is short-lived and Governance-owned (`probeOwnership: GOVERNANCE_SHORT_LIVED_STDIO`), authenticating to Broker via DPAPI `pet` credential (`LOCALAPPDATA` pointing to the isolated/configured credential store).
  - Edge Extension lifecycle remains strictly **`BROWSER_MANAGED`** (`extensionConnected: null`); a `READY` probe verifies Edge HKCU Native Messaging registration/manifest/Extension ID + `host.js` + `pet` DPAPI + Broker health only.
- **Fail-Closed Broker Gate:** Both probes abort fail-closed (`DEGRADED`, `BROKER_UNAVAILABLE`) when Broker is not `RUNNING_SUPERVISED` / `ATTACHED_EXTERNAL` with `health.ok === true`.

---

## 2. Actual Protocol Traces & Implementation Details

### 2.1 MCP `stdio` Probe (`implementation/owner-console/src/bridge-probes.js`)
1. Validates `worker` DPAPI credential (`inspectRoleCredential('worker', ...)` + `readAndDecryptRoleFile('worker', ...)`).
2. Spawns `node implementation/broker/src/broker-mcp.js` (`windowsHide: true`, bounded `64KB` capture, `5000ms` timeout).
3. Sends newline-delimited JSON-RPC 2.0:
   - `initialize` (`protocolVersion: '2025-06-18'`) -> verifies `result.serverInfo.name === 'broker-mcp'`.
   - `notifications/initialized`.
   - `tools/list` -> verifies `broker_task_state` is listed.
   - `tools/call` (`{ name: 'broker_task_state', arguments: {} }`) -> verifies `!error && result.isError !== true`.
4. Closes `stdin` and deterministically cleans up the probe child (`cleanupProbeChild()`).

### 2.2 Extension Host `stdio` Probe (`implementation/owner-console/src/bridge-probes.js`)
1. Inspects Edge HKCU Native Messaging via `inspectEdgeNativeMessaging()` (`UNKNOWN` -> `UNKNOWN`, non-`REGISTERED_VALID` -> `DEGRADED`).
2. Validates `pet` DPAPI credential (`inspectRoleCredential('pet', ...)` + `readAndDecryptRoleFile('pet', ...)`).
3. Spawns `node implementation/extension-host/src/host.js` (`windowsHide: true`, bounded `64KB` capture, `5000ms` timeout).
4. Sends 4-byte uint32 LE length-prefixed JSON frame `{ id: 1, op: 'health' }` via `encodeMessage()` and decodes stdout via `createFrameDecoder()`, verifying `id === 1 && ok === true && op === 'health' && data.ok === true`.
5. Closes `stdin` and deterministically cleans up the probe child.

### 2.3 Coordinator & APIs (`autostart-coordinator.js`, `server.js`)
- States: `STOPPED`, `PROBING`, `READY`, `DEGRADED`, `ERROR`, plus `UNKNOWN` (Extension registry unreadable).
- Single-flight deduplication (`mcpProbeInFlight`, `extensionProbeInFlight`) and epoch-guarded session pause flags (`manualStopFlags.mcp`, `manualStopFlags.extension`).
- Authenticated endpoints:
  - `GET /api/mcp/status`, `POST /api/mcp/probe` (clears `manualStopFlags.mcp`), `POST /api/mcp/stop` (`confirm: true`, pauses monitoring).
  - `GET /api/extension/status`, `POST /api/extension/probe` (clears `manualStopFlags.extension`), `POST /api/extension/stop` (`confirm: true`, pauses monitoring).

---

## 3. Source Changes

- `implementation/owner-console/src/bridge-probes.js` (new)
- `implementation/owner-console/src/autostart-coordinator.js` (extended with MCP/Extension probe orchestration & pause flags)
- `implementation/owner-console/src/server.js` (wired `createBridgeProbes` + `/api/mcp/*` & `/api/extension/*`)
- `implementation/owner-console/src/windows-inspect.js` (fail-closed `terminateProcessByPid` post-check on transient grandchild exit 128)
- `implementation/owner-console/test/probes.test.js` (new)
- `implementation/owner-console/test/autostart.test.js` (updated initial `STOPPED` & `bridgeProbes: null` isolation for P2-4.2 mock server)
- `docs/ROADMAP.md`, `docs/PROJECT_CONTEXT.md`, `reports/agentloop/GOV-P2-4.3.md`

---

## 4. Requirements-to-Evidence Matrix & Test Results

- `node --test --test-concurrency=1 C:\PROJECT\Governance\implementation\owner-console\test\probes.test.js C:\PROJECT\Governance\implementation\owner-console\test\autostart.test.js C:\PROJECT\Governance\implementation\owner-console\test\owner-console.test.js C:\PROJECT\Governance\implementation\owner-console\test\launcher.test.js`
  - **Result:** Exit `0` — **26/26 PASS** (`0` fail, `0` skipped, including `GOV-P2-4.3-C1-R1`, `GOV-P2-4.3-C1-R2`, and `GOV-P2-4.3-WIN`).
- `node --test --test-concurrency=1 C:\PROJECT\Governance\implementation\owner-console\test\lifecycle.test.js C:\PROJECT\Governance\implementation\edge-host\test\host.test.js C:\PROJECT\Governance\implementation\edge-extension\test\extension.test.js C:\PROJECT\Governance\implementation\broker\test\ef51.test.js C:\PROJECT\Governance\implementation\broker\test\phase1.test.js`
  - **Result:** `13/13 PASS` (`0` fail, `0` skipped, `31/31` P1/EF assertions; unchanged files).

### Windows Runtime Evidence (`GOV-P2-4.3-WIN`)
- Isolated temp `stateDir` and `Governance/credentials` with real DPAPI `owner`/`worker`/`pet` credentials and real `broker.js`:
  - `broker` reached `RUNNING_SUPERVISED`.
  - `mcp` probe spawned real `broker-mcp.js`, ran `initialize` + `tools/list` + `broker_task_state` -> `READY` (`healthVerified: true`, `externalClientConnected: null`).
  - `extension` probe spawned real `host.js`, ran framed `{ id: 1, op: 'health' }` -> `READY` (`healthVerified: true`, `extensionConnected: null`).
  - Response bodies verified free of `owner`, `worker`, and `pet` tokens; Broker stopped cleanly (`NOT_FOUND`).

---

## 5. Production Safety & Known Limitations

- `%LOCALAPPDATA%\Governance\credentials\pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`), `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge`, Edge profile, Antigravity MCP config, and port `5762` remain untouched.
- **Deferred to `GOV-P2-4.4`:** Dashboard component cards consuming `/api/lifecycle/components` and explicit `Quit Governance`.

---

## 6. GOV-P2-4.3-C1 Corrective Summary (Baseline `032549aaecc64bc390ae5309daa7bef439dddadd`)

- **Original Finding:** `cleanupProbeChild()` in `implementation/owner-console/src/bridge-probes.js` previously invoked `terminateProcessByPid(child.pid)` without independently verifying live process identity at `child.pid`, creating a PID-reuse risk and using `/T` process-tree termination.
- **Process Identity Verification Contract (`verifyProbeProcessIdentity`):**
  - Immediately after spawning either `broker-mcp.js` or `host.js`, `bridge-probes.js` records `{ pid, expectedExecutablePath, expectedScriptPath, expectedOwnerSid, spawnedAtMs, initialCreationDate }`.
  - Before any OS-level termination, `cleanupProbeChild()` skips termination if `child.exitCode !== null || child.signalCode !== null` (`EXITED_NATURALLY`), and otherwise delegates to handle-bound verification and termination (see Sections 7 & 8), draining `stdout`/`stderr` with a bounded timeout (`drainChildStreams`).
- **Explicit Cleanup Failure Semantics:**
  - `PROCESS_HANDLE_OPEN_FAILED` (`status: 'HANDLE_OPEN_FAILED'`): `OpenProcess` could not open a handle (non-87 error) -> no PID-only fallback.
  - `PROCESS_INSPECTION_FAILED` (`status: 'UNVERIFIED'`): handle query failed -> no PID-only termination.
  - `PROCESS_IDENTITY_UNVERIFIED` (`status: 'IDENTITY_UNVERIFIED'`): original `initialCreationDate` anchor or live `creationDate` missing/invalid -> fail closed, no termination.
  - `PROCESS_IDENTITY_MISMATCH` (`status: 'IDENTITY_MISMATCH'`): PID, executable, script, SID, or creation time mismatched -> no termination.
  - `PROBE_TERMINATE_FAILED` (`status: 'TERMINATE_FAILED'`): `TerminateProcess(hProc, 1)` failed.
  - `PROBE_CLEANUP_TIMEOUT` (`status: 'CLEANUP_TIMEOUT'`): `WaitForSingleObject(hProc, cleanupTimeoutMs)` timed out.
  - When a probe otherwise succeeded but cleanup failed closed, `bridge-probes.js` returns `ok: false` with the cleanup error code.
- **Regression Tests (`GOV-P2-4.3-C1-R1` in `probes.test.js`):**
  - Verified exact-identity cleanup (`TERMINATED_VERIFIED`, `termCalls === 1`), mismatched executable (`termCalls === 0`), mismatched creation time (`termCalls === 0`), `INSPECTION_FAILED` (`termCalls === 0`), natural pre-cleanup exit (`EXITED_NATURALLY`, `termCalls === 0`), cleanup timeout (`PROBE_CLEANUP_TIMEOUT`), and timeout-path identity-mismatch refusal (`termCalls === 0`).

---

## 7. GOV-P2-4.3-C1-R1 Corrective Summary (Baseline `750a7ba43a1a6d4aaef5e402f896a73e55125737`)

- **Remaining TOCTOU Finding:** In `C1`, `cleanupProbeChild()` inspected process identity via `inspectProcessFn(pid)` and then spawned `taskkill.exe /PID <pid> /F`. A PID exit + reassignment between inspection and `taskkill.exe` could still target a reused PID.
- **Process-Handle Verification & Termination Contract (`defaultHandleVerifyAndTerminateWindows` & `openProcessHandleFn`):**
  1. Opens ONE Win32 process handle via `OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, false, pid)` (`0x00101001`) and retains `hProc` until `CloseHandle(hProc)` in `finally`.
  2. Queries ALL identity fields **through that retained `hProc` handle** (zero separate PID lookup): `GetProcessId(hProc)`, `QueryFullProcessImageNameW(hProc)`, `OpenProcessToken(hProc)` + `GetTokenInformation(TokenUser)`, `GetProcessTimes(hProc)`, and `NtQueryInformationProcess(hProc, ProcessCommandLineInformation = 60)`.
  3. Verifies PID, canonical executable path, script command line, owner SID, and creation time (`±5ms` initial rounding + `±10s` spawn window) before calling `TerminateProcess(hProc, 1)`.
  4. Terminates through that same `hProc` handle, waits for exit via `WaitForSingleObject(hProc, cleanupTimeoutMs)`, and closes `hProc` in `finally`.
  5. Fail-closed: handle-open failure (`PROCESS_HANDLE_OPEN_FAILED`), handle-query failure (`PROCESS_INSPECTION_FAILED`), or mismatch (`PROCESS_IDENTITY_MISMATCH`) never falls back to `taskkill /PID`, `taskkill /T`, or PID-only `child.kill()`.
- **Regression Coverage & Runtime Evidence:**
  - `GOV-P2-4.3-C1-R1` in `probes.test.js` covers all 10 handle-bound/TOCTOU cases (`openProcessHandleFn` exact match + handle `close()`, PID reuse between initial inspection and handle query, exe/cmd/SID/creation-time mismatches, handle open/query failures, `PROBE_CLEANUP_TIMEOUT`, natural exit, and both MCP + Host probe timeout paths).
  - Real Windows timeout cleanup (`hang-mcp.js` and `hang-host.js` in `GOV-P2-4.3`) exercised `defaultHandleVerifyAndTerminateWindows` end-to-end and verified `NOT_FOUND`.
- **Remaining Limitations:** Handle-bound Windows cleanup spawns `powershell.exe` with `Add-Type` P/Invoke only when a probe fails to exit naturally (normal probes exit naturally on `stdin.end()`).

---

## 8. GOV-P2-4.3-C1-R2 Corrective Summary (Baseline `a03cff642e3f034b234d3fd2754c723c47393d32`)

- **Finding:** `captureInitialIdentity()` could fail silently and leave `identityRecord.initialCreationDate === null`, allowing `defaultHandleVerifyAndTerminateWindows()` and `verifyProbeProcessIdentity()` to fall back to the `±10s` spawn window alone.
- **Final Process-Instance Identity Contract:**
  - `initialCreationDate` is now a **mandatory** original process instance anchor in both `verifyProbeProcessIdentity()` and `defaultHandleVerifyAndTerminateWindows()`.
  - *(Superseded in C1-R3)* Previously, `captureInitialIdentity()` queried `inspectProcessFn(pid)` post-spawn before recording `identityRecord.initialCreationDate`. In `C1-R3`, post-spawn PID lookup was removed entirely and replaced by a spawn-bound Win32 `CreateProcessW` anchor (`spawnWithWin32Anchor()`).
  - If `initialCreationDate` is missing, null, empty, or unparseable, cleanup fails closed immediately with `PROCESS_IDENTITY_UNVERIFIED` and never calls `TerminateProcess` or any PID-only fallback.
  - When present, the retained-handle `GetProcessTimes` creation timestamp must match `initialCreationDate` within `±5ms` rounding tolerance as well as the `±10s` spawn window.
- **Regression Coverage & Windows Evidence (`GOV-P2-4.3-C1-R2` in `probes.test.js`):**
  - Verified missing (`null`, `''`) and invalid (`'not-a-valid-date'`) anchors refuse termination (`PROCESS_IDENTITY_UNVERIFIED`, `termCalls === 0`, handle closed) even when exe, script, SID, and `±10s` window match.
  - Verified exact original anchor permits handle-bound termination (`TERMINATED_VERIFIED`, `termCalls === 1`, handle closed).
  - Verified `defaultHandleVerifyAndTerminateWindows()` refuses `initialCreationDate: null` against a real live Node process (`PROCESS_IDENTITY_UNVERIFIED`, process remains `FOUND` until explicit test cleanup).
  - Verified both MCP and Extension Host probes fail closed with `PROCESS_IDENTITY_UNVERIFIED` when initial anchor capture fails.
- **Remaining Limitations (C1-R2 — resolved in C1-R3):** Post-spawn `captureInitialIdentity()` could be raced if the child exited and its PID was reused before `inspectProcessFn(pid)` ran. See Section 9 (`GOV-P2-4.3-C1-R3`) for the final spawn-bound `CreateProcessW` anchor contract.

## 9. GOV-P2-4.3-C1-R3 — Spawn-Bound Original Process Identity Anchor

- **Finding:** `captureInitialIdentity()` queried `inspectProcessFn(pid)` *after* `spawn()`. A PID-inspected timestamp does not prove original process provenance: if the spawned child exited immediately and a replacement process reused the PID with the same Node executable, script, owner SID, and creation time within the `±10s` spawn window, the post-spawn PID lookup could adopt the replacement's `creationDate` as `initialCreationDate`.
- **Difference Between PID-Inspected Timestamp and Spawn-Bound Anchor:**
  - A **PID-inspected timestamp** looks up a numeric PID after `spawn()`, which is inherently vulnerable to exit + PID reuse between `spawn()` and the lookup.
  - A **spawn-bound process-instance anchor** captures the creation timestamp directly from the kernel `PROCESS_INFORMATION.hProcess` handle returned by Win32 `CreateProcessW` while the primary thread is `CREATE_SUSPENDED` and `hProcess` is held open (preventing child exit and PID reuse).
- **Final Spawn-Bound Contract (`spawnWithWin32Anchor` in `implementation/owner-console/src/bridge-probes.js`):**
  - Both `runDefaultMcpStdioProbe()` and `runDefaultHostStdioProbe()` spawn via `spawnWithWin32Anchor()` on Windows (never `captureInitialIdentity()` / `inspectProcessFn(pid)`).
  - `spawnWithWin32Anchor()` creates a single-use local Named Pipe (`\\.\pipe\gov-probe-anchor-<pid>-<uuid>`) and launches a hidden helper that calls `CreateProcessW` with `bInheritHandles = true` (inheriting `stdin`/`stdout`/`stderr` directly with zero byte-relay or secret env/CLI exposure) and `CREATE_SUSPENDED | CREATE_NO_WINDOW`.
  - While `pi.hThread` is suspended and `pi.hProcess` is open, the helper calls `GetProcessId(pi.hProcess)` and `GetProcessTimes(pi.hProcess)` directly on the kernel process handle, writes `ANCHOR|<pid>|<creationIso>` to the Named Pipe, calls `ResumeThread(pi.hThread)`, and waits on `WaitForSingleObject(pi.hProcess, INFINITE)` before exiting with the child's exit code.
  - `createBridgeProbes()` records `{ pid, initialCreationDate, spawnedAtMs }` strictly from this spawn-bound anchor. If anchor capture fails or is missing/invalid, cleanup fails closed (`PROCESS_IDENTITY_UNVERIFIED`) with zero PID-only termination, `taskkill`, or unverified `child.kill()`.
  - Handle-bound cleanup (`defaultHandleVerifyAndTerminateWindows`) continues to open `pid`, verify `GetProcessId`, `QueryFullProcessImageNameW`, `GetProcessTimes` (`±5ms` match against `initialCreationDate` and `±10s` spawn window), `OpenProcessToken` SID, and `NtQueryInformationProcess(60)` `CommandLine` through the same retained Win32 `HANDLE`, then calls `TerminateProcess(h, 1)` and `WaitForSingleObject(h, timeoutMs)`.
- **Limitations:** On Windows, `spawnWithWin32Anchor()` relies on `powershell.exe` + `Add-Type` P/Invoke to invoke `CreateProcessW` with `CREATE_SUSPENDED`; if that helper cannot start or deliver the Named Pipe anchor within its bounded timeout (`anchorTimeoutMs`), the probe fails closed (`SPAWN_ANCHOR_FAILED` / `PROCESS_IDENTITY_UNVERIFIED`).
- **C1-R3 Regression Coverage (`probes.test.js`):**
  - `GOV-P2-4.3-C1-R3` verifies across both MCP and Extension Host probes: (1) PID reuse before capture with identical executable, script, owner SID, and `±10s` window never calls post-spawn `inspectProcessFn` and never adopts or terminates the live replacement process (`PROCESS_IDENTITY_UNVERIFIED`, replacement stays `FOUND`); (2) failed spawn-bound anchor (`SPAWN_ANCHOR_FAILED`) fails closed (`PROCESS_IDENTITY_UNVERIFIED`); and (3) real Windows `spawnWithWin32Anchor()` captures `CreateProcessW` `GetProcessTimes` `initialCreationDate` and permits handle-bound termination to `NOT_FOUND` on timeout.
- **Sequential Windows Verification Results (R3-04):**
  - `implementation/owner-console/test/probes.test.js`: 6/6 pass (exit 0)
  - `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
  - `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
  - `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
  - `implementation/extension-host/test/host.test.js`: 19/19 pass (exit 0)
  - `implementation/browser-extension/test/extension.test.js`: 10/10 pass (exit 0)
  - `implementation/broker/test/ef51.test.js`: 7/7 pass (exit 0)
  - `implementation/broker/test/phase1.test.js`: 1/1 pass (exit 0)
  - Port `5762`: no listening socket (`TimeWait` only); production `pet-token.dpapi.json` (`556` bytes) and `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` untouched.

## 10. GOV-P2-4.3-C1-R4 — Fail-Safe Win32 Spawn Helper Ownership & Authenticated Anchor Pipe

- **Findings Resolved:**
  1. `R4-01`: `spawnWithWin32Anchor()` previously called `wrapper.kill('SIGKILL')` in `fail()`, which could terminate the PowerShell helper while it still owned a `CREATE_SUSPENDED` target handle (`pi.hProcess`) and orphan the suspended target.
  2. `R4-02`: The anchor Named Pipe server previously accepted any client sending syntactically valid `ANCHOR|pid|creationDate`, without authenticating the helper process or protecting the legitimate helper's one-time anchor opportunity from rogue/malformed clients.
- **Helper/Target Ownership & Cancellation Protocol (`spawnWithWin32Anchor` in `implementation/owner-console/src/bridge-probes.js`):**
  - JavaScript delivers `{ pipeName, authToken, exe, cmd, cwd }` exclusively over the helper's private `stdin` anonymous OS pipe (never CLI args, environment variables, or logs).
  - The helper creates the child suspended (`CREATE_SUSPENDED | CREATE_NO_WINDOW`), owns `pi.hProcess` and `pi.hThread`, and remains responsible for terminating and waiting for (`WaitForSingleObject(pi.hProcess, 3500)`) its target on every failure after `CreateProcessW` and before successful `ResumeThread` handoff (`GetProcessTimes` failure, Named Pipe connect/read/write failure, `ABORT`/EOF, or `ResumeThread` failure), emitting `ANCHOR_CLEANUP|NO_TARGET|...`, `ANCHOR_CLEANUP|TARGET_TERMINATED|<pid>|...`, or `ANCHOR_CLEANUP|TARGET_CLEANUP_FAILED|<pid>|...` to `stderr`.
  - On JavaScript timeout, pipe error, or helper failure, `abortAndWaitForCleanup()` writes `ABORT\n` if connected, closes the pipe server, closes `wrapper.stdin` if open, **never calls `wrapper.kill('SIGKILL')`**, waits up to `cleanupTimeoutMs` for `wrapper` to exit, drains streams, and verifies `ANCHOR_CLEANUP|NO_TARGET` or `ANCHOR_CLEANUP|TARGET_TERMINATED`. If the helper does not exit or does not confirm cleanup, JavaScript fails closed with `SPAWN_ANCHOR_CLEANUP_UNVERIFIED` (`cleanup.ok = false`).
- **Anchor Pipe Authentication & Replay Protection:**
  - The helper connects with `NamedPipeClientStream(..., PipeDirection.InOut)` and sends `ANCHOR|<helperPid>|<authToken>|<targetPid>|<ctIso>\n`.
  - JavaScript verifies `helperPid === wrapper.pid`, constant-time `crypto.timingSafeEqual` against the 256-bit per-invocation `authToken`, valid positive integer `targetPid`, and parseable `ctIso`.
  - Unauthenticated, malformed, or unexpected clients are destroyed (`socket.destroy()`) **without** cancelling `pipeServer` or consuming the legitimate helper's one-time anchor opportunity.
  - Once an authenticated `ANCHOR` is accepted (`anchorAccepted = true`), JavaScript sends `RESUME\n`, awaits `RESUMED|<pid>\n` (or `RESUME_FAILED|<pid>\n`), and rejects any duplicate/late/replayed `ANCHOR` payloads (`DUPLICATE_OR_LATE_ANCHOR`).
- **Limitations:** If the PowerShell helper crashes/terminates abruptly via external kill before emitting `ANCHOR_CLEANUP|...`, or if `WaitForSingleObject(pi.hProcess, 3500)` times out, JavaScript cannot confirm target termination and explicitly reports `SPAWN_ANCHOR_CLEANUP_UNVERIFIED` (`cleanup.ok = false`) rather than claiming cleanup succeeded.
- **C1-R4 Regression Coverage (`probes.test.js`):**
  - `GOV-P2-4.3-C1-R4` verifies all 10 scenarios across `spawnWithWin32Anchor`, MCP, and Extension Host: failure before `CreateProcessW` (`NO_TARGET`), failure after `CreateProcessW` before pipe connect (`TARGET_TERMINATED`, `NOT_FOUND`), failure after pipe connect before anchor (`TARGET_TERMINATED`, `NOT_FOUND`), `ResumeThread` failure (`SPAWN_RESUME_FAILED`, `TARGET_TERMINATED`, `NOT_FOUND`), anchor timeout while helper owns suspended target (`SPAWN_ANCHOR_TIMEOUT`, `helperExited: true`, `TARGET_TERMINATED`, `NOT_FOUND`), malformed rogue pipe client rejected while legitimate helper succeeds, rogue impersonation with unrelated PID rejected while unrelated PID stays `FOUND`, duplicate/replayed anchor rejected, unexpected helper exit without cleanup ack (`SPAWN_ANCHOR_CLEANUP_UNVERIFIED`), and MCP/Host parity.
- **Sequential Windows Verification Results (R4-04):**
  - `implementation/owner-console/test/probes.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
  - `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
  - `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
  - `implementation/extension-host/test/host.test.js`: 19/19 pass (exit 0)
  - `implementation/browser-extension/test/extension.test.js`: 10/10 pass (exit 0)
  - `implementation/broker/test/ef51.test.js`: 7/7 pass (exit 0)
  - `implementation/broker/test/phase1.test.js`: 1/1 pass (exit 0)
  - Port `5762`: no listening socket; production `pet-token.dpapi.json` (`556` bytes) and `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` untouched.

## 11. GOV-P2-4.3-C1-R5 — Atomic Two-Phase Resume Handoff & Post-Resume Failure Cleanup

- **Finding Resolved:** In `C1-R4`, the helper set `handedOff = true` and exited the control pipe immediately after sending `RESUMED|<pid>`, leaving a window where JavaScript timeout, socket disconnect, or parse failure could fail `abortAndWaitForCleanup()` while the helper remained indefinitely in `WaitForSingleObject(pi.hProcess, INFINITE)` with a live probe process.
- **Two-Phase Ownership Handoff Protocol (`spawnWithWin32Anchor` in `implementation/owner-console/src/bridge-probes.js`):**
  1. `AWAITING_ANCHOR`: Helper creates target suspended (`CREATE_SUSPENDED | CREATE_NO_WINDOW`), captures `pid` + `GetProcessTimes(pi.hProcess)`, sends `ANCHOR|<helperPid>|<authToken>|<pid>|<ctIso>`, and awaits exact `RESUME|<pid>`. Helper retains full target cleanup ownership.
  2. `AWAITING_RESUMED`: JavaScript validates `helperPid === wrapper.pid`, constant-time `authToken`, positive integer `pid`, and parseable `ctIso`, then sends `RESUME|<pid>`. Helper calls `ResumeThread(pi.hThread)` (`resumed = true`, **`handedOff` remains `false`**) and sends exact `RESUMED|<pid>` (or `RESUME_FAILED|<pid>` after `CleanupTarget` on failure).
  3. `AWAITING_COMMIT_ACK`: JavaScript validates exact `RESUMED|<pid>` via `parseExactPidMessage()` (rejecting wrong PID, extra fields, and out-of-order `OWNERSHIP_COMMITTED`) and sends `COMMIT_OWNERSHIP|<pid>|<authToken>`. Helper waits up to `commitTimeoutMs` (default `2000`ms, bounded `[200..5000]`) on the authenticated pipe.
  4. `COMMITTED`: Only after receiving exact `COMMIT_OWNERSHIP|<pid>|<authToken>`, helper writes `OWNERSHIP_COMMITTED|<pid>`, sets `handedOff = true`, closes the control pipe, and enters `WaitForSingleObject(pi.hProcess, INFINITE)`. JavaScript validates exact `OWNERSHIP_COMMITTED|<pid>` before resolving `{ ok: true }`. Any duplicate/replayed commit messages are rejected and ignored (`DUPLICATE_COMMIT_ACK`, `DUPLICATE_OR_LATE_ANCHOR`).
- **Failure Paths & Bounded Cleanup:**
  - Any failure before `COMMITTED` — pre-resume (`FAIL_BEFORE_CREATE_PROCESS`, `FAIL_AFTER_CREATE_PROCESS_BEFORE_CONNECT`, `FAIL_AFTER_CONNECT_BEFORE_ANCHOR`, `FAIL_RESUME_THREAD`) or post-resume (`DELAY_AFTER_RESUME_MS` timeout, `DISCONNECT_AFTER_RESUME` socket close/error, lost/dropped `COMMIT_OWNERSHIP`, malformed/wrong-PID `RESUMED`, out-of-order `OWNERSHIP_COMMITTED`, or `ABORT` during commit wait) — triggers `CleanupTarget(pi.hProcess, pid, resumed, reason)` in the helper, calling `TerminateProcess(pi.hProcess, 1)` + `WaitForSingleObject(pi.hProcess, 3500)` and emitting `ANCHOR_CLEANUP|TARGET_TERMINATED|<pid>|Post-resume: ...` (or `TARGET_CLEANUP_FAILED|<pid>|...` if wait fails).
  - JavaScript `abortAndWaitForCleanup()` never relies on closing `stdin` to stop a resumed target, never calls `wrapper.kill('SIGKILL')`, waits up to `cleanupTimeoutMs`, and requires `!helperStillAlive` + `ANCHOR_CLEANUP|NO_TARGET` or `ANCHOR_CLEANUP|TARGET_TERMINATED|<matchingPid>`; otherwise it fails closed with `SPAWN_ANCHOR_CLEANUP_UNVERIFIED`.
- **Limitations (C1-R5 — lost-ack gap resolved in C1-R6):** In `C1-R5`, if `OWNERSHIP_COMMITTED|<pid>` was lost in transit after the helper set `handedOff = true`, JavaScript reported `SPAWN_ANCHOR_CLEANUP_UNVERIFIED` without attempting handle-bound recovery. See Section 12 (`GOV-P2-4.3-C1-R6`) for the final recoverable ownership transfer contract.
- **C1-R5 Regression Coverage (`probes.test.js`):**
  - `GOV-P2-4.3-C1-R5` (`implementation/owner-console/test/probes.test.js`) exercises real Windows processes and independent `inspectWindowsProcess()` verification for all 10 scenarios: (1) normal two-phase handoff -> `FOUND` -> terminated -> `NOT_FOUND`; (2) JS timeout after `ResumeThread` before `RESUMED` (`SPAWN_ANCHOR_TIMEOUT`, `Post-resume`, `TARGET_TERMINATED`, `NOT_FOUND`); (3) lost `COMMIT_OWNERSHIP` ack (`SPAWN_PIPE_DISCONNECTED`, `Post-resume`, `TARGET_TERMINATED`, `NOT_FOUND`); (4) socket disconnect immediately after `ResumeThread` (`SPAWN_PIPE_DISCONNECTED`, `Post-resume`, `TARGET_TERMINATED`, `NOT_FOUND`); (5) wrong-PID and malformed `RESUMED` (`SPAWN_RESUMED_INVALID`, `TARGET_TERMINATED`, `NOT_FOUND`); (6) out-of-order `OWNERSHIP_COMMITTED` (`SPAWN_CONTROL_OUT_OF_ORDER`, `NOT_FOUND`) + duplicate `COMMIT_OWNERSHIP`/`OWNERSHIP_COMMITTED` + rogue replay rejected (`NOT_FOUND`); (7) `ABORT` while helper awaits commit (`SPAWN_COMMIT_ABORTED`, `Post-resume`, `TARGET_TERMINATED`, `NOT_FOUND`); (8) `SIMULATE_TARGET_CLEANUP_TIMEOUT` -> explicit `SPAWN_ANCHOR_CLEANUP_UNVERIFIED` / `TARGET_CLEANUP_FAILED`; (9 & 10) MCP & Extension Host post-resume abort parity with zero leaked targets.
- **Sequential Windows Verification Results (R5-06):**
  - `implementation/owner-console/test/probes.test.js`: 8/8 pass (exit 0)
  - `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
  - `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
  - `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
  - `implementation/extension-host/test/host.test.js`: 19/19 pass (exit 0)
  - `implementation/browser-extension/test/extension.test.js`: 10/10 pass (exit 0)
  - `implementation/broker/test/ef51.test.js`: 7/7 pass (exit 0)
  - `implementation/broker/test/phase1.test.js`: 1/1 pass (exit 0)
  - Port `5762`: no listening socket; production `pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`) and `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` untouched.

## 12. GOV-P2-4.3-C1-R6 — Recoverable Ownership Transfer

- **Root Cause of R5 Ownership Gap:** Once the helper received `COMMIT_OWNERSHIP|<pid>|<authToken>`, it wrote `OWNERSHIP_COMMITTED|<pid>`, set `handedOff = true`, and entered `WaitForSingleObject(pi.hProcess, INFINITE)`. If `OWNERSHIP_COMMITTED|<pid>` was lost on the pipe (or arrived malformed/wrong-PID), JavaScript entered `abortAndWaitForCleanup()`, saw no `ANCHOR_CLEANUP|...` from the helper, and had no recovery path to terminate the already-handed-off target process.
- **Selected Recovery Design (`implementation/owner-console/src/bridge-probes.js`):**
  - `spawnWithWin32Anchor()` tracks `commitSent = false` alongside `state` and records `spawnedAtMs` in `acceptedData` upon `ANCHOR` authentication.
  - `commitSent` becomes `true` only when JavaScript actually writes `COMMIT_OWNERSHIP|<pid>|<authToken>` in `AWAITING_RESUMED`.
  - In `abortAndWaitForCleanup()`, `canRecoverOwnership = (previousState === 'AWAITING_COMMIT_ACK' && commitSent && Boolean(acceptedData && acceptedData.pid && acceptedData.initialCreationDate))`.
  - When `canRecoverOwnership` is true, JavaScript waits a short bounded window (`Math.min(cleanupTimeoutMs, 600)`) in case the helper never received `COMMIT_OWNERSHIP` and finishes its own `CleanupTarget`. If the helper has not exited with `NO_TARGET` or `TARGET_TERMINATED|<matchingPid>`, JavaScript recovers cleanup responsibility using the spawn-bound `acceptedData` anchor (`pid`, `initialCreationDate`, `spawnedAtMs`, canonical executable path, script path, and `expectedOwnerSid`) and invokes `cleanupProbeChild({ exitCode: null, signalCode: null, stdout: null, stderr: null }, recoveryIdentityRecord, { openProcessHandleFn, cleanupTimeoutMs })`, which uses handle-bound verification and termination (`defaultHandleVerifyAndTerminateWindows()` or injected `openProcessHandleFn`) — never PID-only termination or `taskkill`.
  - After handle-bound target termination succeeds, JavaScript waits up to `Math.min(cleanupTimeoutMs, 2000)` for the helper's `WaitForSingleObject(pi.hProcess, INFINITE)` to unblock and exit, reporting `RECOVERED_HANDLE_TERMINATED` / `RECOVERED_TARGET_NOT_FOUND` (`cleanup.ok: true, recoveryUsed: true`) while preserving the original failure `code` (`SPAWN_PIPE_DISCONNECTED`, `SPAWN_COMMIT_INVALID`, `SPAWN_ANCHOR_TIMEOUT`). If identity verification fails, handle termination fails/times out, or the helper fails to exit, JavaScript fails closed with `SPAWN_ANCHOR_CLEANUP_UNVERIFIED` (`cleanup.ok: false, recoveryUsed: true`).
  - `runDefaultMcpStdioProbe()` and `runDefaultHostStdioProbe()` forward `expectedOwnerSid`, `openProcessHandleFn`, and `cleanupTimeoutMs` into `spawnAnchoredProbeFn(...)` so both MCP and Extension Host probes share the identical recovery path.
- **Ownership State Transitions:**
  1. `AWAITING_ANCHOR` (`commitSent = false`): Helper owns target (`pi.hProcess`). Any abort/disconnect/timeout causes helper to clean up target and emit `ANCHOR_CLEANUP`. Recovery disabled.
  2. `AWAITING_RESUMED` (`commitSent = false`): Helper calls `ResumeThread` and still owns target (`handedOff = false`). Any abort/disconnect/timeout/invalid `RESUMED` causes helper to clean up target and emit `ANCHOR_CLEANUP`. Recovery disabled.
  3. `AWAITING_COMMIT_ACK` (`commitSent = true`): Ownership is in transit. Either helper did not receive `COMMIT_OWNERSHIP` (and cleans up via `pi.hProcess` + emits `ANCHOR_CLEANUP`) OR helper received it, set `handedOff = true`, and entered `WaitForSingleObject(pi.hProcess, INFINITE)` — in which case JavaScript executes handle-bound recovery via `acceptedData`.
  4. `COMMITTED`: JavaScript validated exact `OWNERSHIP_COMMITTED|<pid>` and owns normal probe lifecycle + `cleanupProbeChild` at probe end.
  5. `ABORTING`: Single-flight cleanup/recovery path; never double-terminates or allows both parties to assume the other owns cleanup.
- **Changed Files:**
  - `implementation/owner-console/src/bridge-probes.js`
  - `implementation/owner-console/test/probes.test.js`
  - `reports/agentloop/GOV-P2-4.3.md`
- **C1-R6 Regression Coverage (`probes.test.js`):**
  - `GOV-P2-4.3-C1-R6` verifies on real Windows processes: (1) normal successful ownership handoff (`FOUND` -> terminated -> `NOT_FOUND`); (2) lost `OWNERSHIP_COMMITTED` after `handedOff = true` (`DROP_COMMITTED_ACK` -> `SPAWN_PIPE_DISCONNECTED`, `recoveryUsed: true`, `RECOVERED_HANDLE_TERMINATED`, `helperExited: true`, target `NOT_FOUND`); (3) wrong-PID `OWNERSHIP_COMMITTED` (`SEND_WRONG_COMMITTED_ACK` -> `SPAWN_COMMIT_INVALID`, `recoveryUsed: true`, `RECOVERED_HANDLE_TERMINATED`, target `NOT_FOUND`) plus MCP & Extension Host `DROP_COMMITTED_ACK` parity; (4) identity mismatch during recovery (`PROCESS_IDENTITY_MISMATCH`, `terminateAndWait` count `0`, target remains `FOUND` until test cleanup); and (5) recovery cleanup timeout (`CLEANUP_TIMEOUT` / `PROBE_CLEANUP_TIMEOUT`, `SPAWN_ANCHOR_CLEANUP_UNVERIFIED`, `cleanup.ok: false`).
- **Sequential Windows Verification Results:**
  - `implementation/owner-console/test/probes.test.js`: 9/9 pass (exit 0)
  - `implementation/owner-console/test/autostart.test.js`: 3/3 pass (exit 0)
  - `implementation/owner-console/test/owner-console.test.js`: 7/7 pass (exit 0)
  - `implementation/owner-console/test/launcher.test.js`: 11/11 pass (exit 0)
  - `implementation/owner-console/test/lifecycle.test.js`: 5/5 pass (exit 0)
  - `implementation/extension-host/test/host.test.js`: 19/19 pass (exit 0)
  - `implementation/browser-extension/test/extension.test.js`: 10/10 pass (exit 0)
  - `implementation/broker/test/ef51.test.js`: 7/7 pass (exit 0)
  - `implementation/broker/test/phase1.test.js`: 1/1 pass (exit 0)
  - Port `5762`: no listening socket; production `pet-token.dpapi.json` (`556` bytes, `12/8/2026 2:51:28 PM`) and `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.governance.broker_bridge` untouched.
- **Known Limitations:** If an external kill terminates the helper process before `ANCHOR` or before `ANCHOR_CLEANUP` is emitted, or if target identity cannot be verified / handle termination times out during recovery, cleanup refuses unverified PID-only termination and reports `SPAWN_ANCHOR_CLEANUP_UNVERIFIED` (`cleanup.ok: false`).
