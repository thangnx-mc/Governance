# GOV-DOC-OWNER-DECISIONS-SYNCHRONIZATION-AND-REMAINING-ODDS-01 — Synchronization Report

**Task ID:** `GOV-DOC-OWNER-DECISIONS-SYNCHRONIZATION-AND-REMAINING-ODDS-01`  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Baseline SHA:** `566655b25f64a27e10c9768e36420cfa35fa7fd2`  
**Execution Mode:** Documentation-only synchronization  
**Status:** `DOCUMENTATION SYNCHRONIZATION COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER ACCEPTANCE`  
**Pre-Existing Local Working-Tree State:** `M implementation/v2/mcp-cloud/wrangler.toml` (untouched, unstaged, excluded from commit)

---

## 1. Decisions Synchronized & Final Statuses

| ID | Topic | Final Status | ADR | Key Scope |
|---|---|---|---|---|
| `ODD-01` | Desktop UI Stack | `OWNER DECIDED (Option B: React + TypeScript)` | `ADR-18` | React + TypeScript UI (`1`); **Electron vs. Tauri** remains a separate unresolved technical selection (not silently chosen). |
| `ODD-02` | Core Runtime Language | `OWNER DECIDED (Option A: Node.js / TypeScript Core Runtime)` | `ADR-19` | Single Node.js/TS Core Runtime in V1 for Core, MCP Server, and Provider Adapters; scoped Windows native helpers; no .NET Core runtime or .NET/Node IPC in V1 (V2 hybrid roadmap-only). |
| `ODD-03` | MCP Deployment Topology | `OWNER DECIDED (Option B: Local MCP + Owner-Managed Secure Tunnel)` | `ADR-15` | Loopback local MCP + on-demand Owner-managed tunnel; no cloud-hosted compute/Gateway/DB/queue/state; remote access depends on Internet + tunnel transport; local-only needs no tunnel. |
| `ODD-04` | General Source Edits & Build/Test Permissions | `OWNER DECIDED (Unified Review / Auto / Turbo + Two-Level Persistence)` | `ADR-20` | `Allow`/`Ask`/`Deny` rules, Owner ceiling, immutable `Deny`, independent sandbox, audit/evidence, Owner Kill Switch, `Turbo` non-bypass invariants, Global Default (`Auto`) in `settings.json` + independent Per-Chat Override in `governance.db`. |
| `ODD-07` | Validation Profile Execution | `ARCHITECT DELEGATED (Immutable Hash-Verified Profiles)` | `ADR-16` | Caller passes `profileId` only; server resolves approved manifest & verifies `manifestHash` internally; unknown/modified profiles fail closed. |
| `ODD-08` | Documentation Mutation | `ARCHITECT DELEGATED (Policy-Auto-Approved Bounded Doc Mutations)` | `ADR-17` | Bounded doc mutations inside `allowedDocRoots`; canonical path checks, protected-file blocks, atomic writes, backups, diffs, pre/post hashes, audit/recovery. |
| `ODD-05` | Git Worktree Isolation Default | `PENDING OWNER DECISION` | — | Unmodified; awaiting sequential Owner decision first. |
| `ODD-06` | Desktop Packaging & Update Mechanism | `PENDING OWNER DECISION` | — | Unmodified; remains untouched pending `ODD-05` Owner decision. |

---

## 2. Independent Architect Review Corrections Applied

1. **Zero Cloud Platform Dependencies Clarification:** Clarified across `UNRESOLVED-DESIGN-DECISIONS.md`, `ARCHITECTURE-DECISION-RECORDS.md`, `PHASE-1-SPEC.md`, `MCP-ARCHITECTURE-AND-CONTRACT.md`, `DATA-AND-STORAGE-ARCHITECTURE.md`, and `DEPLOYMENT-AND-OPERATIONS.md` that Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state**, while remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure, and local-only operation requires no tunnel.
2. **`run_validation_profile` Caller Contract:** Corrected `UNRESOLVED-DESIGN-DECISIONS.md`, `ARCHITECTURE-DECISION-RECORDS.md`, `PHASE-1-SPEC.md`, `MCP-ARCHITECTURE-AND-CONTRACT.md`, `SECURITY-AND-PERMISSION-MODEL.md`, `PRODUCT-REQUIREMENTS.md`, and `REQUIREMENTS-TRACEABILITY.md` to state explicitly that the caller supplies **`profileId` only** (never `manifestHash` or arbitrary shell) and the server resolves and verifies `manifestHash` internally.
3. **ADR Status Semantics:** Replaced the blanket "not binding" header in `ARCHITECTURE-DECISION-RECORDS.md` with an explicit Status Legend (`OWNER DECIDED`, `ARCHITECT DELEGATED`, `PROPOSED`) and assigned accurate per-ADR statuses (`ADR-15`, `ADR-18`–`20`: `OWNER DECIDED`; `ADR-16`–`17`: `ARCHITECT DELEGATED`; `ADR-01`–`14`: `PROPOSED`).

