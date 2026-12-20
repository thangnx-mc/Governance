# Architecture Decision Records (ADR) Index

**Owner:** Project Owner  
**Purpose:** Central index of binding architectural and operational decisions for Governance.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-20`  
**See Also:** [Decision Log](DECISION-LOG.md) (chronological Owner-approved decisions, pending items, and unapproved Architect recommendations)

---

| ADR ID | Decision | Status | Source / Reference |
|---|---|---|---|
| **ADR-001** | Reset Governance to a local-first **Personal AI Operations Platform** (superseding Desktop Companion / PET / Browser Extension v1) | `ACCEPTED` | [Product Constitution](../product/PRODUCT-CONSTITUTION.md) |
| **ADR-002** | **Antigravity Desktop Agent** remains the binding Executor until the new Governance app reaches basic official release (do not switch to CLI) | `ACCEPTED` | [Agent Execution Policy](../operations/AGENT-EXECUTION-POLICY.md) |
| **ADR-003** | **Git** (`C:\PROJECT\Governance`, `origin/main`) remains the official documentation and review exchange channel until ChatGPT Web connectivity (`GOV-P1-4`) and official Governance app readiness are verified (local stdio MCP Gateway `GOV-P1-3` is implemented and Owner-approved, but remote connectivity is not yet verified) | `ACCEPTED` | [MCP Access Policy](../operations/MCP-ACCESS-POLICY.md) |
| **ADR-004** | Freeze legacy `implementation/` in place rather than deleting it, preserving live Broker `33704` and installed Desktop until replacement | `ACCEPTED` | [LEGACY-FREEZE.md](../../implementation/LEGACY-FREEZE.md) |
| **ADR-005** | Browser Extension is scoped strictly as an optional future notification/wakeup client, never a core runtime dependency | `ACCEPTED` | [Component Boundaries](../architecture/COMPONENT-BOUNDARIES.md) |
| **ADR-006** | Accelerate Minimal MCP Gateway + Local Evidence into `P1` MVP vertical slice (ahead of multi-provider chat & telemetry) | `ACCEPTED (GOV-P1-R6)` | [Roadmap](../planning/ROADMAP.md) |
| **ADR-007** | Governance is a single-user personal desktop application launching directly into the Workspace without a Governance account, login, default lock/unlock screen, or startup machine scan (retaining Windows user identity, ACLs, Core authorization/audit, explicit Owner confirmation, and MCP/Inbox boundaries) | `ACCEPTED (GOV-P1-R6 / DEC-018)` | [Product Requirements](../product/PRODUCT-REQUIREMENTS.md) |
| **ADR-008** | Prefer **OpenAI Secure MCP Tunnel (`openai/tunnel-client`)** for ChatGPT Web (no local OAuth server needed), gated by `GOV-P1-0`; retain Cloudflare/Tailscale + OAuth 2.1/PKCE as conditional fallback | `ACCEPTED (GOV-P1-R6)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-009** | Local Evidence requires explicit provenance and 5-state classification (`PRESENT`, `ABSENT`, `UNKNOWN`, `STALE`, `ERROR`) | `ACCEPTED (GOV-P1-R6 / P1-2)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-010** | `C:\PROJECT\broker-test` remains untouched; removal is NOT authorized | `ACCEPTED` | [Roadmap](../planning/ROADMAP.md) |
| **ADR-011** | Task Inbox `submittedBy` and `submittedAtUtc` are strictly server-owned; caller overrides are rejected fail-closed (`FORBIDDEN_SERVER_OWNED_FIELD`) | `ACCEPTED (GOV-P1-R6)` | [MVP Contracts & Connectivity](../architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md) |
| **ADR-012** | Independent background-only CUA Adapter (`governance-cua-mcp-proxy.js --mode background-only` + `cua-driver 0.76.7`): fail-closed OS process identity, foreground activation & Owner approval actions forbidden, crash-safe audit recovery | `ACCEPTED (GOV-CUA-INTEGRATION-01)` | [CUA Integration Report](../../reports/research/GOV-CUA-INTEGRATION-01-REPORT.md) |
| **ADR-013** | Resource Admission & Windows Job Object Supervision baseline (`GOV-P2-3` Phase A): 7-category telemetry with strict RAM/commit/pagefile and dedicated/shared VRAM separation, fail-closed `UNKNOWN`/`ERROR`, separated health vs admission, hysteresis, and `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` lifecycle cleanup (provisional `[ESTIMATE]` thresholds pending calibration) | `ACCEPTED (GOV-P2-3 Phase A)` | [Phase A Report](../../reports/research/GOV-P2-3-PHASE-A-REPORT.md) |
| **ADR-014** | Unattended background Runner and `P3`/`P4` automation remain unauthorized until explicit Owner approval | `ACCEPTED` | [Roadmap](../planning/ROADMAP.md) |
| **ADR-015** | Direct-launch fast Workspace startup: display usable shell immediately, load essential local state asynchronously, lazy-initialize nonessential modules, start AI/model runtime only on explicit Owner use/enablement with on-demand Resource Admission immediately before AI/model launch (never gating app launch), and measure cold/warm time-to-usable-Workspace separately from per-module time-to-ready | `ACCEPTED (DEC-018)` | [Product Requirements](../product/PRODUCT-REQUIREMENTS.md), [Target Architecture](../architecture/TARGET-ARCHITECTURE.md) |
