# GOV-DOC-OWNER-DECISIONS-AND-MCP-TOPOLOGY-UPDATE-01 — Reconciliation Report

**Task ID:** `GOV-DOC-OWNER-DECISIONS-AND-MCP-TOPOLOGY-UPDATE-01`  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline SHA:** `d8becaf249560c6dfaf51cb007cb2e7c3549fedb`  
**Execution Mode:** Documentation-only architecture decision reconciliation  
**Status:** `DOCUMENTATION UPDATE COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`  
**Pre-Existing Local Working-Tree State:** `M implementation/v2/mcp-cloud/wrangler.toml` (untouched, unstaged, excluded from commit)

---

## 1. Decisions Incorporated

| ID | Topic | Resolution | New ADR |
|---|---|---|---|
| `ODD-03` | **Remote MCP Connectivity Topology** | **OWNER DECIDED (Option B):** Local MCP Server (`11`), Local Runtime, and Direct MCP (`13A`/`13B`) run locally on the Owner's Windows PC bound to loopback (`127.0.0.1`), exposed on demand via an Owner-managed secure tunnel (Cloudflare Tunnel preferred). Zero Cloudflare Workers, D1, Durable Objects, or persistent cloud state. | `ADR-15` |
| `ODD-07` | **Direct MCP Predefined Validation Profile Policy** | **RESOLVED (Architect Delegated):** Policy-auto-approve **only** immutable, Owner-configured, versioned validation profiles (`profileId` only, verified `manifestHash`, fixed exe/args/cwd/env/timeout/resource limits/output handling) under Windows Job Object supervision. Owner authorization required for registration/modification; no same-context profile modify+execute; reject unknown/modified/unverified profiles. | `ADR-16` |
| `ODD-08` | **Direct MCP Documentation Mutation Approval Policy** | **RESOLVED (Architect Delegated):** Policy-auto-approve bounded doc mutations (`create_doc_file`, `update_doc_file`, `patch_doc_file`) strictly inside Owner-configured `allowedDocRoots` and approved doc types, with canonical path checks, symlink/junction/protected-file blocking, atomic writes, pre-mutation `backupRef`, `diffSummary`, `preMutationSha256`/`postMutationSha256`, and append-only audit/evidence. Policy/root changes require Owner authorization. | `ADR-17` |

---

## 2. Remaining Unresolved Owner Decisions (`PENDING OWNER DECISION`)

The following decisions were explicitly preserved as unresolved pending Owner input before their respective Phases are authorized:
- `ODD-01` — Desktop UI Stack (blocks Phase 3)
- `ODD-02` — Core Runtime Language (blocks Phase 0 & 2)
- `ODD-04` — Default Executor Policy for General Source Edits & Build/Test Commands (blocks Phase 4)
- `ODD-05` — Git Worktree Isolation Default (blocks Phase 4)
- `ODD-06` — Desktop Packaging & Update Mechanism (blocks Phase 6)

---

## 3. Cloudflare Tunnel / Access vs. ChatGPT Web MCP OAuth 2.1 Compatibility Analysis

Under `ODD-03`, the Owner-managed tunnel (Cloudflare Tunnel preferred) is strictly **transport/connectivity only**:
- Cloudflare Access alone **never** substitutes for application-layer MCP OAuth 2.1 + PKCE.
- Phase 1 (`PHASE-1-SPEC.md` and `RSK-07`) explicitly requires investigating and verifying compatibility between ChatGPT Web's remote MCP OAuth 2.1 + PKCE client behavior, the selected MCP SDK, and Cloudflare Tunnel / Cloudflare Access — specifically verifying that tunnel or Access policies do not intercept, alter, or break `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/token`, or `/mcp` preflight/metadata endpoints.
- Cloudflare Tunnel availability, account requirements, and free-plan limits must be empirically verified in Phase 1 rather than assumed.

---

## 4. Modified & Created Files Inventory (19 Files)

### Planning & Decisions (6)
- [UNRESOLVED-DESIGN-DECISIONS.md](../docs/planning/UNRESOLVED-DESIGN-DECISIONS.md)
- [ARCHITECTURE-DECISION-RECORDS.md](../docs/planning/ARCHITECTURE-DECISION-RECORDS.md)
- [PHASE-PLAN.md](../docs/planning/PHASE-PLAN.md)
- [ROADMAP.md](../docs/planning/ROADMAP.md)
- [PHASE-1-SPEC.md](../docs/planning/phases/PHASE-1-SPEC.md)
- [RISK-REGISTER.md](../docs/planning/RISK-REGISTER.md)

### Architecture (6)
- [MCP-ARCHITECTURE-AND-CONTRACT.md](../docs/architecture/MCP-ARCHITECTURE-AND-CONTRACT.md)
- [TARGET-ARCHITECTURE.md](../docs/architecture/TARGET-ARCHITECTURE.md)
- [SECURITY-AND-PERMISSION-MODEL.md](../docs/architecture/SECURITY-AND-PERMISSION-MODEL.md)
- [DATA-AND-STORAGE-ARCHITECTURE.md](../docs/architecture/DATA-AND-STORAGE-ARCHITECTURE.md)
- [EVENT-AND-EVIDENCE-SPECIFICATION.md](../docs/architecture/EVENT-AND-EVIDENCE-SPECIFICATION.md)
- [COMPONENT-BOUNDARIES.md](../docs/architecture/COMPONENT-BOUNDARIES.md)

### Product, Engineering & Indexes (6)
- [PRODUCT-REQUIREMENTS.md](../docs/product/PRODUCT-REQUIREMENTS.md)
- [DEPLOYMENT-AND-OPERATIONS.md](../docs/engineering/DEPLOYMENT-AND-OPERATIONS.md)
- [CONFIGURATION-AND-SECRETS-MANAGEMENT.md](../docs/engineering/CONFIGURATION-AND-SECRETS-MANAGEMENT.md)
- [REQUIREMENTS-TRACEABILITY.md](../docs/engineering/REQUIREMENTS-TRACEABILITY.md)
- [docs/README.md](../docs/README.md)
- [README.md](../README.md)

### Report (1)
- [GOV-DOC-OWNER-DECISIONS-AND-MCP-TOPOLOGY-UPDATE-01-REPORT.md](GOV-DOC-OWNER-DECISIONS-AND-MCP-TOPOLOGY-UPDATE-01-REPORT.md)

---

## 5. Verification Summary

All automated documentation checks were executed after the final edits:
- Obsolete cloud-gateway assumptions (`Workers Gateway`, `Cloudflare D1`, `Durable Objects`, `cloud-synced`, `cloud DB`, `remote metadata`, `Free-Tier Edge Worker`, `daily quota guards`, `adaptive polling`, `24/7`): `0` positive/assumed occurrences (only explicit negative prohibitions in `ODD-03` docs).
- Contradictory `PENDING OWNER DECISION` on `ODD-03`, `ODD-07`, `ODD-08`: `0` hits; `ODD-01`, `ODD-02`, `ODD-04`, `ODD-05`, `ODD-06` remain `PENDING OWNER DECISION`.
- Legacy/archive references (obsolete archive/reset paths and pre-greenfield task/decision prefixes): `0` hits.
- Markdown relative link validation across `README.md`, `docs/**/*.md`, and this report: `0` broken links.
- Phase 0–6 8-section structural check: `PASS` (`7/7` Phase specs).
- Secret pattern scan: `0` hits.
- `implementation/` scope boundary: untouched (`git diff --name-only -- implementation` contains only pre-existing `implementation/v2/mcp-cloud/wrangler.toml`).
