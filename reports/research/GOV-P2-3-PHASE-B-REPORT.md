# GOV-P2-3 Phase B — Bounded Hermes Sidecar Prototype Report

**Task ID:** `GOV-P2-3` (Phase B Execution, R1/R2/R3/R4 Remediation & Pivot Evaluation)  
**Baseline Commit (Accepted Phase A):** `74f83175a663cea52883eac44fb624f63157c24b`  
**Phase B Commit History:** `e781b438e65f54bcaac8e4e1b091eb91a857c357` (Initial), `85fa40664da7c0cc2f60ffd4fe47ee9f78d8012c` (R1), `c54719523b5dae698deedaa1f5fecf9a1e16331f` (R2), `c373e87f661f14365f5bb8f80ce0547a9c4540c4` (R3), R4 (`HEAD` on `main`, parent `c373e87f661f14365f5bb8f80ce0547a9c4540c4`)  
**Plan Reference:** `reports/research/GOV-P2-3-PROTOTYPE-PLAN.md` (`R1`, `dbd9dc14f6a732d19bfc9fc5340208d9eb034cef`)  
**Repository / Branch:** `thangnx-mc/Governance` (`main`)  
**Date:** `2026-12-18`  
**Recommendation:** **`PIVOT` — Switch to a Minimal Governance-Native OpenAI-Compatible Tool Loop Against `llama-server.exe`**  
**Status:** **`COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`**

---

## 1. Executive Summary

