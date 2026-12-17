# Security and Permission Model

**Owner:** Project Owner  
**Purpose:** Define trust boundaries, credential protection, authentication layers, and fail-closed authorization rules for Governance.  
**Status:** `AUTHORITATIVE — P1-R5`  
**Last Updated:** `2026-12-17`

---

## 1. Core Security Principles
1. **Loopback & Local-Only:** All local services bind strictly to loopback (`127.0.0.1`) or DACL-protected Windows Named Pipes (`CurrentUser + SYSTEM`).
2. **DPAPI Secret Protection & Limitation:** Role, tunnel (`CONTROL_PLANE_API_KEY`), and signing secrets are encrypted at rest with Windows DPAPI (`CurrentUser`) and `CurrentUser + SYSTEM` NTFS ACLs; never passed in CLI args, URLs, logs, or Git. *Limitation:* DPAPI protects against other Windows users and offline disk theft, not malicious processes running under the same Windows user account.
3. **Fail-Closed Verification:** Process identity, path-jail containment, schema validation, and policy checks must fail closed whenever evidence is missing or `UNKNOWN`.
4. **Least-Privilege MCP Gateway Authentication:**
   - **Primary Path (OpenAI Secure MCP Tunnel — Stdio Isolation):** Governance Core supervises a single `tunnel-client-runtime.exe` per `tunnel_id` (`Recreate` semantics, `run --mcp.command`, `--mcp.stdio-failure-policy=exit`), which spawns `mcp-stdio-server.js` over private OS stdio pipes (`Governance Core → tunnel-client-runtime.exe → MCP stdio child`). `CONTROL_PLANE_API_KEY` and `CONTROL_PLANE_TUNNEL_ID` are passed via DPAPI-loaded environment variables only (never CLI args) to `tunnel-client` and scrubbed from the MCP child env. No local OAuth server or listening HTTP port is required.
   - **Conditional Fallback (Public HTTPS Tunnel):** Only if Cloudflare/Tailscale is used, Streamable HTTP on `127.0.0.1:<port>/mcp` with OAuth 2.1 + PKCE (`15 min` access token, `7-day` rotating refresh token with `offline_access`, `/oauth/revoke`) is mandatory.
   - **Path Jail, Timeouts & Tool Scope:** Read-only tools are jailed to registered `allowedReadRoots` (`.git/`, `*.dpapi.json`, `.env*`, `credentials/`, `state/` denied). Only `submit_task_inbox` can write (`32 KB` max, `10/min`, `50` pending cap). Per-tool execution is capped at `25 s`/`30 s` (below the `120 s` hosted tunnel deadline).
5. **Server-Derived Inbox Identity & Configured Owner SID Approval:** `submissionSource` / `approvalSource` (channel/tunnel, e.g., `chatgpt-web-tunnel:<tunnel_id>`, `owner-desktop`), `submittedBy` (`UNKNOWN_ACTOR` on primary stdio and direct-launch Desktop), `approvedPrincipal` (`windows-sid:<SID>`), `submittedAtUtc` / `approvedAtUtc`, and `status` are strictly server-owned; caller overrides are rejected fail-closed (`FORBIDDEN_SERVER_OWNED_FIELD`). Only a process matching the explicitly enrolled `ownerWindowsSid` in ACL-protected `%LOCALAPPDATA%\Governance\v2\owner-policy.json` may approve Task Inbox items; unverified/mismatched SIDs fail closed (`OWNER_SID_UNVERIFIED`/`OWNER_SID_MISMATCH`). *Limitation:* Windows SID records a system-observed OS principal, not verified human identity, and cannot distinguish users sharing the same Windows account.
6. **Bounded Local Evidence:** Collectors inspect only allowlisted Governance PIDs, loopback health, and redacted Governance logs (`<= 64 KB`).
7. **Direct-Launch Local Trust:** Governance Desktop launches directly without a mandatory login/unlock screen (`ADR-007`); an optional app lock may be added later as an Owner-controlled setting.
