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
4. **Least-Privilege MCP Gateway:** External MCP clients (e.g., ChatGPT Web) authenticate via **OAuth 2.1 + PKCE** over an Owner-controlled outbound HTTPS tunnel, are jailed to registered `allowedReadRoots` (with `.git/`, `*.dpapi.json`, `.env*`, `credentials/`, and `state/` denied), and may only write to `submit_task_inbox` (see [MCP Access Policy](../operations/MCP-ACCESS-POLICY.md) and [MVP Contracts & Connectivity](MVP-CONTRACTS-AND-CONNECTIVITY.md)).
5. **Direct-Launch Local Trust:** Governance Desktop launches directly into the workspace without a mandatory login/unlock screen; an optional app lock may be added later as an Owner-controlled setting.
6. **Policy-Gated Automation:** Unattended or high-impact agent actions require explicit Owner policy authorization; Inbox tasks never auto-execute.
