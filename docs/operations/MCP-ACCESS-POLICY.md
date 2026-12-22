# MCP Access Policy

**Owner:** Project Owner  
**Purpose:** Define the interim Git-only boundary and the target permission model for the Governance MCP Gateway.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-23`

---

## 1. Current Implementation Status (`GOV-P1-3`, `GOV-CUA-INTEGRATION-01`, & `DEC-020`)
- **Local MCP Gateway & Stdio Server (`implementation/v2/mcp/`):** Implemented, tested, and **`OWNER APPROVED`** (`GOV-P1-3` / `R1`–`R3`, `5b0e74ceaebd4d3a7ea58cb3d3fb89c1a318df45`).
- **Feasibility (`GOV-P1-0`, `DEC-020`):** **`FEASIBILITY APPROVED — OWNER ACCEPTED`** (ChatGPT Free custom HTTPS MCP verified; subscription-tier independent; OpenAI Secure MCP Tunnel optional).
- **External Connectivity (`GOV-P1-4` in `Phase 1`):** Not yet implemented; awaits explicit `Phase 1` authorization ([PHASE-1-SPEC.md](../planning/phases/PHASE-1-SPEC.md)).
- **ChatGPT Web Live Access:** Not yet verified end-to-end for Governance MCP; do **not** infer live Governance MCP readiness from local `GOV-P1-3` or external demo servers.
- **Official Exchange Channel:** **Git** (`C:\PROJECT\Governance`, `origin/main`) remains the official documentation and review exchange channel until `Phase 1` (`GOV-P1-4`) and official Governance app readiness are verified.
- **Local Antigravity CUA Adapter (`GOV-CUA-INTEGRATION-01`, `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6`, `OWNER APPROVED`):** Registered separately as `governance-cua-background` in `~/.gemini/config/mcp_config.json` (preserving `agentloop-readonly`), enforced in `--mode background-only` by `governance-cua-mcp-proxy.js` + `CUA_DRIVER_POLICY_FILE` (targets verified `GovernanceV2Desktop.exe` only; refuses foreground activation, unrelated apps, shell/fs escape, and Owner approval buttons).

## 2. Target MVP MCP Gateway Policy (`ADR-018`, `DEC-020`)
Full technical contract: [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md).
- **Transport & Auth:**
  - **Preferred:** Standard-compatible **HTTPS** custom MCP (`127.0.0.1:<port>/mcp` Streamable HTTP exposed via Cloudflare, Tailscale, or equivalent HTTPS infrastructure) under Governance Core authorization.
  - **Optional:** Stdio MCP via `openai/tunnel-client` (`run --mcp.command` / `MCP_COMMAND`).
- **Allowlist & Permission Separation:** Governance Core remains sole authority; read-only tools (`8`: `list_projects`, `get_project_context`, `list_project_docs`, `read_project_file`, `list_tasks`, `get_task_detail`, `list_reports`, `get_local_evidence`) and constrained write-only `submit_task_inbox` (`INBOX_PENDING_OWNER_APPROVAL`, server-derived `submissionSource`, `submittedBy`, `submittedAtUtc`) are separate permission categories. Zero unrestricted filesystem, terminal, process, or arbitrary execution access.

| Capability | Policy |
|---|---|
| Read project documentation and source | **ALLOWED** (read-only) |
| Read task status, plans, and reports | **ALLOWED** (read-only) |
| Write to designated **Task Inbox** | **ALLOWED** (write-only intake, schema-validated) |
| Arbitrary file writes | **DENIED** |
| File/folder deletion | **DENIED** |
| Shell / command execution | **DENIED** |
| Direct writes to source or canonical `docs/` | **DENIED** |
