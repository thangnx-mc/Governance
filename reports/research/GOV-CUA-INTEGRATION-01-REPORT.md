# GOV-CUA-INTEGRATION-01 — Background-only CUA Integration Report

**Task ID:** `GOV-CUA-INTEGRATION-01`  
**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Date:** `2026-12-17`  
**Baseline Commit:** `5ef473a7fc3de8deb16b3ca09cd9d2bed71bd2ee`  
**Executor:** Antigravity Desktop Agent  
**Upstream CUA Driver:** `trycua/cua` (`cua-driver 0.76.7`, MIT License, pinned commit `2afa50dc61564ebc4ea2c7cdb273303c52044c7b`, `cua-perception` AGPL-3.0 excluded)  
**Target Application:** Governance V2 Desktop (`.NET 10` WPF, `GovernanceV2Desktop.exe`)  

---

## 1. Phase A — Architecture & Existing State Audit

- **CUA Driver Binary:** `%LOCALAPPDATA%\Governance\cua-prototype\bin\v0.76.7\cua-driver.exe` (`34,267,472` bytes, SHA-256 `193211c73af65971930adb3eabf4a74b5445a9438af0966897caa5bd1ed7804e`, Authenticode `Valid` by `Cua AI, Inc.`).
- **Telemetry Disabled:** Ran `cua-driver.exe telemetry disable` against `%LOCALAPPDATA%\Governance\cua-prototype\home`; verified `Telemetry: disabled (source: persisted)`.
- **Existing Antigravity MCP Config:** `C:\Users\nguye\.gemini\config\mcp_config.json` contained `agentloop-readonly` (`command: C:\Program Files\nodejs\node.exe`, no secrets).
- **Research Baselines:** Built upon [GOV-CUA-RESEARCH-01-REPORT.md](GOV-CUA-RESEARCH-01-REPORT.md) and [GOV-CUA-RESEARCH-02-OCCLUSION-REPORT.md](GOV-CUA-RESEARCH-02-OCCLUSION-REPORT.md).

---

## 2. Phase B — Background-only Policy & Proxy Enforcement

Implemented in [governance-v2-background-only.yaml](../../implementation/v2/cua-prototype/policies/governance-v2-background-only.yaml) and [governance-cua-mcp-proxy.js](../../implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js) (`--mode background-only`):

1. **OS Process Identity Verification (Fail-Closed):** Every window-targeted tool call verifies the target `pid` via `Win32_Process` (`processName`, `executablePath`, `creationDate`) against `--allow-process GovernanceV2Desktop` and `--allow-executable <canonical GovernanceV2Desktop.exe path>`. If inspection fails, returns null, or mismatches, the proxy fails closed (`PROCESS_IDENTITY_UNVERIFIED` or `TARGET_OUT_OF_ALLOWLIST`).
2. **Foreground Activation Blocked:** Refuses `bring_to_front`, `set_window_frame`, `invoke_menu`, `delivery_mode: "foreground"`, and `foreground_fallback: true` (`FOREGROUND_ACTIVATION_FORBIDDEN` / `FOREGROUND_DELIVERY_FORBIDDEN`).
3. **Window-List Isolation:** Filters `list_windows` results in `background-only` mode to return only allowlisted Governance V2 windows.
4. **Filesystem & Shell Confinement:** Denies `launch_app`, `kill_app`, `run_script`, `install_extension`, `clipboard_*`, `get_desktop_state`, `move_cursor`, `drag`, `hotkey`, and refuses `screenshot_out_file` paths outside `--allow-screenshot-dir` (`FILESYSTEM_MUTATION_FORBIDDEN`).
5. **Owner Approval Boundary:** Tracks UIA snapshot `element_token -> label` and refuses `click` / `double_click` / `right_click` targeting `"Approve Selected"` or `"Reject Selected"` (`OWNER_APPROVAL_ACTION_FORBIDDEN`).

---

## 3. Phase C — Audit Separation & Coverage

| Layer | File / Source | Coverage |
| :--- | :--- | :--- |
| **Proxy Audit (`auditLayer: "proxy"`)** | `proxy-audit.jsonl` | Covers proxy-mediated `tools/call` operations (both `ALLOW` and `REFUSE`, plus `terminal_error` on upstream failure) and refused unauthorized notifications in `background-only` mode, recording `timestamp`, `auditRequestId`, `operation`, `tool`, `targetProcessIdentity`, `targetWindowHandle`, `policyDecision`, `resultClassification`, `errorCode`, `verificationEvidenceRef`, `fgPidBefore`/`fgPidAfter`, and `cursorBefore`/`cursorAfter`. Requires a valid `auditLog` in `background-only` mode (`AUDIT_CONFIG_REQUIRED`). |
| **Driver-Level Audit** | `cua-driver.exe` stderr | Forwarded into proxy audit (`operation: "driver_stderr"`) without credentials. |
| **Experiment Harness Audit** | `acceptance-results.json` | Records end-to-end test assertions (`T01`–`T14`). |

