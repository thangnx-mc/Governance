# Security and Permission Model

**Owner:** Project Owner  
**Purpose:** Define trust boundaries, credential protection, authentication layers, and fail-closed authorization rules for Governance.  
**Status:** `AUTHORITATIVE — P1-R1`  
**Last Updated:** `2026-12-17`

---

## 1. Core Security Principles
1. **Loopback & Local-Only:** All local services bind strictly to loopback (`127.0.0.1`) or DACL-protected Windows Named Pipes (`CurrentUser + SYSTEM`).
2. **DPAPI Secret Protection & Limitation:** Role, tunnel (`CONTROL_PLANE_API_KEY`), and signing secrets are encrypted at rest with Windows DPAPI (`CurrentUser`) and `CurrentUser + SYSTEM` NTFS ACLs; never passed in CLI args, URLs, logs, or Git. *Limitation:* DPAPI protects against other Windows users and offline disk theft, not malicious processes running under the same Windows user account.
3. **Fail-Closed Verification:** Process identity, path-jail containment, schema validation, and policy checks must fail closed whenever evidence is missing or `UNKNOWN`.
4. **Least-Privilege MCP Gateway Authentication:**
   - **Primary Path (OpenAI Secure MCP Tunnel):** `openai/tunnel-client` brokers ChatGPT Web access without exposing a public URL; Governance does **not** run a local OAuth server and instead authenticates `tunnel-client` locally via loopback DPAPI shared secret or stdio isolation.
   - **Conditional Fallback (Public HTTPS Tunnel):** If Cloudflare/Tailscale is used, OAuth 2.1 + PKCE (`15 min` access token, `7-day` rotating refresh token with `offline_access`, `/oauth/revoke`) is mandatory.
   - **Path Jail & Tool Scope:** Read-only tools are jailed to registered `allowedReadRoots` (`.git/`, `*.dpapi.json`, `.env*`, `credentials/`, `state/` denied). Only `submit_task_inbox` can write (`32 KB` max, `10/min`, `50` pending cap).
5. **Server-Derived Inbox Identity:** `submittedBy`, `submittedAtUtc`, and `status` are strictly server-owned; caller overrides are rejected fail-closed (`FORBIDDEN_SERVER_OWNED_FIELD`), and Inbox items never auto-execute.
6. **Bounded Local Evidence:** Collectors inspect only allowlisted Governance PIDs, loopback health, and redacted Governance logs (`<= 64 KB`).
7. **Direct-Launch Local Trust:** Governance Desktop launches directly without a mandatory login/unlock screen; an optional app lock may be added later as an Owner-controlled setting.
