# MCP Access Policy

**Owner:** Project Owner  
**Purpose:** Define the interim Git-only boundary and the target permission model for the Governance MCP Gateway.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

## 1. Interim Stage (Current)
- Governance MCP Gateway is **not implemented yet**.
- Do **not** claim direct local filesystem access for ChatGPT Web.
- Use **Git** (`C:\PROJECT\Governance`, `origin/main`) as the sole official document and review exchange channel.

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