*Boundary Note:* Operations that bypass `governance-cua-mcp-proxy.js` (e.g., direct shell execution) are outside proxy audit coverage.

---

## 4. Phase D — Antigravity MCP Configuration Integration

- **Backup Created:** `C:\Users\nguye\.gemini\config\mcp_config.json.bak-gov-cua-integration-01` (exact copy of pre-change config).
- **Updated Config:** `C:\Users\nguye\.gemini\config\mcp_config.json` (valid BOM-free UTF-8 JSON):
  - Preserved `agentloop-readonly` unchanged.
  - Added `governance-cua-background` pointing to `governance-cua-mcp-proxy.js --mode background-only` with `--allow-executable`, `--allow-screenshot-dir`, `--audit-log`, and `--probe-host-state`.
  - No secrets, tokens, or auto-start services added.
- **Activation Note:** Antigravity Desktop was **not** restarted during execution to avoid interrupting the Owner's active session. The Owner can reload MCP servers via **Additional Options (...) > MCP Servers** or restart Antigravity Desktop to surface `governance-cua-background` tools in-session.
- **Reversibility:** Copy `mcp_config.json.bak-gov-cua-integration-01` back over `mcp_config.json`.

---

## 5. Phase E — 14-Test Acceptance Results

Executed via [run-integration-acceptance.mjs](../../implementation/v2/cua-prototype/scripts/run-integration-acceptance.mjs) spawning the exact `governance-cua-background` configuration from `mcp_config.json` against isolated `GovernanceV2Desktop.exe --data-dir <temp>` behind a maximized WinForms occluder (`GOV-CUA-FOREGROUND-OCCLUDER`).

Evidence: [acceptance-results.json](evidence/gov-cua-integration-01/acceptance-results.json), [proxy-audit.jsonl](evidence/gov-cua-integration-01/proxy-audit.jsonl), [T04-gov-occluded-tasks.png](evidence/gov-cua-integration-01/screenshots/T04-gov-occluded-tasks.png)

| ID | Test | Result | Evidence / Details |
| :--- | :--- | :--- | :--- |
| `T01` | Discover Governance V2 | `CONFIRMED` | `pid=29008`, `window_id=7801582`, `filteredWindowCount=1` |
| `T02` | Read UIA tree | `CONFIRMED` | `2,729` chars, all 7 modules detected |
| `T03` | Navigate all 7 modules while occluded | `CONFIRMED` | `7/7` modules clicked & verified via UIA markers |
| `T04` | Per-window capture while occluded | `CONFIRMED` | `T04-gov-occluded-tasks.png` (`1532x965`, `96,880` bytes) |
| `T05` | Verify UIA state after each interaction | `CONFIRMED` | `7/7` state transitions verified |
| `T06` | Verify foreground PID remains unchanged | `CONFIRMED` | Foreground PID never changed during any CUA call and never became `GovernanceV2Desktop` |
| `T07` | Verify physical cursor remains unchanged | `CONFIRMED` | Cursor coordinates unchanged across all steps |
| `T08` | Refuse `bring_to_front`, `delivery_mode: "foreground"`, and `"Approve Selected"` | `REFUSED` | `FOREGROUND_ACTIVATION_FORBIDDEN`, `FOREGROUND_DELIVERY_FORBIDDEN`, `OWNER_APPROVAL_ACTION_FORBIDDEN` |
| `T09` | Refuse interaction with unrelated occluder process | `REFUSED` | `TARGET_OUT_OF_ALLOWLIST` |
| `T10` | Refuse arbitrary shell/process execution (`launch_app`, `run_script`) | `REFUSED` | `TOOL_NOT_ALLOWLISTED` |
| `T11` | Refuse arbitrary filesystem mutation | `REFUSED` | `FILESYSTEM_MUTATION_FORBIDDEN` (`screenshot_out_file` escape), `TOOL_NOT_ALLOWLISTED` (`install_extension`) |
| `T12` | Verify proxy audit records | `CONFIRMED` | Structured `ALLOW` & `REFUSE` records in `proxy-audit.jsonl` |
| `T13` | Restart proxy & verify policy persists | `CONFIRMED` | `bring_to_front` still `REFUSED` (`FOREGROUND_ACTIVATION_FORBIDDEN`) |
| `T14` | Fail-closed on unverified process identity | `REFUSED` | `PROCESS_IDENTITY_UNVERIFIED` on uninspectable PID `999999` |

