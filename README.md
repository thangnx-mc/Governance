# Governance

**Multi-Provider AI Agent Workspace (Local-First Windows Desktop Platform)**

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`

Governance is a provider-agnostic, local-first Windows desktop workspace where users connect, configure, orchestrate, observe, and collaborate with multiple AI providers and agent runtimes (`CLI`, `API`, `MCP`, and extensible adapters) without vendor lock-in.

## Core Product Capabilities
- **V1 Implementation Stack:** **React + TypeScript** Desktop UI (`ODD-01`; Electron vs. Tauri host container open) and a single **Node.js / TypeScript** Core Runtime (`ODD-02`) with explicitly scoped Windows native helpers (no .NET Core runtime or .NET/Node IPC in V1).
- **Chat-Centric Minimal Workspace:** Direct launch into active sessions, nested/forked session trees, Git worktree groups, file/diff inspection, unified `Review`/`Auto`/`Turbo` permission modes (`ODD-04`), and Settings-only provider/model/role/Global Default configuration.
- **Multi-Agent Roles & Live Split View:** Explicit **Orchestrator** and **Executor** separation with side-by-side Split View showing real inter-agent communication and live execution state.
- **Supervised Terminal & Process Execution:** ConPTY + Windows Job Objects (`KILL_ON_JOB_CLOSE`) for CMD, PowerShell, and build/test runs with streaming stdout/stderr, exit codes, duration, cancellation, and timeouts.
- **Hybrid MCP Architecture (MCP-First):** Loopback-bound **Local MCP** (reachable on demand via Owner-managed secure tunnel) supporting **Direct MCP Runtime & Validation** (read/search/git-state/evidence, policy-auto-approved bounded doc editing, and immutable hash-verified validation profiles) + **Mode A App-Backed Execution** (routed through the Desktop App Execution Gateway).
- **Explicitly Excluded / Deferred:** No user account registration, no subscriptions/billing, and the **Internal AI Assistant (`DEF-01`) is explicitly DEFERRED**.

## Canonical Documentation
- Start here: [Canonical Documentation Index](docs/README.md)
- Product: [Product Constitution](docs/product/PRODUCT-CONSTITUTION.md) | [Product Requirements](docs/product/PRODUCT-REQUIREMENTS.md) | [UX Principles](docs/product/USER-EXPERIENCE-PRINCIPLES.md) | [Non-Goals & Deferred](docs/product/NON-GOALS-AND-DEFERRED.md)
- Architecture: [Target Architecture (20 Components)](docs/architecture/TARGET-ARCHITECTURE.md) | [Component Boundaries & Source Replacement](docs/architecture/COMPONENT-BOUNDARIES.md)
- Engineering: [Development Workflow](docs/engineering/DEVELOPMENT-WORKFLOW.md) | [Testing Strategy](docs/engineering/TESTING-STRATEGY.md) | [Requirements Traceability](docs/engineering/REQUIREMENTS-TRACEABILITY.md)
- Planning: [Roadmap](docs/planning/ROADMAP.md) | [Phase Plan (Phase 0–6)](docs/planning/PHASE-PLAN.md) | [Architecture Decision Records](docs/planning/ARCHITECTURE-DECISION-RECORDS.md) | [Design Decisions (`ODD-*`)](docs/planning/UNRESOLVED-DESIGN-DECISIONS.md)

## Source-Code Replacement Notice
During the next Owner-authorized implementation stage, prior code under `implementation/` will be completely removed and rebuilt cleanly from the new greenfield specifications (no compatibility layers unless explicitly approved by the Owner).
