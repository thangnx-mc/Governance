# Security and Permission Model

**Owner:** Project Owner  
**Purpose:** Define trust boundaries, credential protection, and fail-closed authorization rules for Governance.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

## 1. Core Security Principles
1. **Loopback & Local-Only:** All local services bind strictly to loopback (`127.0.0.1`) or DACL-protected Windows Named Pipes (`CurrentUser + SYSTEM`).
2. **DPAPI Secret Protection:** Role and provider tokens are encrypted at rest with Windows DPAPI (`CurrentUser`) and protected by restrictive NTFS ACLs; tokens are never passed in CLI arguments, URLs, logs, or Git.
3. **Fail-Closed Verification:** Process identity, Named Pipe ACLs, schema validation, and policy checks must fail closed whenever evidence is missing or `UNKNOWN`.
4. **Least-Privilege MCP Gateway:** External MCP clients (e.g., ChatGPT Web) are restricted to read-only project/doc/status access and write-only Task Inbox submission (see [MCP Access Policy](../operations/MCP-ACCESS-POLICY.md)).
5. **Policy-Gated Automation:** Unattended or high-impact agent actions require explicit Owner policy authorization.
