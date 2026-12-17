# Governance V2 CUA Driver Adapter (`GOV-CUA-RESEARCH-01` / `02` / `GOV-CUA-INTEGRATION-01`)

Isolated, background-only Computer Use adapter wrapping `trycua/cua` (`cua-driver 0.76.7`, MIT License) for observing and testing `GovernanceV2Desktop.exe` (`.NET 10` WPF) without modifying Governance Core, `GOV-P1-5` Desktop source, or stealing Owner foreground focus/mouse input.

## Architecture

```text
Antigravity Desktop Agent (MCP Client)
  -> governance-cua-mcp-proxy.js (--mode background-only, OS process identity, audit log)
    -> cua-driver.exe mcp --direct (CUA_DRIVER_POLICY_FILE + CUA_DRIVER_RS_HOME)
      -> Windows UI Automation (UIA) / Win32 / PrintWindow + WGC
        -> GovernanceV2Desktop.exe (canonical executable allowlist)
```

## Modes & Policies

- `readonly` (`policies/governance-v2-readonly.yaml`): read-only UIA/capture observation.
- `restricted` (`policies/governance-v2-restricted.yaml`): controlled test-runner interaction.
- `background-only` (`policies/governance-v2-background-only.yaml`, **default Antigravity integration mode**):
  - Verifies OS process identity (`Win32_Process` `processName` + canonical `executablePath`) fail-closed (`PROCESS_IDENTITY_UNVERIFIED`).
  - Refuses `bring_to_front`, `set_window_frame`, `invoke_menu`, `delivery_mode: "foreground"`, `foreground_fallback: true`, and `scope: "desktop"|"global"`.
  - Confines `screenshot_out_file` to `--allow-screenshot-dir` (`FILESYSTEM_MUTATION_FORBIDDEN`).
  - Refuses clicks on protected Owner approval controls (`Approve Selected`, `Reject Selected`).
  - Validates every nested step in `run_steps` independently (tool allowlist, OS process identity, window ownership, background safety args, and approval protection) and blocks `app`/`window` string overrides (`STEP_TARGET_OVERRIDE_FORBIDDEN`).
  - Enforces mandatory `auditLog` configuration (`AUDIT_CONFIG_REQUIRED`), pre/post-execution audit persistence (`AUDIT_WRITE_FAILED` before driver call), `OUTCOME_UNKNOWN` terminal audit records on upstream timeout/exit/pipe/malformed failures, and fail-closed `AUDIT_DEGRADED` blocking until `recoverAuditDegraded()` succeeds.
  - Blocks unauthorized notifications (`msg.id === undefined`) in `background-only` mode (`NOTIFICATION_FORBIDDEN`).
  - Separates `COMMAND_ACCEPTED` (mutating actions) from `CONFIRMED` (request-specific fresh screenshot metadata or explicit structured `verify_state` match).
  - Excludes `get_accessibility_tree` (deprecated upstream in `cua-driver 0.76.7` and desktop-wide without `pid`/`window_id` scoping).
  - Denies `launch_app`, `kill_app`, `run_script`, `get_desktop_state`, `clipboard_*`, `install_*`, `browser_*`.

## Runtime Binary Location (Not Committed to Git)

Downloaded and SHA-256 verified outside the repository:
- Binary: `%LOCALAPPDATA%\Governance\cua-prototype\bin\v0.76.7\cua-driver.exe`
- Home: `%LOCALAPPDATA%\Governance\cua-prototype\home` (telemetry disabled)

## Tests & Acceptance Suites

```powershell
node --test implementation/v2/cua-prototype/test/cua-proxy.test.js
node implementation/v2/cua-prototype/scripts/run-integration-acceptance.mjs
```

## Owner / Administrator Audit-Degraded Recovery

If a post-execution or notification audit write fails, the proxy transitions into `AUDIT_DEGRADED_PERSISTED` (when `<auditLog>.degraded.json` is durably written) or `AUDIT_DEGRADED_PERSISTENCE_UNAVAILABLE` (when both audit append and marker write fail) and refuses all subsequent `tools/call` operations (`AUDIT_DEGRADED`). On startup, the proxy inspects **both** `<auditLog>.degraded.json` (including corrupt/inaccessible markers) and unresolved `pre_exec` IDs in `<auditLog>` so restarting never silently clears an unresolved `tools/call` incident. *(Unavoidable storage boundary: if total storage failure prevents both notification-refusal audit append and marker write, no on-disk artifact exists for a subsequent fresh process to detect that notification-only incident.)*

1. Restore disk space or permissions on the configured audit log path.
2. Run the explicit administrative CLI recovery command (not exposed as an MCP tool or notification):
```powershell
node implementation/v2/cua-prototype/src/governance-cua-mcp-proxy.js --recover-audit-degraded --audit-log "$env:LOCALAPPDATA\Governance\cua-prototype\audit\proxy-audit.jsonl"
```
3. Verify the command outputs `"status":"RECOVERED"` (or `"NO_INCIDENT_PRESENT"` if clean; `"RECOVERY_BLOCKED"` preserves all evidence untouched):
   - **Complete Raw Evidence Preservation:** Corrupt markers up to `MAX_CORRUPT_MARKER_BYTES` (`65,536` bytes / 64 KiB) are preserved in full as `markerRawBase64` (`markerRawEncoding: "base64"`) with round-trip SHA-256 verification before recovery proceeds; oversized markers return `RECOVERY_BLOCKED` (`INCIDENT_MARKER_TOO_LARGE`).
   - **Crash-Safe Recovery Ordering & Windows Durability Boundary:** `appendAndSyncRecord()` executes `openSync` -> `writeSync` -> `fsyncSync` (`FlushFileBuffers` on Windows) -> `closeSync` *before* `unlinkSync(<auditLog>.degraded.json)`. If write, `fsyncSync`, or evidence verification fails, `RECOVERY_BLOCKED` is returned and the original marker is retained untouched. *(Windows limitation: `fsyncSync` flushes file data/metadata via `FlushFileBuffers`, while NTFS directory-entry metadata for the subsequent `unlinkSync` is not separately fsynced.)*

*Late & Unknown Upstream Responses:* Timed-out client and internal `_refreshWindows()` IDs are tracked in a bounded `expiredRequests` table; late or unknown responses are never forwarded to the MCP client, and 3 repeated unknown response IDs terminate the stream (`UPSTREAM_PROTOCOL_ANOMALY`).

*Notification Audit Boundary:* `notifications/initialized` and `notifications/cancelled` are protocol-level lifecycle notifications intentionally outside operation audit coverage; all other notifications are refused (`NOTIFICATION_FORBIDDEN`), never forwarded, and audited (degrading the proxy if audit persistence fails).

