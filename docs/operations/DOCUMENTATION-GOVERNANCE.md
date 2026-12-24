# Governance — Documentation Governance

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`

---

## 1. Seven-Tier Documentation Hierarchy

| Tier | Category | Canonical Location |
|---|---|---|
| **Tier 1** | Product Constitution, Requirements, UX, Non-Goals | `docs/product/` |
| **Tier 2** | Target Architecture, Boundaries, Contracts, Security, Data | `docs/architecture/` |
| **Tier 3** | ADRs & Decision Log (`ODD-*`) | `docs/decisions/` |
| **Tier 4** | Operating Rules, Policies & Strategies | `docs/operations/` |
| **Tier 5** | Roadmap, Phase Plan, Phase Specs (`PHASE-0`–`PHASE-6`), RTM, Risks | `docs/planning/` & `docs/planning/phases/` |
| **Tier 6** | Canonical Index & Root Entry | `docs/README.md`, `README.md` |
| **Tier 7** | Immutable Execution Reports & Archives | `reports/`, `docs/archive/`, `docs/reset/` |

## 2. Source-of-Truth & Archival Rules

- **Single Source of Truth:** Do not duplicate requirements, schemas, or phase criteria across multiple active files; cross-link instead.
- **Strict Archive Separation:** Historical pre-greenfield specs under `docs/archive/` and historical reports under `reports/` are immutable records labeled `ARCHIVED / LEGACY / NOT PART OF CURRENT BASELINE` and must never contradict or constrain active Tiers 1–6.
- **Link & Schema Integrity:** Every change to active `docs/` must pass relative Markdown link verification and structural checks.