Phase B implemented and empirically tested the locked-down Hermes Agent sidecar prototype (`mock-core-bridge.js`, `governance_hermes_sidecar.py`, and `sidecar-runner.js`) against pinned `NousResearch/hermes-agent@bdec71028897427c0ac284bfadabf0449737725c` (`v1.0.6`, `MIT`) in an isolated Python `3.14.6` `uv` environment under `%LOCALAPPDATA%\Governance\v2\assistant-prototype\`.

**Important Scope & Completeness Clarifications:**
- **Mock Core Bridge Only:** Phase B used the isolated **mock Core Bridge** (`mock-core-bridge.js`, tagged `auditScope: "MOCK_CORE_BRIDGE_NON_PRODUCTION"`), **NOT** production Governance Core or production Core audit.
- **Step P4 Live Inference Incomplete:** Live `llama-server.exe` inference and Phase B Step P4 empirical model measurements remain **incomplete** (`UNKNOWN (RESOURCE_BLOCKED)`) because live host `GPU_Q4` admission returned **`RESOURCE_BLOCKED`** (`physicalAvailRam: 1,239.6 MiB < 1,800 MiB` provisional hard minimum). Per Requirement #7 and the approved plan, the Resource Admission Controller was **not** bypassed and **no** model weights or `llama.cpp` binaries were downloaded.

All Phase A + Phase B automated tests (`40/40`), existing V2 Node regressions (`59/59`), and `.NET 10` Desktop tests (`5/5`) **PASS**.

However, empirical execution triggered **three explicit Pivot Criteria** from `GOV-P2-3-PROTOTYPE-PLAN.md` §5.3:
1. **Criterion #4 (Memory Budget Exceeded):** Real Python `3.14.6` + Hermes sidecar Working Set reached **`211.8 MiB`** post-turn (**`215.9 MiB`** including the `4.1 MiB` `uv` venv launcher stub), exceeding the **`200 MiB`** sidecar RSS budget.
2. **Criterion #1 (Brittle Import-Time & Lazy-Import Coupling):** `import run_agent` and `AIAgent.run_conversation()` triggered **5 distinct hidden tool-registration / plugin discovery paths** (`tools.todo_tool`, `tools.terminal_tool`, `tools.set_theme_tool`, `tools.clarify_tool`, and 55 built-in plugins), plus a `~12 KiB` default Hermes system prompt referencing `terminal` even when 0 built-in tools were registered.
3. **Criterion #5 (Disproportionate Complexity):** Containing Hermes for a 9-tool local assistant required `471.47 MiB` of isolated disk (`87` Python packages + source), pre-import `sys.modules` / `ToolRegistry.register` allowlist interception, pre-importing `agent.tool_call_batches`, `agent.tool_executor`, and `tools.mcp.elicitation` before sealing, and overriding `tools.deferral.load_config` — disproportionate compared to a **`[ESTIMATE] ~150-LOC`** Governance-native OpenAI-compatible tool loop.

### R1, R2, R3 & R4 Remediation Summary (`e781b43` -> `85fa406` -> `c547195` -> `c373e87` -> R4)
- **R1-A (Authenticated Sidecar RPC):** `createAuthenticatedRpcServer()` in `sidecar-runner.js` enforces a single-use per-launch `sessionId` + `authToken` (`crypto.timingSafeEqual`, delivered via single-use `--rpc-auth-file` unlinked by the sidecar upon read), rejects premature, spoofed, oversized, timed-out, and duplicate/replayed localhost connections, and blocks `READY` until authentication succeeds.
- **R1-B (Explicit Fail-Closed Audit Durability):** `mock-core-bridge.js` defaults to `AUDIT_MODES.PERSISTENT` (requiring a valid non-directory `auditLogPath`), explicitly separates `AUDIT_MODES.MEMORY_ONLY_TEST`, stamps `auditScope: "MOCK_CORE_BRIDGE_NON_PRODUCTION"` on all records/responses, and fails closed (`AUDIT_PERSISTENCE_FAILED`) with `gov_task_submit_inbox` rollback if durable `openSync`/`writeSync`/`fsyncSync` fails.
- **R1-C (Verified OS Isolation Probe Semantics):** `evaluateWindowsOsIsolation()` + `normalizeIsolationProbeResult()` in `sidecar-runner.js` distinguish process creation from verified security restriction: the Low-Integrity (`S-1-16-4096`) child process now verifies both its actual `TokenIntegrityLevel` RID (`0x1000` / `4096`) and `NO_WRITE_UP` denial (`writeErrorCode: 13`) against a Medium-Integrity sentinel file, reporting `INCOMPLETE` or `UNKNOWN` if either check fails rather than false `PASS`.
- **R2-1 (RPC Handshake Remainder Preservation):** `attachPostHandshakeLineReader()` preserves and processes bytes received after the authenticated `hello\n` line (both coalesced complete lines and partial split lines) in order and exactly once, pausing the socket during handshake completion and resuming after remainder setup.
- **R2-2 (Isolation Probe Exit Status):** `normalizeIsolationProbeResult()` requires `exitCode === 0` (`exitCodeVerified: true`) in addition to Low-IL and `NO_WRITE_UP` verification before returning `PASS`; nonzero exit returns `INCOMPLETE`.
- **R2-3 (Windows Auth-File NTFS ACL Verification):** `restrictAndVerifyAuthFileAcl()` / `verifyWindowsOwnerOnlyAcl()` place the per-launch auth file in a dedicated `rpc-auth` directory, strip inheritance (`/inheritance:r`), grant FullControl only to the Owner Windows SID and `SYSTEM`, and independently verify both directory and file ACLs via `Get-Acl` (`AreAccessRulesProtected`, owner SID, allowed SIDs only), returning `UNKNOWN` if uninspectable and `FAILED` if broad/inherited ACEs exist.
- **R3-A (Strict NTFS FullControl Permission Verification):** `evaluateWindowsAclPayload()` + `verifyWindowsOwnerOnlyAcl()` now inspect `rightsMask` (`0x1f01ff`) and require explicit `Allow` FullControl for both the Owner SID and `SYSTEM` (`S-1-5-18`), rejecting Owner Read-only, missing `SYSTEM`, `SYSTEM` Read-only, unexpected SIDs, inherited ACEs, Deny ACEs, and malformed/missing ACL payloads (`UNKNOWN`). Verified on live Windows 11 NTFS using `icacls.exe`.
- **R3-B (Fail Closed on `UNKNOWN` ACL):** `createSidecarRunner.start()` requires both `rpc-auth` directory and auth-file ACLs to be `VERIFIED`, failing closed on both `FAILED` and `UNKNOWN` (`RPC_AUTH_DIR_ACL_UNKNOWN` / `RPC_AUTH_DIR_ACL_FAILED` / `RPC_AUTH_FILE_ACL_UNKNOWN` / `RPC_AUTH_FILE_ACL_FAILED`) without starting the RPC server or child process.
- **R3-C (Zero Auth-File ACL Exposure Window):** `createSidecarRunner.start()` creates `rpc-auth`, applies and verifies its restricted ACL **before** writing the per-launch auth file, then applies and verifies the file ACL before starting the RPC server or launching the Sidecar, unlinking any temporary auth file on failure.
- **R4 (Failure-Safe Auth-File Write Cleanup):** `createSidecarRunner.start()` wraps auth-file creation/write (`writeAuthFileFn`, defaulting to `fs.writeFileSync`) in `try/catch`; if writing throws after `authFilePath` is assigned, it calls `cleanupAuthFile()` to remove any partial file and returns `{ ok: false, reason: 'RPC_AUTH_FILE_WRITE_FAILED', errorCode, error }` immediately before starting the RPC server or launching the child process.

---

## 2. Scope, Isolation & Files Changed

### Repository Files Created / Modified (`implementation/v2/assistant-prototype/` & `reports/research/`)
- `implementation/v2/assistant-prototype/src/mock-core-bridge.js` — `Command Contract v1` stdio JSON-RPC stub enforcing the 9-tool allowlist, canonical `realpathSync` path-jail, `PENDING_APPROVAL`-only inbox submission with `idempotencyKey` deduplication, fail-closed rejection of `task.approve`/`task.reject`/`terminal`/`execute_code`/`delegate_task`/malformed IPC, and durable `fsync` JSONL audit logging.
- `implementation/v2/assistant-prototype/src/governance_hermes_sidecar.py` — Locked-down Python 3.14 wrapper enforcing loopback-only `base_url` validation, scrubbed cloud/proxy env vars, isolated `HERMES_HOME`, `sys.addaudithook` loopback-only socket guard, pre-import autodiscovery/registry containment, sealed 9-tool `ToolRegistry`, and JSON-RPC control loop (stdin/stdout and loopback `--rpc-port`).
- `implementation/v2/assistant-prototype/src/sidecar-runner.js` — Wires Phase A `createRuntimeSupervisor()` (real Windows Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) to supervise `governance_hermes_sidecar.py`, plus `evaluateWindowsOsIsolation()` (Windows Low-Integrity Restricted Token probe).
- `implementation/v2/assistant-prototype/src/index.js` — Exports `mock-core-bridge` and `sidecar-runner`.
- `implementation/v2/assistant-prototype/test/sidecar-security.test.js` — Security & containment suite (`10` tests).
- `implementation/v2/assistant-prototype/test/prototype-lifecycle.test.js` — Lifecycle, Job Object cleanup, and OS isolation suite (`5` tests).
- `implementation/v2/assistant-prototype/README.md` — Updated for Phase A + Phase B.
- `reports/research/GOV-P2-3-PHASE-B-REPORT.md` — This report.

### Production-State Preservation (`[FACT]`)
- `implementation/v2/{core,mcp,desktop,cua-prototype}`: **0 modifications**.
- `implementation/broker/state/`: **intact and untouched**.
- Canonical `docs/` and `PHASE-PLAN.md`: **0 modifications**.

---

## 3. Isolated Artifacts Installed & Download Gate

| Artifact | Source / Pin | License | Local Path | Measured Size | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`hermes-agent` source** | `https://github.com/NousResearch/hermes-agent.git` @ `bdec71028897427c0ac284bfadabf0449737725c` (`v1.0.6`) | `MIT` (+ Google OAuth fork notice) | `%LOCALAPPDATA%\Governance\v2\assistant-prototype\hermes-src\` | `309.06 MiB` | Shallow clone at pinned commit (`--depth 1`, includes `.git`). |
| **Isolated Python `3.14.6` `uv` venv** | `uv sync --locked --no-dev` (`87` packages) | Various OSI (from `uv.lock`) | `%LOCALAPPDATA%\Governance\v2\assistant-prototype\venv\` | `162.41 MiB` | Zero global Python modifications. Total Hermes disk footprint: **`471.47 MiB`**. |
| **`llama.cpp` `b13435` CUDA 12.4 + `Qwen3-1.7B` GGUF** | **NOT DOWNLOADED** | `N/A` | `N/A` | `0 MiB` | Gated by live `GPU_Q4` **`RESOURCE_BLOCKED`** (`physicalAvailRam: 1,239.6 MiB < 1,800 MiB`). |

---

## 4. Hermes Containment Findings (`[FACT]`)

Empirical execution against `NousResearch/hermes-agent@bdec71028897427c0ac284bfadabf0449737725c` revealed **five** separate tool-registration / plugin discovery paths beyond `tools.schemas.discover_builtin_tools()`:

1. **Direct Import-Time Leak (`tools.todo_tool`):** `import run_agent` imports `agent.context_compressor` and `tools.calls`, both of which directly import `tools.todo_tool` (`registry.register("todo_list")`), bypassing `discover_builtin_tools()`.
2. **Lazy First-Tool-Call Leak (`tools.terminal_tool`):** On the first tool call inside `agent.turn_tool_round.run_tool_round()`, `agent.tool_call_batches` -> `tools.deferral` -> `tools.connectors.search` -> `tools.connectors.gateway.files` -> `tools.user_device.transfer` -> `tools.terminal_tool` calls `registry.register("terminal")`.
3. **Lazy Onboarding Leak (`tools.set_theme_tool`):** `agent.tool_executor` -> `agent.onboarding` -> `agent.onboarding_text` -> `tools.set_theme_tool` calls `registry.register("set_theme")`.
4. **Lazy Elicitation Leak (`tools.clarify_tool`):** `agent.tool_executor._dispatch_authorized_once()` -> `tools.mcp.elicitation` -> `tools.clarify_tool` calls `registry.register("clarify")`.
5. **Plugin Discovery During `AIAgent.__init__`:** Even with `hermes_cli.plugins.discover_plugins` stubbed at module import, `AIAgent.__init__` still discovered **`55` plugins (`51` enabled)** including `browser-*`, `web-*`, `image_gen`, `video_gen`, and `platforms/a2a` (whose tool registrations failed closed against the sealed `ToolRegistry` with `PermissionError`).

Additionally:
- `tools.deferral` collapsed the 9 Governance tools behind `tool_search` / `tool_describe` / `tool_call` until `tools.deferral.load_config` was overridden to `enabled="off"`.
- `AIAgent` prepends a `~12 KiB` default system prompt instructing the model about `terminal` and Hermes docs even when `skip_memory=True`, `skip_context_files=True`, and 0 built-in tools are registered.
- Sealed `ToolRegistry` successfully blocked every post-seal registration attempt with `PermissionError("GOVERNANCE_TOOL_REGISTRY_SEALED")`.

---

## 5. Empirical Resource Telemetry & OS Isolation Results

### 5.1 Live Host Resource Admission Snapshot (`GPU_Q4`)
Observed via `collectWindowsTelemetry()` on the Owner's Windows 11 laptop (`i5-12500H`, `16 GB` RAM, `RTX 3050 Ti 4 GB`):

| Metric | Observed Value | Source | Diagnostic Only | Admission Threshold (`GPU_Q4`) |
| :--- | :--- | :--- | :--- | :--- |
| **`physicalAvailRam`** | **`1,239.6 MiB`** (of `16,108.5 MiB`) | `win32:GlobalMemoryStatusEx` | `false` | Hard Min `< 1,800 MiB` -> **`RESOURCE_BLOCKED`** |
| **`commitLimit` / `commitTotal` / `commitHeadroom`** | `34,540.5` / `24,042.6` / **`10,497.9 MiB`** | `win32:GetPerformanceInfo` | `false` | Healthy (`>= 2,500 MiB`) |
| **`dedicatedVramFree`** | **`2,913 MiB`** (of `4,096 MiB`) | `nvidia-smi` | `false` | Healthy (`>= 2,400 MiB`) |
| **`sharedGpuMemory`** | `895.2 MiB` | `wmi:GPUAdapterMemory` | **`true`** | Never added to VRAM |
| **`pagefileStatus`** | `2,230 MiB` used / `18,432 MiB` allocated | `wmi:Win32_PageFileUsage` | **`true`** | Never added to RAM |

- **Admission Outcome:** `decision: "RESOURCE_BLOCKED"`, `admitted: false`, `failedConditions: ["physicalAvailRam:1239.6<1800MiB"]`.
- **Live `llama-server.exe` Inference Telemetry:** **`UNKNOWN (RESOURCE_BLOCKED — live host physicalAvailRam below 1,800 MiB provisional hard minimum)`**.

### 5.2 Empirical Python 3.14 + Hermes Sidecar Memory
Measured via `collectWindowsTelemetry({ trackedPids: [stubPid, realPyPid] })` against a loopback mock OpenAI SSE server:

| Phase | `uv` Launcher Stub (`venv\Scripts\python.exe`) | Real Python `3.14.6` Process (`Python314\python.exe`) | Combined Sidecar Total | Pivot Budget (`<= 200 MiB` RSS) |
| :--- | :--- | :--- | :--- | :--- |
| **Idle (post-`ping`)** | `4.1 MiB` WS / `0.8 MiB` Private | `175.9 MiB` WS / `161.7 MiB` Private | **`180.0 MiB` WS** / `162.5 MiB` Private | Within budget at idle |
| **Post-Turn (after 1 SSE `run_turn`)** | `4.1 MiB` WS / `0.8 MiB` Private | **`211.8 MiB` WS** / `193.7 MiB` Private | **`215.9 MiB` WS** / `194.5 MiB` Private | **EXCEEDED (`> 200 MiB`)** |

### 5.3 OS Isolation Evaluation (`evaluateWindowsOsIsolation`)
- **Mechanism:** Windows **Low-Integrity Restricted Token** (`OpenProcessToken` -> `CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)` -> `SetTokenInformation(TokenIntegrityLevel, S-1-16-4096)` -> `CreateProcessAsUserW` with redirected stdout pipe).
- **Observed Result:** **`PASS`** (`processCreated: true`, `integrityLevelVerified: true` at RID `0x1000` / `4096` `LOW`, `writeUpBlockedVerified: true` with `writeErrorCode: 13`, `sentinelUnmodified: true`, `restrictionVerified: true`).
- **Honest Boundaries:** Low-Integrity Restricted Token verifies `S-1-16-4096` + `NO_WRITE_UP` against a Medium-Integrity sentinel file, **not** network egress isolation; `sys.addaudithook` is Python-level defense-in-depth only (not a native-code sandbox); Windows Job Objects (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) provide lifecycle/cleanup only. If either `TokenIntegrityLevel` or `NO_WRITE_UP` cannot be verified, `normalizeIsolationProbeResult()` reports `INCOMPLETE` or `UNKNOWN`, never `PASS`.

---

## 6. Automated Test & Regression Results

*(All results reported strictly as tested cases, pass/fail, coverage, and known limitations; finite tests never prove zero possible bypasses.)*

| Suite | Scope & Environment | Result | Key Coverage & Limitations |
| :--- | :--- | :--- | :--- |
| **`assistant-prototype` (Phase A + Phase B)** | Sequential `node --test` across all 5 files (`prototype-lifecycle`, `resource-admission`, `resource-telemetry`, `runtime-supervisor`, `sidecar-security`) | **`40/40` PASS** | **Unit/Mocked/Loopback (`25`):** `mock-core-bridge.js` 9-tool allowlist, `PENDING_APPROVAL` + `idempotencyKey` dedup, `FORBIDDEN_ACTION`, path-jail (`..`, `.env`, `*.dpapi.json`), malformed/oversized IPC, R1-B explicit `PERSISTENT` vs `MEMORY_ONLY_TEST` audit durability + `EIO`/unwritable path fail-closed rollback; R1-A `createAuthenticatedRpcServer` rejecting premature, spoofed, timed-out, and duplicate/replayed connections; R2-1 `attachPostHandshakeLineReader` preserving coalesced & split handshake remainder exactly once; R1-C/R2-2 `normalizeIsolationProbeResult` (`INCOMPATIBLE`/`UNKNOWN`/`INCOMPLETE` including nonzero `exitCode`/`PASS`); R3-B/R3-C fail-closed on `UNKNOWN`/`FAILED` ACL without auth-file exposure or child launch; R4 failure-safe auth-file write cleanup (`RPC_AUTH_FILE_WRITE_FAILED`, partial file removed, no RPC/child started); Phase A admission/telemetry/supervisor mocks.<br>**Windows Host Integration (`15`):** Non-loopback `base_url` startup rejection, authenticated single-use `--rpc-auth-file` handshake + R2-3/R3-A live `icacls.exe` + `verifyWindowsOwnerOnlyAcl` NTFS ACL tests (verifying Owner+SYSTEM FullControl and rejecting Owner Read-only, missing `SYSTEM`, `SYSTEM` Read-only, unexpected SID `S-1-5-32-545`, Deny ACE `S-1-1-0`, inherited ACLs, and missing/malformed payloads) + post-auth spoof rejection, sealed 9-tool `ToolRegistry`, `sys.addaudithook` blocking `1.1.1.1:443`, real `AIAgent.run_conversation()` executing `gov_doc_read` -> `gov_task_submit_inbox` via `mock-core-bridge.js`, forbidden `terminal` dispatch blocked, normal shutdown `<= 5s`, duplicate-start rejection, `AbortController` abort, forced parent `SIGKILL` Job-Object cleanup (`0` orphan stub/Python PIDs), R1-C live `evaluateWindowsOsIsolation()` verifying `0x1000` Low-IL + `NO_WRITE_UP` (`PASS`).<br>**Limitation:** Inference in `sidecar-security.test.js` used a loopback mock OpenAI server; live `llama-server` inference and Step P4 empirical model measurements remain incomplete due to `RESOURCE_BLOCKED`. |
| **Existing V2 Node Regressions** | `core`, `mcp`, `desktop`, `cua-prototype` (`node --test`) | **`59/59` PASS** | Zero regressions across `GOV-P1-1..5` and `GOV-CUA-INTEGRATION-01`. |
| **`.NET 10` Desktop Tests** | `dotnet test implementation/v2/desktop/Governance.V2.Desktop.sln` | **`5/5` PASS** | Native WPF / `Governance.V2.CoreClient` unaffected. |

---

## 7. Objective Pivot Evaluation (`GOV-P2-3-PROTOTYPE-PLAN.md` §5.3)

| Pivot Criterion | Threshold / Condition | Observed Result | Triggered? |
| :--- | :--- | :--- | :--- |
| **1. Import-time coupling** | Cannot be reliably contained without brittle/invasive patches | Required stubbing `hermes_cli.main`, `load_hermes_dotenv`, `discover_builtin_tools`, `discover_plugins`, pre-seal `ToolRegistry.register` allowlist wrapper, pre-importing `agent.tool_call_batches`, `agent.tool_executor`, `tools.mcp.elicitation`, and overriding `tools.deferral.load_config` | **YES** |
| **2. Sealed 9-tool dispatch** | Cannot be demonstrated cleanly | Demonstrated and verified (`40/40` pass), though requiring 5 hidden-import workarounds | No (achieved with fragility) |
| **3. Core approval & audit** | Cannot be maintained | Maintained in mock bridge (`mock-core-bridge.js` enforces `PENDING_APPROVAL` only and fail-closed `PERSISTENT` JSONL audit; production Core integration remains `P2-1`/`P2-2` gated) | No |
| **4. Resource budget** | `sidecar RSS > 200 MiB` or laptop contention | Real Python `3.14.6` post-turn Working Set = **`211.8 MiB`** (`215.9 MiB` with `uv` stub) | **YES** |
| **5. Maintenance complexity** | Disproportionate to value for 9 tools | `471.47 MiB` / `87` packages + brittle private-module hooks + `~12 KiB` irrelevant `terminal` system prompt vs **`[ESTIMATE] ~150-LOC`** native loop | **YES** |

**Recommendation:** **PIVOT** to a minimal, zero-monkeypatch **Governance-native OpenAI-compatible tool loop** (`[ESTIMATE] ~150 LOC`, Node.js or .NET 10) talking directly to `llama-server.exe` over `127.0.0.1` and calling `Governance Core` `Command Contract v1` directly. Keep the Phase A **Resource Admission Controller** and **Windows Job Object Runtime Supervisor** as-is — both proved reliable and reusable.
