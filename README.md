# Governance

**Multi-Provider AI Agent Workspace (Local-First Windows Desktop Platform)**

**Status:** `GREENFIELD DOCUMENTATION REBASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

Governance is a provider-agnostic, local-first Windows desktop workspace where users connect, configure, orchestrate, observe, and collaborate with multiple AI providers and agent runtimes (`CLI`, `API`, `MCP`, and custom adapters) without vendor lock-in.

## Key Capabilities (Target Greenfield Baseline)
- **Chat-Centric Minimal Workspace:** Direct launch into active sessions, nested/forked session trees, Git worktree groups, file/diff inspection, and Settings-only provider/model/role/policy configuration.
- **Multi-Agent Roles & Live Split View:** Explicit **Orchestrator** and **Executor** separation with side-by-side Split View showing real inter-agent communication and live execution state.
- **Supervised Terminal & Process Execution:** ConPTY + Windows Job Objects (`KILL_ON_JOB_CLOSE`) for CMD, PowerShell, and build/test runs with streaming stdout/stderr, exit codes, duration, cancellation, and timeouts.
- **Hybrid MCP Architecture:** **Mode A** (App-backed execution routed through the Desktop App Execution Gateway) and **Mode B** (Direct read/query/Git-status/evidence tools).
- **Explicitly Excluded / Deferred:** No user account registration, no subscriptions/billing, and the **Internal AI Assistant (`DEF-01`) is explicitly DEFERRED**.

## Authoritative Documentation
- Start here: [Canonical Documentation Index](docs/README.md)
- Product: [Product Constitution](docs/product/PRODUCT-CONSTITUTION.md) | [Product Requirements](docs/product/PRODUCT-REQUIREMENTS.md) | [UX Principles](docs/product/USER-EXPERIENCE-PRINCIPLES.md) | [Non-Goals & Deferred](docs/product/NON-GOALS-AND-DEFERRED.md)
- Architecture: [Target Architecture (20 Components)](docs/architecture/TARGET-ARCHITECTURE.md) | [Component Boundaries & Legacy Migration](docs/architecture/COMPONENT-BOUNDARIES.md)
- Planning & Decisions: [Roadmap](docs/planning/ROADMAP.md) | [Phase Plan (Phase 0–6)](docs/planning/PHASE-PLAN.md) | [Decision Log & Unresolved Decisions (`ODD-*`)](docs/decisions/DECISION-LOG.md)

## Legacy Code Notice
Existing source under `implementation/` (`v1` and pre-greenfield `v2`) is **deprecated as a design constraint** and preserved untouched during this documentation rebaseline. See [Component Boundaries & Legacy Migration](docs/architecture/COMPONENT-BOUNDARIES.md) for the phase-by-phase rewrite/retirement plan.
