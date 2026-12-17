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
| **Proxy Audit (`auditLayer: "proxy"`)** | `proxy-audit.jsonl` | Covers **100%** of proxy-mediated `tools/call` operations (both `ALLOW` and `REFUSE`), recording `timestamp`, `operation`, `tool`, `targetProcessIdentity`, `targetWindowHandle`, `policyDecision`, `resultClassification`, `errorCode`, `verificationEvidenceRef`, `fgPidBefore`/`fgPidAfter`, and `cursorBefore`/`cursorAfter`. |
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
