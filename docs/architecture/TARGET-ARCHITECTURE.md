# Target Architecture

**Owner:** Project Owner  
**Purpose:** Target architecture for the `GOV-P1` MVP vertical slice and post-MVP platform evolution (`GOV-P1-R6` approved; `P1-1`–`P1-3` approved, `P1-5` Desktop MVP implemented pending review).  
**Status:** `AUTHORITATIVE — GOV-P1-R6 APPROVED`  
**Last Updated:** `2026-12-17`

---

> [!IMPORTANT]
> `GOV-P1-1` (Core), `GOV-P1-2` (Local Evidence), and `GOV-P1-3` (Minimal MCP Gateway) are implemented and Owner-approved; `GOV-P1-5` (`.NET 10 WPF` Desktop Workspace MVP under `implementation/v2/desktop/`) is implemented pending review. The frozen v1 runtime remains isolated in [Legacy Architecture Map](../reset/LEGACY-ARCHITECTURE-MAP.md). Detailed contracts are in [MVP Contracts & Connectivity](MVP-CONTRACTS-AND-CONNECTIVITY.md).

## 1. MVP Vertical Slice Topology (`P1`)

```text
+-------------------------------------------------------------------+
| Governance V2 Desktop MVP (.NET 10 WPF — Direct Launch, No Login) |
|  - Dashboard | Projects | Docs | Tasks/Inbox | Evidence | MCP | Act|
+---------------------------------+---------------------------------+
                                  | Private Local Stdio Core Bridge
+---------------------------------v---------------------------------+
| Governance Core (`%LOCALAPPDATA%\Governance\v2\`)                 |
|  - Project Registry (canonical paths) & Task Inbox Validator      |
|  - Local Evidence Collector (PRESENT/ABSENT/UNKNOWN/STALE/ERROR)  |
|  - Minimal MCP Gateway (Primary: stdio via tunnel-client run --mcp.command;
|    Conditional Fallback: 127.0.0.1:<port>/mcp Streamable HTTP + OAuth)
+----------------+---------------------------------+----------------+
                 |                                 |
    Owner Approves Task               Primary: openai/tunnel-client
                 |                    (Stdio child + Outbound HTTPS 443)
                 v                    [Fallback: Cloudflare/Tailscale + OAuth 2.1]
    Antigravity Desktop Agent                      |
      (Sole Authorized Executor)                   v
                                          ChatGPT Web (Remote)
```

## 2. Trust Boundary & Migration Boundary
- **Local Trust Boundary (`ADR-007`):** Governance Desktop and Core operate inside the enrolled Windows account's trusted local boundary (`owner-desktop` channel + explicit Owner confirmation, no mandatory login screen; same-account processes share the OS SID).
- **Background-Only CUA Adapter (`GOV-CUA-INTEGRATION-01`):** Antigravity Desktop Agent may observe and test `GovernanceV2Desktop.exe` via an independent, policy-enforced stdio MCP proxy (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver`), with zero dependencies inside Governance Core or `GovernanceV2Desktop.exe`, foreground activation forbidden, and Owner approval controls blocked.
- Legacy v1 (`implementation/`) remains **frozen** and isolated from `v2` Core/Desktop modules.
- Post-MVP capabilities (multi-provider chat, role orchestration, usage telemetry, policy scheduler, optional wakeup-only extension) attach cleanly to `Governance Core` in `P2`–`P4`.
