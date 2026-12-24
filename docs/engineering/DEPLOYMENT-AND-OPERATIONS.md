# Governance — Deployment & Operations

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Local-First Desktop Packaging & Lifecycle

- **Installation & Upgrade:** Packaged Windows desktop distribution with pre-finalize smoke verification and automatic rollback on failure (`ODD-06`).
- **Local State Directory:** `%LOCALAPPDATA%\Governance\` (`governance.db` SQLite WAL, `settings.json`, `secrets/*.dpapi.json`, `audit/*.jsonl`, `evidence/`, `backups/`).
- **Direct Launch:** Opens directly into the chat-centric Workspace shell; provider health checks and optional MCP channels initialize asynchronously.

## 2. Local MCP + On-Demand Tunnel Operations (`ODD-03` Decided)

- **Local-Only Mode:** Loopback stdio/HTTP MCP runs locally on `127.0.0.1` with zero Internet exposure.
- **On-Demand Remote Mode (ChatGPT Web via Owner-Managed Tunnel):**
  1. Owner starts Windows PC.
  2. Owner starts Governance Local Runtime / MCP Server (loopback `127.0.0.1`).
  3. Owner starts the Owner-managed secure tunnel (preferred candidate: **Cloudflare Tunnel**).
  4. ChatGPT Web connects over HTTPS + OAuth 2.1 PKCE (tunnel is transport-only; never substitutes for MCP OAuth).
  5. MCP requests execute locally against the Owner's workspace; Mode A requests fail closed with `APP_OFFLINE` if the Desktop App Execution Gateway (`9`) is offline.
  6. Owner stops the MCP Server and tunnel when finished (**not 24/7**).
- **Offline & Interrupted-Request Behavior:** When the PC is off/sleeping/disconnected or the MCP Server/tunnel is stopped, ChatGPT Web receives an explicit unavailable/connection error (no fabricated results, no remote execution assumed). Graceful shutdown drains/cancels in-flight work, terminates supervised Job Object children, and flushes WAL/audit state; tunnel drops fail in-flight requests cleanly without partial corruption.
- **No Hidden Billing & Tunnel Transport Clarification:** Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state**. Remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure, whereas local-only operation does not require a tunnel. Cloudflare Tunnel availability, account requirements, ChatGPT Web OAuth/SDK/Access compatibility, and free-plan limits must be verified in Phase 1 rather than assumed; any option introducing recurring paid cost requires explicit Owner approval.
