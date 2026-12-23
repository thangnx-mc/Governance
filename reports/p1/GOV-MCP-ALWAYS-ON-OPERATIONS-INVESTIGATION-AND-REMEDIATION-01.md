# GOV-MCP-ALWAYS-ON-OPERATIONS-INVESTIGATION-AND-REMEDIATION-01

**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline Commit:** `705589a149341d3e5072564241e6e5447ca4a1b3`  
**Report Date:** `2026-12-23`  
**Phase 1 Status:** `IMPLEMENTATION COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE` *(not closed)*  
**Phase 2 Status:** `ON HOLD — PROPOSED / NOT AUTHORIZED` (`DEC-013`)  
**Task Verdict:** **`REMEDIATION COMPLETE — CHATGPT RUNTIME VERIFICATION BLOCKED`**

---

## 1. Proven Shutdown Root Cause & Full Process Lifecycle Timeline

### Proven Shutdown Cause (`[FACT]`)
- **Primary Cause:** The MCP endpoint was **never** registered or run as a persistent Windows service or Scheduled Task. It was launched solely as an interactive Agent background daemon (`run-e2e-https-session.js` in `task-12858` and `task-12945`) using an ephemeral Cloudflare Quick Tunnel (`*.trycloudflare.com`), and was **explicitly terminated at `2026-12-23T09:51:22Z`** (`manage_task` `kill` on `task-12945`, which called `supervisor.stop()` / `server.stop()`).
- **Secondary Recovery Gap (`[FACT]`):** No OS service, Scheduled Task, watchdog, or health-freshness check existed to restart MCP after daemon termination, terminal closure, logoff, or reboot. `https-tunnel-supervisor.js` also capped retries at `maxRetries = 3`, lacked jitter, and had no zombie-tunnel detection.

### Process Lifecycle Timeline (`2026-12-22` – `2026-12-23`)
| Timestamp (UTC) | Event | Provenance |
|---|---|---|
| `2026-12-22T21:51:09Z` | Initial E2E session started (`run-e2e-https-session.js`) | `live-e2e-trace.jsonl` |
| `2026-12-23T07:34:06Z` | `task-12858` started (`LOCAL_PORT=58104`) | `task-12858.log` |
| `2026-12-23T09:02:32Z`–`09:02:52Z` | ChatGPT Web executed `list_projects`, `read_project_file` (`{}`), `submit_task_inbox` (`GOV-E2E-2`) | `live-e2e-trace.jsonl`, `inbox.json` |
| `2026-12-23T09:16:46Z` | `task-12858` cancelled after `fileText` fix; `task-12945` started (`LOCAL_PORT=54562`) | Conversation task log |
| `2026-12-23T09:49:22Z` | ChatGPT Web re-tested `read_project_file` (`200 OK`, `13,527` bytes) | `live-e2e-trace.jsonl` |
| `2026-12-23T09:51:22Z` | `task-12945` explicitly cancelled during `WP-1.4` closure (`CLOUDFLARED_COUNT=0`) | Conversation task log |
| `2026-12-23T11:47:00Z` | Host audit confirmed `0` Governance scheduled tasks, `0` services, `0` `~/.cloudflared` Named Tunnel credentials, `0` `tailscale` | Host inspection |

---

## 2. Always-On Architecture Gap Matrix & Before/After Architecture

