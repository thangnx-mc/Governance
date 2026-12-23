# MCP Access Policy

**Owner:** Project Owner  
**Purpose:** Define the interim Git-only boundary and the target permission model for the Governance MCP Gateway.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-23`

---

## 1. Current Implementation Status (`GOV-P1-3`, `GOV-CUA-INTEGRATION-01`, & `DEC-020`)
- **Local MCP Gateway & Stdio Server (`implementation/v2/mcp/`):** Implemented, tested, and **`OWNER APPROVED`** (`GOV-P1-3` / `R1`–`R3`, `5b0e74ceaebd4d3a7ea58cb3d3fb89c1a318df45`).
- **Feasibility (`GOV-P1-0`, `DEC-020`):** **`FEASIBILITY APPROVED — OWNER ACCEPTED`** (ChatGPT Free custom HTTPS MCP verified; subscription-tier independent; OpenAI Secure MCP Tunnel optional).
- **External Connectivity (`GOV-P1-4` in `Phase 1`):** `IMPLEMENTATION COMPLETE` (`1054d78` + `GOV-P1-QUOTA-PERSISTENCE-RECOVERY-REENTRANCY-01`, `FINDING-P1-RETRY-AFTER-01` `RESOLVED — AUTOMATED VERIFIED`, `123/123` Node + `11/11` `.NET 10`), `DEPLOYMENT VERIFIED: BLOCKED`, `RUNTIME VERIFIED: BLOCKED`, `OWNER ACCEPTED: PENDING` ([PHASE-1-SPEC.md](../planning/phases/PHASE-1-SPEC.md) §6.3).
- **ChatGPT Web Live Access:** Current Cloudflare Workers Free + D1 Free 9-tool endpoint is **not yet deployed or verified live** (`GATE-P1-A`/`GATE-P1-B` `BLOCKED`); do **not** infer live readiness from unit/SDK tests or historical local-tunnel E2E.
- **Official Exchange Channel:** **Git** (`C:\PROJECT\Governance`, `origin/main`) remains the official documentation and review exchange channel until `Phase 1` (`GOV-P1-4`) reaches `RUNTIME VERIFIED` and `OWNER ACCEPTED`.
- **Local Antigravity CUA Adapter (`GOV-CUA-INTEGRATION-01`, `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6`, `OWNER APPROVED`):** Registered separately as `governance-cua-background` in `~/.gemini/config/mcp_config.json` (preserving `agentloop-readonly`), enforced in `--mode background-only` by `governance-cua-mcp-proxy.js` + `CUA_DRIVER_POLICY_FILE` (targets verified `GovernanceV2Desktop.exe` only; refuses foreground activation, unrelated apps, shell/fs escape, and Owner approval buttons).

## 2. Target MVP MCP Gateway Policy (`ADR-018`, `DEC-020`, `DEC-022`)
Full technical contract: [PHASE-1-SPEC.md](../planning/phases/PHASE-1-SPEC.md) §2 & [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md).
- **Transport & Auth (`$0/month` Free-Tier Only):**
  - **Authoritative Cloud Endpoint:** Cloudflare Workers Free + Cloudflare D1 Free + `*.workers.dev` (`implementation/v2/mcp-cloud/`), with outbound-only HTTPS Windows Local Agent (`implementation/v2/mcp/src/local-agent-client.js`) and zero inbound ports on Windows.
  - **Local Fallback / Legacy Stdio:** Loopback `127.0.0.1:<port>/mcp` (`mcp-http-server.js`) and stdio (`mcp-stdio-server.js`) remain preserved locally.
- **Allowlist & 9-Tool Classification:** Governance Core remains sole authority; `CLOUD_NATIVE` (`list_projects`, `list_tasks`, `get_task_detail`, `submit_task_inbox`), `HYBRID` (`get_project_context`), and `LOCAL_AGENT_REQUIRED` (`list_project_docs`, `read_project_file`, `list_reports`, `get_local_evidence`) preserve `mcp:read` vs `mcp:inbox:write` separation (`INBOX_PENDING_OWNER_APPROVAL`, `ADR-011` server-owned fields). Zero unrestricted filesystem, terminal, process, or arbitrary execution access.

| Capability | Policy |
|---|---|
| Read project documentation and source | **ALLOWED** (read-only) |
| Read task status, plans, and reports | **ALLOWED** (read-only) |
| Write to designated **Task Inbox** | **ALLOWED** (write-only intake, schema-validated) |
| Arbitrary file writes | **DENIED** |
| File/folder deletion | **DENIED** |
| Shell / command execution | **DENIED** |
| Direct writes to source or canonical `docs/` | **DENIED** |
