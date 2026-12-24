# Governance — Deployment & Operations

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Local-First Desktop Packaging & Lifecycle

- **Installation & Upgrade:** Packaged Windows desktop distribution with pre-finalize smoke verification and automatic rollback on failure (`ODD-06`).
- **Local State Directory:** `%LOCALAPPDATA%\Governance\` (`governance.db` SQLite WAL, `settings.json`, `secrets/*.dpapi.json`, `audit/*.jsonl`, `evidence/`).
- **Direct Launch:** Opens directly into the chat-centric Workspace shell; provider health checks and optional MCP channels initialize asynchronously.

## 2. Hybrid MCP Operations & Zero Hidden Billing

- **Local-Only Mode:** Zero cloud footprint; loopback stdio/HTTP MCP runs locally on demand.
- **Remote Mode (e.g., ChatGPT Web):** Uses Owner-selected `$0/month` free-tier or self-hosted endpoint (`ODD-03`) with daily quota guards, adaptive backoff, and fail-closed `APP_OFFLINE` behavior when the Desktop App is closed.
- **No Hidden Billing:** Any option introducing recurring cloud cost requires explicit Owner approval prior to deployment.
