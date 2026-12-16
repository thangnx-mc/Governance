# GOV-P1 — MVP Architecture & Delivery Acceleration Report

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Baseline:** `dc78c64f67de9b2859b4b7886366cf62a5cf81fd` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Governance Updates Recorded
- Recorded Owner approval and closure of `GOV-RESET-P0` (`b111a67`) and `GOV-RESET-P0-C1/R1/R2` (`0964420`, `4a83c81`, `dc78c64`).
- Activated `P1` (MVP Architecture & Vertical Slice) in [ROADMAP.md](../../docs/planning/ROADMAP.md) and [PHASE-PLAN.md](../../docs/planning/PHASE-PLAN.md).
- Preserved `C:\PROJECT\broker-test` untouched (removal NOT authorized; `ADR-010`), and preserved all frozen `implementation/` source, `%LOCALAPPDATA%\Governance`, DPAPI credentials, pairings, backups, and `AgentLoop`.

## 2. ChatGPT Web ↔ Local MCP Feasibility Findings
- **Verified Platform Constraints:** ChatGPT Web initiates MCP calls from OpenAI cloud servers; `localhost`/`127.0.0.1` is unreachable. ChatGPT Web requires a publicly reachable **HTTPS** `/mcp` endpoint using **Streamable HTTP** and **OAuth 2.1 + PKCE** for private data/write tools.
- **Selected Zero-Cost Architecture:** Loopback MCP Gateway (`127.0.0.1:<port>/mcp`) + Local OAuth 2.1/PKCE server (DPAPI-protected signing key) + Owner-enabled outbound-only HTTPS tunnel (**Cloudflare Quick Tunnel** `*.trycloudflare.com` for immediate zero-account testing; **Cloudflare Named Tunnel** or **Tailscale Funnel** for stable URL). Git remains the fallback channel.
- **Unverified Item:** OpenAI Secure MCP Tunnel (`openai/tunnel-client`) support for ChatGPT Web custom connectors vs. Responses/Agents API is marked `[REQUIRES EXTERNAL VERIFICATION]`.

## 3. Architecture Decisions & MVP Task Breakdown
- Added `ADR-006` through `ADR-010` in [ADR-INDEX.md](../../docs/decisions/ADR-INDEX.md) and full contracts in [MVP-CONTRACTS-AND-CONNECTIVITY.md](../../docs/architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md).
- Ordered MVP tasks (`P1-1` → `P1-5`) in [PHASE-PLAN.md](../../docs/planning/PHASE-PLAN.md):
  1. `GOV-P1-1`: Core Local Store, Project Registry & Task Inbox Validator.
  2. `GOV-P1-2`: Local Evidence Collector (`OBSERVED`, `NOT_OBSERVED`, `UNKNOWN`, `STALE`, `ERROR`).
  3. `GOV-P1-3`: Minimal MCP Gateway (Streamable HTTP + OAuth 2.1 + Path Jail).
  4. `GOV-P1-4`: Outbound HTTPS Tunnel Adapter & ChatGPT Web E2E Verification.
  5. `GOV-P1-5`: Native Desktop Workspace MVP (direct launch without mandatory login).

## 4. Validation & Remaining Blockers
- **Validation:** Verified all canonical docs contain `**Owner:**` and `**Purpose:**`, `0` broken relative Markdown links, `0` frozen source files modified, and `0` runtime/credential changes.
- **Remaining Blockers before `GOV-P1-1`:** Independent Architect review and Owner approval of `GOV-P1` architecture, plus Owner preference on initial tunnel mode (Cloudflare Quick Tunnel vs. Named Tunnel/Tailscale Funnel).
