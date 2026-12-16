# Architecture Decision Records (ADR) Index

**Owner:** Project Owner  
**Purpose:** Central index of binding architectural and operational decisions for Governance.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

| ADR ID | Decision | Status | Source / Reference |
|---|---|---|---|
| **ADR-001** | Reset Governance to a local-first **Personal AI Operations Platform** (superseding Desktop Companion / PET / Browser Extension v1) | `ACCEPTED` | [Product Constitution](../product/PRODUCT-CONSTITUTION.md) |
| **ADR-002** | **Antigravity Desktop Agent** remains the binding Executor until the new Governance app reaches basic official release (do not switch to CLI) | `ACCEPTED` | [Agent Execution Policy](../operations/AGENT-EXECUTION-POLICY.md) |
| **ADR-003** | **Git** (`C:\PROJECT\Governance`, `origin/main`) is the official doc/review channel until Governance MCP Gateway is implemented | `ACCEPTED` | [MCP Access Policy](../operations/MCP-ACCESS-POLICY.md) |
| **ADR-004** | Freeze legacy `implementation/` in place rather than deleting it, preserving live Broker `33704` and installed Desktop until replacement | `ACCEPTED` | [LEGACY-FREEZE.md](../../implementation/LEGACY-FREEZE.md) |
| **ADR-005** | Browser Extension is scoped strictly as an optional future notification/wakeup client, never a core runtime dependency | `ACCEPTED` | [Component Boundaries](../architecture/COMPONENT-BOUNDARIES.md) |
| **ADR-006** | Accelerate Minimal MCP Gateway + Local Evidence into `P1` MVP vertical slice (ahead of multi-provider chat & telemetry) | `PROPOSED (GOV-P1)` | [Roadmap](../planning/ROADMAP.md) |
| **ADR-007** | Governance Desktop MVP launches directly without a mandatory login/unlock screen (optional lock deferred to Owner setting) | `PROPOSED (GOV-P1)` | [Product Requirements](../product/PRODUCT-REQUIREMENTS.md) |
| **ADR-008** | ChatGPT Web connects via Streamable HTTP (`/mcp`) + OAuth 2.1/PKCE over an Owner-enabled zero-cost outbound HTTPS tunnel (`cloudflared` / Tailscale Funnel) | `PROPOSED (GOV-P1)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-009** | Local Evidence requires explicit provenance and 5-state classification (`OBSERVED`, `NOT_OBSERVED`, `UNKNOWN`, `STALE`, `ERROR`) | `PROPOSED (GOV-P1)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-010** | `C:\PROJECT\broker-test` remains untouched; removal is NOT authorized | `ACCEPTED` | [Roadmap](../planning/ROADMAP.md) |
