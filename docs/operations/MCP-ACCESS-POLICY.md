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

## 2. Target MCP Gateway Policy (ChatGPT Web & External MCP Clients)

| Capability | Policy |
|---|---|
| Read project documentation and source | **ALLOWED** (read-only) |
| Read task status, plans, and reports | **ALLOWED** (read-only) |
| Write to designated **Task Inbox** | **ALLOWED** (write-only intake, schema-validated) |
| Arbitrary file writes | **DENIED** |
| File/folder deletion | **DENIED** |
| Shell / command execution | **DENIED** |
| Direct writes to source or canonical `docs/` | **DENIED** |