| Requirement | Before (`705589a`) | After (`HEAD`) |
|---|---|---|
| **Auto-start & survive terminal/Agent exit** | Manual `run-e2e-https-session.js` child process | [install-mcp-service.ps1](../../implementation/v2/mcp/packaging/install-mcp-service.ps1) registers `GovernanceV2McpService` Scheduled Task + detached [mcp-service-runner.js](../../implementation/v2/mcp/src/mcp-service-runner.js) |
| **Duplicate process prevention** | None for service runner | Atomic `wx` lockfile `mcp-service.lock` with live PID check (`DUPLICATE_SERVICE_INSTANCE`) & stale-lock reclamation |
| **Retry policy** | `maxRetries = 3` (exhausts after 3 transient drops) | `persistent: true` (`Infinity` transient retries), bounded exponential backoff (`maxBackoffMs = 60s`) + jitter; permanent config errors (`PERMANENT_CONFIG_ERROR`) halt cleanly |
| **Zombie tunnel detection** | None | [mcp-watchdog.js](../../implementation/v2/mcp/src/mcp-watchdog.js) probes local + public `/.well-known/oauth-*` and triggers `supervisor.restart('zombie_tunnel_detected')` |
| **Health dimensions & stale detection** | Single `tunnelState`/`connectionHealth`, no freshness check | [mcp-health.js](../../implementation/v2/mcp/src/mcp-health.js) schema v2 (`SERVICE_RUNNING`, `LOCAL_MCP_HEALTHY`, `TUNNEL_CONNECTED`, `PUBLIC_ENDPOINT_HEALTHY`, `CHATGPT_WEB_VERIFIED`) + `STALE` detection in [core-desktop-bridge.js](../../implementation/v2/desktop/bridge/core-desktop-bridge.js) |
| **Stable endpoint & credential secrecy** | Ephemeral Quick Tunnel only | Named Tunnel (`TUNNEL_TOKEN` via DPAPI `CurrentUser` + `Owner + SYSTEM` ACL `mcp-tunnel-token.dpapi.json`, zero CLI args) |

---

## 3. Windows Service Identity & Credential Security Analysis

- **Why `LocalSystem` Was Rejected (`[FACT]`):** `oauth-store.js` and `mcp-tunnel-token.dpapi.json` use `ProtectedData.Protect(..., DataProtectionScope.CurrentUser)` and `CurrentUser + SYSTEM` NTFS ACLs (`owner-sid.js`). Running the service as `LocalSystem` cannot decrypt Owner-protected DPAPI blobs and breaks the Owner SID trust boundary.
- **Chosen Identity:** The Scheduled Task (`GovernanceV2McpService`) runs under the **Owner's Windows user identity** (`LEGION15IAH7\nguye`, `S-1-5-21-2312461299-2908483082-334141820-1001`) at `Limited` run level (`Interactive` logon by default for non-elevated hosts; optional `-SystemStartup` flag when run elevated for `AtStartup`), preserving DPAPI `CurrentUser`, `Owner + SYSTEM` ACLs, and loopback `127.0.0.1` binding.

---

## 4. Stable Endpoint Configuration & Owner Provisioning Procedure

Because this machine currently has no `~/.cloudflared` Named Tunnel credentials (`CLOUDFLARED_DIR_EXISTS=False`, `IS_ADMIN=False`) and secrets are never placed in chat/Git, the Owner provisions the stable Named Tunnel locally:

1. Provision DPAPI-encrypted token & stable origin (interactive hidden prompt, zero CLI/log exposure):
   ```powershell
   powershell -ExecutionPolicy Bypass -File implementation\v2\mcp\packaging\install-mcp-service.ps1 -Action ProvisionToken -PublicOrigin "https://mcp.example.com"
   ```
2. Install and start the persistent Scheduled Task:
   ```powershell
   powershell -ExecutionPolicy Bypass -File implementation\v2\mcp\packaging\install-mcp-service.ps1 -Action Install -TunnelMode named -PublicOrigin "https://mcp.example.com"
   powershell -ExecutionPolicy Bypass -File implementation\v2\mcp\packaging\install-mcp-service.ps1 -Action Start
   ```
3. Verify independently of ChatGPT:
   ```powershell
   powershell -ExecutionPolicy Bypass -File implementation\v2\mcp\packaging\install-mcp-service.ps1 -Action Verify
   ```

---

## 5. Recovery & Failure-Injection Test Matrix (17 Scenarios)

All `17` scenarios are verified in [mcp-always-on.test.js](../../implementation/v2/mcp/test/mcp-always-on.test.js):

