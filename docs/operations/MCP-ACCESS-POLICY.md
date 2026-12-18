# MCP Access Policy

**Owner:** Project Owner  
**Purpose:** Define the interim Git-only boundary and the target permission model for the Governance MCP Gateway.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-19`

---

## 1. Current Implementation Status (`GOV-P1-3` & `GOV-CUA-INTEGRATION-01`)
- **Local MCP Gateway & Stdio Server (`implementation/v2/mcp/`):** Implemented, tested, and **`OWNER APPROVED`** (`GOV-P1-3` / `R1`–`R3`, `5b0e74ceaebd4d3a7ea58cb3d3fb89c1a318df45`).
- **Tunnel Integration (`GOV-P1-4`):** Not yet implemented; `tunnel-client-runtime.exe` connectivity is pending `GOV-P1-0` and `GOV-P1-4`.
- **ChatGPT Web Live Access:** Not yet verified end-to-end; do **not** infer or claim live remote ChatGPT Web access from local `GOV-P1-3` readiness.
- **Official Exchange Channel:** **Git** (`C:\PROJECT\Governance`, `origin/main`) remains the official documentation and review exchange channel until ChatGPT Web connectivity (`GOV-P1-4`) and official Governance app readiness are verified.
- **Local Antigravity CUA Adapter (`GOV-CUA-INTEGRATION-01`, `04e0a5b2425920eb2f5aa2a571f8971ac2aa4cb6`, `OWNER APPROVED`):** Registered separately as `governance-cua-background` in `~/.gemini/config/mcp_config.json` (preserving `agentloop-readonly`), enforced in `--mode background-only` by `governance-cua-mcp-proxy.js` + `CUA_DRIVER_POLICY_FILE` (targets verified `GovernanceV2Desktop.exe` only; refuses foreground activation, unrelated apps, shell/fs escape, and Owner approval buttons).

## 2. Target MVP MCP Gateway Policy (ChatGPT Web & External MCP Clients)
Full technical contract: [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md).
- **Transport & Auth:**
  - **Primary:** Stdio MCP via **OpenAI Secure MCP Tunnel (`openai/tunnel-client` runtime `run --mcp.command` / `MCP_COMMAND`)** (no public URL; workspace-brokered; no HTTP `Authorization`-header forwarding hop).
  - **Conditional Fallback:** Public HTTPS tunnel (`cloudflared` / Tailscale Funnel) with **OAuth 2.1 + PKCE**.
- **Allowlist:** 8 read-only tools (`list_projects`, `get_project_context`, `list_project_docs`, `read_project_file`, `list_tasks`, `get_task_detail`, `list_reports`, `get_local_evidence`) + 1 write-only tool (`submit_task_inbox` → `INBOX_PENDING_OWNER_APPROVAL`, server-derived `submissionSource`, `submittedBy` [`UNKNOWN_ACTOR` on stdio and direct-launch Desktop], and `submittedAtUtc`).

| Capability | Policy |
|---|---|
| Read project documentation and source | **ALLOWED** (read-only) |
| Read task status, plans, and reports | **ALLOWED** (read-only) |
| Write to designated **Task Inbox** | **ALLOWED** (write-only intake, schema-validated) |
| Arbitrary file writes | **DENIED** |
| File/folder deletion | **DENIED** |
| Shell / command execution | **DENIED** |
| Direct writes to source or canonical `docs/` | **DENIED** |
