# GOV-P1 — MVP Architecture & Delivery Acceleration Report (`R1`)

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Task Lineage:** `GOV-P1` (`01c9bc56f96ad1a3e560f7985abe9102aebc6ee8`) → `GOV-P1-R1`  
**Last Updated:** `2026-12-17`

---

## 1. Authoritative OpenAI Connectivity & Plan Findings
- **Verified Official Sources:**
  - `https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt`
  - `https://github.com/openai/tunnel-client` (`docs/onboarding.md`, `docs/permissions.md`, `docs/connectors.md`)
- **Correction:** OpenAI **Secure MCP Tunnel (`openai/tunnel-client`)** IS officially supported for ChatGPT Web (`Connection: Tunnel`, `tunnel_id`) alongside public HTTPS MCP URLs.
- **Plan/Workspace Constraint:** Custom MCP connectors on ChatGPT Web are documented for **ChatGPT Business, Enterprise, and Edu** workspaces (`Create plugins with MCPs` / Developer Mode) and require OpenAI Platform Org `Tunnels Read + Manage` / `Use` permissions. Access and zero cost are **not** assumed without verification (`GOV-P1-0` gate).

## 2. Tunnel Comparison & Corrected Authentication Decision
- **Preferred Option:** **OpenAI Secure MCP Tunnel (`openai/tunnel-client`)** — outbound-only HTTPS (`443` to `api.openai.com`), official Windows `tunnel-client-runtime.exe`, no public URL exposed. When used, Governance does **not** need a local OAuth 2.1 Authorization Server (uses DPAPI-protected local shared secret or stdio isolation).
- **Fallback Options:** **Cloudflare Quick/Named Tunnel** and **Tailscale Funnel** — require public HTTPS `/mcp` exposure and therefore trigger Governance's conditional **OAuth 2.1 + PKCE** server (`15 min` access token, `7-day` rotating refresh token with `offline_access`, `/oauth/revoke`, DPAPI + `CurrentUser + SYSTEM` ACLs).

## 3. Task Inbox Security & Proportionate Threat Model
- **Server-Owned Identity/Timestamp (`ADR-011`):** `submittedBy` (derived from authenticated principal) and `submittedAtUtc` (generated server-side) are strictly server-owned; caller attempts to supply them are rejected fail-closed (`FORBIDDEN_SERVER_OWNED_FIELD`) and audit-logged. Submissions remain `INBOX_PENDING_OWNER_APPROVAL`.
- **Threat Model Additions:** `32 KB` payload cap, `10/min` rate limit, `50` pending cap, `(projectId, taskId)` idempotency/conflict (`409`), bounded Local Evidence scope (`<= 64 KB` redacted Governance logs + allowlisted PIDs), explicit DPAPI same-user process threat boundary, and tunnel disconnect/rotation behavior.

## 4. Validation & Remaining Blockers
- **Validation:** Verified `0` broken relative Markdown links, `0` missing doc metadata (`Owner`/`Purpose`), `0` frozen source files modified, and `0` runtime/`broker-test`/`AgentLoop` changes.
- **Remaining Blockers before `GOV-P1-1`:** Independent Architect review and Owner approval of `GOV-P1-R1`, followed by `GOV-P1-0` verification of Owner's ChatGPT workspace & OpenAI Platform Org permissions.
