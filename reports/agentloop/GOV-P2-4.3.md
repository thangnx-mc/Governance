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
  - `captureInitialIdentity()` verifies `pid`, `executablePath`, `commandLine`, `ownerSid`, and `±10s` spawn window before recording `identityRecord.initialCreationDate`.
  - If `initialCreationDate` is missing, null, empty, or unparseable, cleanup fails closed immediately with `PROCESS_IDENTITY_UNVERIFIED` and never calls `TerminateProcess` or any PID-only fallback.
  - When present, the retained-handle `GetProcessTimes` creation timestamp must match `initialCreationDate` within `±5ms` rounding tolerance as well as the `±10s` spawn window.
- **Regression Coverage & Windows Evidence (`GOV-P2-4.3-C1-R2` in `probes.test.js`):**
  - Verified missing (`null`, `''`) and invalid (`'not-a-valid-date'`) anchors refuse termination (`PROCESS_IDENTITY_UNVERIFIED`, `termCalls === 0`, handle closed) even when exe, script, SID, and `±10s` window match.
  - Verified exact original anchor permits handle-bound termination (`TERMINATED_VERIFIED`, `termCalls === 1`, handle closed).
  - Verified `defaultHandleVerifyAndTerminateWindows()` refuses `initialCreationDate: null` against a real live Node process (`PROCESS_IDENTITY_UNVERIFIED`, process remains `FOUND` until explicit test cleanup).
  - Verified both MCP and Extension Host probes fail closed with `PROCESS_IDENTITY_UNVERIFIED` when initial anchor capture fails.
- **Remaining Limitations:** Because Node.js `child_process.spawn` does not return a retained Win32 process handle directly, `captureInitialIdentity()` queries the initial anchor immediately after `spawn()`; if that initial query fails or the process exits before it completes, termination is intentionally refused fail-closed (`PROCESS_IDENTITY_UNVERIFIED`).