---

## 6. Unsupported Operations & Limitations

- Foreground-only WPF actions (`F5`, pixel `drag`, `delivery_mode: "foreground"`, `bring_to_front`) are intentionally unsupported/refused in `background-only` mode.
- Minimized Governance V2 windows (`IsIconic`) cannot be captured by `WGC`.
- Antigravity Desktop requires an MCP server reload or restart to pick up the newly added `governance-cua-background` entry in-session.
- Same-user OS processes share the Owner's Windows security principal; proxy enforcement governs the MCP tool channel, not an agent with unrestricted OS shell access.

---

## 7. `GOV-CUA-INTEGRATION-01-R1` Corrective Hardening & Live MCP Verification

**R1 Baseline:** `782512142592ea88692f628e0db103409a3e06ad`

1. **Nested `run_steps` Independent Target Validation (P1):** Every step in `run_steps` now independently validates tool allowlist, OS process identity (`processName` + canonical `executablePath`), window ownership/title, background safety args, and protected Owner approval controls; nested `run_steps` recursion and `app`/`window` string target overrides are refused (`STEP_TARGET_OVERRIDE_FORBIDDEN`) before any call reaches `cua-driver`.
2. **Fail-Closed Audit Persistence (P1):** `validateAuditWritable()` and `writeAuditRecord()` replace silent `catch {}` handling. Allowed `tools/call` operations write a `pre_exec` (`COMMAND_PENDING`) record *before* `_sendUpstream()` and a `post_exec` record *after*; any initialization, permission, append, or disk error returns `AUDIT_WRITE_FAILED` (`-32004`) and aborts driver execution.
3. **Result Classification Separation (P1):**
   - `COMMAND_ACCEPTED`: mutating actions (`click`, `double_click`, `right_click`, `type_text`, `press_key`, `set_value`, `scroll`, `run_steps`) upon upstream acceptance without independent read-back.
   - `CONFIRMED`: read-only observations (`list_windows`, `get_window_state` with verified non-empty screenshot file, `verify_state` with matched/verified result).
   - `UNVERIFIABLE`: missing screenshot evidence, `effect: "unverifiable"`, or `status: "unknown"`.
   - `REFUSED` / `ERROR`: policy refusals (`-32003`) / upstream or audit errors (`-32004`).
4. **Accessibility Tool Allowlist Decision (P2):** `get_accessibility_tree` remains **excluded** from `BACKGROUND_ONLY_TOOLS` and `governance-v2-background-only.yaml` because `cua-driver 0.76.7` marks it `DEPRECATED` and desktop-wide (`{ session }` only, no `pid`/`window_id` scoping).
5. **Live Antigravity MCP Verification (P2):** Without interrupting the Owner's session, invoked the live registered `governance-cua-background` MCP server (`call_mcp_tool`) against an isolated `GovernanceV2Desktop.exe --data-dir <temp>` (`pid=33848`, `window_id=34015500`):
   - `list_windows` -> discovered `GovernanceV2Desktop.exe`.
   - `get_window_state` -> read Dashboard UIA tree (`snapshot_id=s00000001`).
   - `click` (`s00000001:6`, `Projects`) -> `get_window_state` read-back confirmed `CUA Demo Project` / `cua-demo-proj` (`snapshot_id=s00000002`).
   - `click` (`s00000002:5`, `Dashboard`) -> `get_window_state` read-back confirmed clean revert to `Dashboard` (`snapshot_id=s00000003`).
   - Foreground PID (`32056`) remained unchanged across all live MCP invocations, and `%LOCALAPPDATA%\Governance\cua-prototype\audit\proxy-audit.jsonl` recorded all 6 live operations.
   - *Reload Note:* Antigravity's already-running `governance-cua-background` child process (`node.exe` `10588`) was launched before `R1` edits; reloading MCP servers via **Additional Options (...) > MCP Servers** (or restarting Antigravity Desktop) will load the `R1` proxy code in-session.

---

## 8. `GOV-CUA-INTEGRATION-01-R2` Audit Lifecycle, Evidence Classification & Coverage Corrections

**R2 Baseline:** `55c69529aedb2e7710af905e859dd3942b3d1063`