| # | Scenario | Verification Method | Result |
|---|---|---|---|
| 1–5 | HTTP crash/restart, tunnel crash, non-zero exit (`1`), transient spawn error (`ECONNRESET`), `>3` retry exhaustion prevention | Controlled mock + real local HTTP restarts (`Always-On 1–5`, `16–17`) | **PASS** |
| 6–8 | Network outage, zombie tunnel (process alive + public unreachable → restart), local origin down | Watchdog `probeOnce()` injection (`Always-On 6–8`) | **PASS** |
| 9–10 | Windows reboot/logoff Scheduled Task lifecycle | **Real OS Scheduled Task** `Install`/`Status`/`Uninstall` (`GovernanceV2McpServiceTest`) | **PASS** *(see §7)* |
| 11–12 | Duplicate service startup blocked (`DUPLICATE_SERVICE_INSTANCE`) & graceful stop (`mcp-service.stop`) | **Real detached Windows process** surviving parent PowerShell exit (`Always-On Real Windows Lifecycle`) | **PASS** |
| 13–15 | Stale `mcp-health.json` (`STALE`), corrupt `mcp-health.json` (`DEGRADED`), missing/invalid Named Tunnel credential (`PERMANENT_CONFIG_ERROR`) | Real bridge dispatcher + supervisor stderr injection (`Always-On 12–15`) | **PASS** |
| 16–17 | OAuth refresh token & stable `aud` validation after server restart on same port | Real HTTP OAuth + `tools/list` across restart (`Always-On 16–17`) | **PASS** |

---

## 6. Regression, Security & Protected-State Evidence

- **Sequential Node Suites (`8/8` suites, `97/97` passed, exit `0`)** — [node-suites-log.txt](evidence/phase-1/node-suites-log.txt):
  - `cua-proxy.test.js` (`17/17`), `core-foundation.test.js` (`17/17`), `evidence-collector.test.js` (`13/13`), `mcp-gateway.test.js` (`11/11`), `mcp-http-adapter.test.js` (`15/15`), `mcp-always-on.test.js` (`6/6`), `desktop-bridge.test.js` (`4/4`), `installer-rollback.test.js` (`14/14`).
- **Official `@modelcontextprotocol/sdk@1.25.2` Harness:** `SDK_COMPAT_HARNESS_PASSED=True` (`9/9` tools) — [sdk-compat-harness-log.txt](evidence/phase-1/sdk-compat-harness-log.txt).
- **`.NET 10` Release Build & xUnit:** `0` warnings, `0` errors; `11/11` passed — [dotnet-release-log.txt](evidence/phase-1/dotnet-release-log.txt).
- **Security & Protected-State Scan:** `CORE_SRC_DIFF_COUNT=0`, `LEGACY_BROKER_DIFF_COUNT=0`, `LEGACY_DESKTOP_DIFF_COUNT=0`, `PHASE_2_SPEC_DIFF_COUNT=0`, `EVIDENCE_AND_SRC_SECRET_SCAN_MATCH_COUNT=0`, `CLOUDFLARED_RUNNING_COUNT=0` — [security-and-protected-state-log.txt](evidence/phase-1/security-and-protected-state-log.txt).

---

## 7. Actual ChatGPT Runtime Results & Remaining Limitations

- **Actual ChatGPT Runtime Status:** **`CHATGPT RUNTIME VERIFICATION BLOCKED`**. No Cloudflare Named Tunnel credentials (`~/.cloudflared` or `mcp-tunnel-token.dpapi.json`) exist on this host yet, and no Owner-authenticated ChatGPT Web connector session was run on `HEAD`.
- **Windows Logon/Reboot Limitation:** Under non-elevated `IS_ADMIN=False`, `install-mcp-service.ps1` registers an `AtLogOn` / `Interactive` Scheduled Task (`GovernanceV2McpServiceTest` verified `Install`/`Status`/`Uninstall` on Windows). Full `AtStartup` (pre-logon / survive-logoff) requires running `-Action Install -SystemStartup` once from an elevated Administrator PowerShell prompt, and an actual physical machine reboot was not executed in this session.

---

## 8. Independent Reviewer Verdict

- **Independent Always-On Operations Reviewer (`476f8f78-e801-443f-b70d-980a75cc7645`):** **`CONDITIONAL PASS`** *(Implementation, `8/8` Node suites `97/97`, `SDK` harness, `.NET 10` Release `11/11`, real detached Windows process lifecycle, and real Scheduled Task `Install`/`Status`/`Uninstall` verified; actual ChatGPT Web runtime and physical reboot/`AtStartup` `S4U` + DPAPI verification remain `BLOCKED`/unexecuted).* Minor finding (`install-mcp-service.ps1` `-SystemStartup` `-LogonType S4U`) remediated before commit.