---

## 3. Modified & Created Files Inventory (24 Files)

- Planning & Decisions (10): [UNRESOLVED-DESIGN-DECISIONS.md](../docs/planning/UNRESOLVED-DESIGN-DECISIONS.md), [ARCHITECTURE-DECISION-RECORDS.md](../docs/planning/ARCHITECTURE-DECISION-RECORDS.md), [PHASE-PLAN.md](../docs/planning/PHASE-PLAN.md), [ROADMAP.md](../docs/planning/ROADMAP.md), [RISK-REGISTER.md](../docs/planning/RISK-REGISTER.md), [PHASE-0-SPEC.md](../docs/planning/phases/PHASE-0-SPEC.md), [PHASE-1-SPEC.md](../docs/planning/phases/PHASE-1-SPEC.md), [PHASE-2-SPEC.md](../docs/planning/phases/PHASE-2-SPEC.md), [PHASE-3-SPEC.md](../docs/planning/phases/PHASE-3-SPEC.md), [PHASE-4-SPEC.md](../docs/planning/phases/PHASE-4-SPEC.md)
- Architecture (6): [MCP-ARCHITECTURE-AND-CONTRACT.md](../docs/architecture/MCP-ARCHITECTURE-AND-CONTRACT.md), [SECURITY-AND-PERMISSION-MODEL.md](../docs/architecture/SECURITY-AND-PERMISSION-MODEL.md), [DATA-AND-STORAGE-ARCHITECTURE.md](../docs/architecture/DATA-AND-STORAGE-ARCHITECTURE.md), [TARGET-ARCHITECTURE.md](../docs/architecture/TARGET-ARCHITECTURE.md), [COMPONENT-BOUNDARIES.md](../docs/architecture/COMPONENT-BOUNDARIES.md), [SESSION-AND-MULTI-AGENT-COMMUNICATION.md](../docs/architecture/SESSION-AND-MULTI-AGENT-COMMUNICATION.md)
- Product, Engineering & Indexes (7): [USER-EXPERIENCE-PRINCIPLES.md](../docs/product/USER-EXPERIENCE-PRINCIPLES.md), [PRODUCT-REQUIREMENTS.md](../docs/product/PRODUCT-REQUIREMENTS.md), [DEPLOYMENT-AND-OPERATIONS.md](../docs/engineering/DEPLOYMENT-AND-OPERATIONS.md), [CONFIGURATION-AND-SECRETS-MANAGEMENT.md](../docs/engineering/CONFIGURATION-AND-SECRETS-MANAGEMENT.md), [REQUIREMENTS-TRACEABILITY.md](../docs/engineering/REQUIREMENTS-TRACEABILITY.md), [docs/README.md](../docs/README.md), [README.md](../README.md)
- Report (1): [GOV-DOC-OWNER-DECISIONS-SYNCHRONIZATION-AND-REMAINING-ODDS-01-REPORT.md](GOV-DOC-OWNER-DECISIONS-SYNCHRONIZATION-AND-REMAINING-ODDS-01-REPORT.md)

---

## 4. Verification Summary

All automated consistency and regression checks executed after final edits passed:
- Contradictory ODD/ADR statuses: `0` hits; blanket "not binding" removed; `ODD-05` & `ODD-06` remain `PENDING OWNER DECISION`.
- `.NET` as V1 Core Runtime or `WPF`/`WinUI` as selected UI framework: `0` hits.
- Silent selection of Electron or Tauri: `0` hits (explicitly recorded as open).
- `Turbo` boundary preservation & two-level permission persistence (`Auto` Global Default + independent Per-Chat Override): verified across all affected specs.
- Caller-supplied `manifestHash` implication in `run_validation_profile`: `0` hits.
- Obsolete cloud-gateway assumptions: `0` hits; Correction #1 phrasing verified.
- Relative Markdown link check: `0` broken links.
- Phase `0`–`6` 8-section structure check: `PASS` (`7/7`).
- Secret scan & legacy reference scan: `0` hits.
- `implementation/` scope boundary: untouched (`M implementation/v2/mcp-cloud/wrangler.toml` only).