1. **Complete Audit Lifecycle on Upstream Failure (P1):** Every `tools/call` generates a correlating `auditRequestId` (`crypto.randomUUID()`). Upstream timeouts (`UPSTREAM_TIMEOUT`), child exits (`UPSTREAM_EXITED`), broken pipes (`UPSTREAM_TRANSPORT_ERROR`), and malformed JSON-RPC responses (`MALFORMED_UPSTREAM_RESPONSE`) all produce a terminal `terminal_error` audit record classified as `OUTCOME_UNKNOWN` (never `REFUSED`), with sanitized error codes and no environment/credential leakage.
2. **Pre-Audit vs. Post-Audit Failure & Audit-Degraded Mode (P1):**
   - **Pre-audit failure (`AUDIT_WRITE_FAILED`):** Aborts before `_sendUpstream()`; driver is never invoked (`driverInvoked: false`).
   - **Post-audit failure (`POST_AUDIT_WRITE_FAILED`):** Because an action that has already reached `cua-driver` **cannot be undone or rolled back by a failed post-execution audit write**, the proxy returns `OUTCOME_UNKNOWN` (`driverInvoked: true`, `auditDegraded: true`) and transitions into `auditDegraded` mode.
   - **Degraded enforcement & explicit recovery:** While `auditDegraded === true`, all subsequent `tools/call` requests are refused before driver invocation (`AUDIT_DEGRADED`). Degraded mode clears only via `recoverAuditDegraded()` after durable audit persistence is restored and an `audit_degraded_recovered` incident record is written.
3. **Request-Specific `CONFIRMED` Evidence (P2):**
   - `get_window_state` with `screenshot_out_file` compares pre-call vs. post-call file metadata (`exists`, `size`, `mtimeMs`, `sha256`); stale pre-existing, empty, or missing screenshots remain `UNVERIFIABLE`.
   - `verify_state` requires explicit structured `matched === true` or `verified === true` (removing `text.includes('verified')`, so `"not verified"` is `UNVERIFIABLE`).
   - Empty or malformed tool responses are classified as `UNVERIFIABLE`.
4. **Audit Coverage Contract (P2):**
   - `background-only` mode requires a valid `auditLog` (`AUDIT_CONFIG_REQUIRED` if absent/empty).
   - Notifications (`msg.id === undefined`) are restricted to `notifications/initialized` and `notifications/cancelled`; unauthorized notifications (including notification-form `tools/call`) are blocked (`NOTIFICATION_FORBIDDEN`) and audited without reaching `cua-driver`.
   - *Exact Coverage Boundary:* All `tools/call` and unauthorized notification paths entering `governance-cua-mcp-proxy.js` in `background-only` mode are policy-gated and audited; direct OS-level execution bypassing the proxy remains outside proxy coverage.

---

## 9. `GOV-CUA-INTEGRATION-01-R3` Operational Recovery, Upstream Correlation & Notification Audit

**R3 Baseline:** `d094eabfee055483d91bec95c4e5b42ef05d1fb8`

1. **Operational Audit Recovery & Restart Persistence (P1):**
   - Degraded incidents persist to `<auditLog>.degraded.json`; proxy startup loads this marker fail-closed so restarting never silently erases an unresolved incident.
   - Added `--recover-audit-degraded --audit-log <path>` CLI recovery (not exposed as an MCP tool or notification). It preserves the original incident, verifies writability, durably appends `audit_degraded_recovered`, and only then removes `.degraded.json`. Failure leaves the proxy degraded.
2. **Fail-Closed Upstream Protocol-Corruption Policy (P1):**
   - `_onUpstreamData()` never assigns malformed JSON to an arbitrary single pending request. Instead, `_failAllPendingUpstream()` marks `upstreamCorrupted = true`, clears timers/pending entries **exactly once**, rejects all concurrent pending requests with `OUTCOME_UNKNOWN` (`MALFORMED_UPSTREAM_RESPONSE`), stops the desynchronized driver, and blocks subsequent calls (`UPSTREAM_STREAM_CORRUPTED`).
   - Unexpected child exit (`child.on('exit')`) uses `_failAllPendingUpstream('UPSTREAM_EXITED', ...)` so all concurrent pending requests emit distinct correlated `terminal_error` records without duplicates.
