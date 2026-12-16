# Phase Plan

**Owner:** Project Owner  
**Purpose:** Current phase breakdown, entry/exit criteria, and dependencies aligned with [Roadmap](ROADMAP.md).  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

## Active Phase: `P0 — Reset, Inventory & Canonical Docs`
- **Task:** `GOV-RESET-P0`
- **Entry Criteria:** Owner product-reset directive approved; repository clean at `4afd72baea3821ff23bd1988bd9a9ed59b075d26`.
- **Deliverables:**
  - Phase A archaeology (`docs/reset/PROJECT-INVENTORY.md`, `LEGACY-ARCHITECTURE-MAP.md`, `REPOSITORY-CLEANUP-PLAN.md`).
  - Reconstructed canonical `docs/` hierarchy.
  - Phase C safe cleanup (root `README.md`, `.gitignore`, archived legacy docs/reports, `implementation/LEGACY-FREEZE.md`).
- **Exit Criteria:** All validation checks pass; independent Architect review and Owner approval of reconstructed docs before `P1` begins.

## Next Phase: `P1 — Core Platform & Project/Task Store Design` *(Not Started)*
- **Blocked On:** Owner approval of `GOV-RESET-P0`.
- **Scope:** Detailed Core service specification, Task Inbox contract, and migration plan from frozen v1.
