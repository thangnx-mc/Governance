# Documentation Index

## 1. Purpose
This `docs/` directory is the canonical, living documentation system for `thangnx-mc/Governance`. Living documents are updated in place (never duplicated as `*-v2.md`), while `reports/agentloop/` preserves immutable historical task, audit, and review records.

## 2. Recommended Reading Order for New Agents
1. **[PROJECT_CONTEXT.md](PROJECT_CONTEXT.md)** — Purpose, current status, scope, non-goals, and active workstreams.
2. **[ARCHITECTURE.md](ARCHITECTURE.md)** — Component topology, trust boundaries, and supported vs. unsupported integration directions.
3. **[GOVERNANCE_RULES.md](GOVERNANCE_RULES.md)** — Owner, Architect, and Agent roles, approval boundaries, and scope rules.
4. **[QUALITY_STANDARDS.md](QUALITY_STANDARDS.md)** — `PASS` / `FAIL` / `INSUFFICIENT EVIDENCE` criteria, regression, and evidence rules.
5. **[GOVERNANCE_STANDARDS.md](GOVERNANCE_STANDARDS.md)** — Operational task profiles (`A`/`B`/`C`), Execution Contract, evidence classification, and review standards.
6. **[DEVELOPMENT_WORKFLOW.md](DEVELOPMENT_WORKFLOW.md)** — Task lifecycle, mandatory Task Documentation Contract, and Task Baseline Freeze.
7. **[REQUIREMENTS.md](REQUIREMENTS.md)** — Functional/non-functional requirements and current vs. planned capabilities.
8. **[SECURITY.md](SECURITY.md)** — Local-first security controls, redaction, and known limitations.
9. **[TESTING_AND_EVIDENCE.md](TESTING_AND_EVIDENCE.md)** — Test commands, latest verified outputs, and historical artifact retention.
10. **[DECISIONS.md](DECISIONS.md)** — Approved, implemented, and `PENDING OWNER` architecture decisions.

## 3. Document Inventory & Cross-Relationships

| Document | Single Domain Responsibility | Primary Cross-References |
| --- | --- | --- |
| `docs/PROJECT_CONTEXT.md` | High-level project mission, status, scope, workstreams | `ARCHITECTURE.md`, `DECISIONS.md` |
| `docs/REQUIREMENTS.md` | Functional & non-functional requirements, quotas, current vs. planned | `PROJECT_CONTEXT.md`, `TESTING_AND_EVIDENCE.md` |
| `docs/ARCHITECTURE.md` | System topology, Broker boundary, supported/unsupported directions | `SECURITY.md`, `DECISIONS.md` |
| `docs/GOVERNANCE_RULES.md` | Authority model, approval boundaries, doc integrity | `GOVERNANCE_STANDARDS.md`, `DEVELOPMENT_WORKFLOW.md` |
| `docs/GOVERNANCE_STANDARDS.md` | Operational task profiles, Execution Contract, evidence & review standards | `GOVERNANCE_RULES.md`, `DEVELOPMENT_WORKFLOW.md`, `QUALITY_STANDARDS.md` |
| `docs/DEVELOPMENT_WORKFLOW.md` | Execution Contract, Task Documentation Contract, Baseline Freeze | `GOVERNANCE_RULES.md`, `TESTING_AND_EVIDENCE.md` |
| `docs/QUALITY_STANDARDS.md` | Acceptance outcomes (`PASS`/`FAIL`/`INSUFFICIENT EVIDENCE`) & quality bar | `TESTING_AND_EVIDENCE.md`, `SECURITY.md` |
| `docs/TESTING_AND_EVIDENCE.md` | Test suites, verified results, evidence rules | `QUALITY_STANDARDS.md`, `reports/agentloop/` |
| `docs/SECURITY.md` | Threat boundaries, auth, Host/Origin, redaction, known gaps | `ARCHITECTURE.md`, `DECISIONS.md` |
| `docs/DECISIONS.md` | Canonical decision log (`[APPROVED]`, `[IMPLEMENTED]`, `PENDING OWNER`) | `PROJECT_CONTEXT.md`, `ARCHITECTURE.md` |
| `docs/DOCUMENTATION_INDEX.md` | Inventory, reading order, and domain map | All `docs/*.md` |