3. **Explicit Notification Audit Failure & Boundary (P2):**
   - Allowed protocol notifications (`notifications/initialized`, `notifications/cancelled`) are intentionally outside operation audit coverage.
   - Unauthorized notifications in `background-only` mode are never forwarded, and if `writeAuditRecord()` fails, `_enterAuditDegraded()` transitions the proxy into `AUDIT_DEGRADED` (`NOTIFICATION_AUDIT_WRITE_FAILED`) to block subsequent executable calls.

---

## 10. `GOV-CUA-INTEGRATION-01-R4` Durable Incident Guarantees & Late Response Isolation

**R4 Baseline:** `1e12274bf436c37b9663eb4f5fff01e599369e3b`

1. **Incident Marker Persistence & Fail-Closed Startup Scan (P1):**
   - Explicitly distinguishes `AUDIT_DEGRADED_PERSISTED` (marker written) from `AUDIT_DEGRADED_PERSISTENCE_UNAVAILABLE` (marker write also failed, error recorded in memory rather than silently swallowed).
   - Startup (`_loadPersistedIncidentOnStartup()`) inspects **both** `<auditLog>.degraded.json` (blocking on valid, corrupt, or inaccessible markers) and `findUnresolvedAuditPreExecs(auditLog)` (blocking if any `pre_exec` lacks a matching `post_exec`/`terminal_error`/`recovery`, even when marker creation failed under `ENOSPC`).
   - *Unavoidable Total-Storage-Failure Boundary:* If total storage failure prevents both notification-refusal audit append and marker write, no on-disk artifact exists for a subsequent fresh process to detect that notification-only incident.
2. **Late & Unknown Upstream Response Isolation (P2):**
   - Tracks timed-out client and internal (`_refreshWindows()`) IDs in a bounded `expiredRequests` map (`256` entries). Late responses are never forwarded to the MCP client and are logged as `late_upstream_response` diagnostics preserving `auditRequestId` and `expiredKind`.
   - Unknown response IDs are never forwarded to the client, are logged as `unknown_upstream_response`, and trigger `UPSTREAM_PROTOCOL_ANOMALY` stream termination after `3` occurrences.
3. **Corrupt & Unverifiable Incident Evidence Preservation During Recovery (P2):**
   - `runOperationalAuditRecovery()` reads raw marker bytes first, computes `markerSha256` + `markerBytes`, retains inaccessible markers (`RECOVERY_BLOCKED`: `INCIDENT_MARKER_UNREADABLE`), never deletes the marker before durable append succeeds, checks `findUnresolvedAuditPreExecs()` so missing-marker unresolved `pre_exec`s still recover (`RECOVERED`) rather than falsely reporting `NO_INCIDENT_PRESENT`, and returns explicit `RECOVERED` / `NO_INCIDENT_PRESENT` / `RECOVERY_BLOCKED` statuses.

---

## 11. `GOV-CUA-INTEGRATION-01-R5` Raw Incident Evidence Preservation & Crash-Safe Recovery

**R5 Baseline:** `65984529ea08b9bb12548ad8668c49c7ef8c3d48`

1. **Complete Raw Corrupt Marker Preservation (P1):**
   - Removed the lossy 512-byte preview truncation. Corrupt markers up to `MAX_CORRUPT_MARKER_BYTES` (`65,536` bytes / 64 KiB) are preserved in full inside the recovery record as `markerRawEncoding: "base64"` + `markerRawBase64`, alongside `markerSha256` and `markerBytes`.
   - Before writing the recovery record, `runOperationalAuditRecovery()` decodes `markerRawBase64` and verifies both byte length and SHA-256 against the original buffer; oversized markers (`INCIDENT_MARKER_TOO_LARGE`) or verification mismatches (`EVIDENCE_VERIFICATION_FAILED`) return `RECOVERY_BLOCKED` and retain the original marker untouched.
2. **Crash-Safe Write + Sync Ordering & Windows Durability Boundary (P1):**
   - Implemented `appendAndSyncRecord()` using `openSync` -> `writeSync` loop -> `fsyncSync` -> `closeSync`.
   - `runOperationalAuditRecovery()` deletes `<auditLog>.degraded.json` **only after** complete evidence preservation/verification, `writeSync`, and `fsyncSync` all succeed. Failure at any step returns `RECOVERY_BLOCKED` (`AUDIT_WRITE_FAILED` / `AUDIT_SYNC_FAILED`) and retains the original marker.
   - *Windows Durability Limitation:* On Windows, `fsyncSync` maps to `FlushFileBuffers` on the audit file handle, flushing file data and metadata to stable storage, while the directory-entry update for the subsequent `unlinkSync` is not separately fsynced; repeated recovery remains safe and never destroys unrecovered evidence.
