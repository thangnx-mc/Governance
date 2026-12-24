# Governance — MCP Access Policy

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Access & Authentication Rules

- **External HTTP MCP (e.g., ChatGPT Web):** Requires OAuth 2.1 + PKCE (`S256`), audience-bound JWT access tokens (`aud = <issuer>/mcp`), strict `Origin` + `Host` DNS-rebinding checks, and server-side scope validation (`mcp:read`, `mcp:write:inbox`, `mcp:exec:profile`).
- **Local MCP (stdio / loopback):** Confined to local Owner user context; never exposed on `0.0.0.0`.

## 2. Mode A vs. Mode B Enforcement

1. **Mode B (Direct MCP):** Strictly limited to independent read/query/Git-status/evidence tools within registered project roots. Never executes shell commands or mutates project files.
2. **Mode A (App-Backed MCP):** Requests route through Request Broker (`12`) to Desktop App Execution Gateway (`9`). Subject to project allowlists, command profiles, and Owner approval gates. Fails closed (`APP_OFFLINE`) when the Desktop App is not running.
3. **Prohibited:** Unrestricted shell execution, secret file reads (`.env*`, `*.dpapi.json`), `.git` tampering, or silent approval bypasses.
