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
| **ADR-006** | Accelerate Minimal MCP Gateway + Local Evidence into `P1` MVP vertical slice (ahead of multi-provider chat & telemetry) | `ACCEPTED (GOV-P1-R6)` | [Roadmap](../planning/ROADMAP.md) |
| **ADR-007** | Governance Desktop MVP launches directly without a mandatory login/unlock screen (optional lock deferred to Owner setting) | `ACCEPTED (GOV-P1-R6)` | [Product Requirements](../product/PRODUCT-REQUIREMENTS.md) |
| **ADR-008** | Prefer **OpenAI Secure MCP Tunnel (`openai/tunnel-client`)** for ChatGPT Web (no local OAuth server needed), gated by `GOV-P1-0`; retain Cloudflare/Tailscale + OAuth 2.1/PKCE as conditional fallback | `ACCEPTED (GOV-P1-R6)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-009** | Local Evidence requires explicit provenance and 5-state classification (`PRESENT`, `ABSENT`, `UNKNOWN`, `STALE`, `ERROR`) | `ACCEPTED (GOV-P1-R6 / P1-2)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-010** | `C:\PROJECT\broker-test` remains untouched; removal is NOT authorized | `ACCEPTED` | [Roadmap](../planning/ROADMAP.md) |
| **ADR-011** | Task Inbox `submittedBy` and `submittedAtUtc` are strictly server-owned; caller overrides are rejected fail-closed (`FORBIDDEN_SERVER_OWNED_FIELD`) | `ACCEPTED (GOV-P1-R6)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
