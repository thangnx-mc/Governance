# Governance — Deployment & Operations Strategy

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Local-First Desktop Operations

- **Installation & Upgrade:** Packaged Windows desktop distribution with atomic swap, pre-finalize smoke verification, and automatic rollback on failure (`ODD-06`).
- **Local State Location:** `%LOCALAPPDATA%\Governance\` (SQLite WAL `governance.db`, `settings.json`, `secrets/*.dpapi.json`, `audit/*.jsonl`, `evidence/`).
- **Direct Launch:** Opens directly into the Workspace shell; background adapters and optional MCP channels initialize asynchronously so startup never blocks.

## 2. Hybrid MCP Operations & Cost Boundary

- **Local-Only Mode:** Zero cloud footprint; loopback/stdio MCP runs locally on demand.
- **Remote Mode (e.g., ChatGPT Web):** Uses Owner-selected `$0/month` free-tier or self-hosted endpoint (`ODD-03`) with explicit daily quota guards, adaptive backoff, and fail-closed `APP_OFFLINE` handling when the Desktop App is closed.
- **No Hidden Billing:** Any architecture option introducing recurring cost requires explicit Owner sign-off before deployment.
