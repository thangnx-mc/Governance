# Governance

**Personal AI Operations Platform (Local-First Windows Workspace)**

Governance is being redesigned as a local-first Personal AI Operations Platform under `C:\PROJECT\Governance` for multi-provider AI conversations, configurable agent roles, project knowledge, structured task intake, controlled MCP Gateway access, execution monitoring, token/quota/cost telemetry, and policy-based automation.

## Authoritative Documentation
- Start here: [Canonical Documentation Index](docs/README.md)
- Product Constitution & Requirements: [PRODUCT-CONSTITUTION.md](docs/product/PRODUCT-CONSTITUTION.md) | [PRODUCT-REQUIREMENTS.md](docs/product/PRODUCT-REQUIREMENTS.md)
- Target Architecture: [TARGET-ARCHITECTURE.md](docs/architecture/TARGET-ARCHITECTURE.md)
- Operating Rules & Roadmap: [OPERATING-RULES.md](docs/operations/OPERATING-RULES.md) | [ROADMAP.md](docs/planning/ROADMAP.md)

## Development & Exchange Policy
- **Executor:** Antigravity Desktop Agent remains the binding Executor until the new Governance application reaches its basic officially accepted release.
- **Exchange Channel:** Git (`origin/main`) is the official documentation and review exchange channel until Governance MCP Gateway is implemented.

## Frozen Legacy Implementation
The existing v1 implementation under [implementation/](implementation/LEGACY-FREEZE.md) (`broker`, `owner-console`, `desktop`, `extension-host`, `browser-extension`) is **frozen** to preserve the currently installed Desktop and running Broker without adding new v1 features.
