# Phase Plan

**Owner:** Project Owner  
**Purpose:** Current phase breakdown, entry/exit criteria, and dependencies aligned with [Roadmap](ROADMAP.md).  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

## Active Phase: `P0 — Reset, Inventory & Canonical Docs`
- **Active Task:** `GOV-RESET-P0-C1-R1 — Inventory Precision & Approval-State Correction` (following `GOV-RESET-P0` at `b111a672bd1e768c731663a8165b08a500cca1e0` and `GOV-RESET-P0-C1` at `0964420d00a8094664ef52272bbad2ed3e39dfb2`).
- **Entry Criteria:** Owner product-reset directive approved; `GOV-RESET-P0` baseline committed.
- **Deliverables:**
  - Refined `docs/reset/COMPLETE-WORKSPACE-INVENTORY.md` & `docs/reset/WORKSPACE-INVENTORY.json` (`schemaVersion: 2`, split legacy entries, `REMOVE_PENDING_OWNER_APPROVAL` for `C:\PROJECT\broker-test`).
  - Updated `DATA-AND-STORAGE-ARCHITECTURE.md`, `PROJECT-INVENTORY.md`, `REPOSITORY-CLEANUP-PLAN.md`, `ROADMAP.md`, `PHASE-PLAN.md`.
  - Updated audit report `reports/reset/GOV-RESET-P0-C1-CLEANUP-AUDIT.md`.
- **Exit Criteria:** Independent Architect review and Owner approval of `GOV-RESET-P0` and `GOV-RESET-P0-C1` (including `C1-R1`) before `P1` begins.

## Next Phase: `P1 — Core Platform & Project/Task Store Design` *(Not Started)*
- **Blocked On:** Independent Architect review AND Owner approval of both `GOV-RESET-P0` and `GOV-RESET-P0-C1` (including `C1-R1`).
- **Scope:** Detailed Core service specification, Task Inbox contract, and migration plan from frozen v1.
