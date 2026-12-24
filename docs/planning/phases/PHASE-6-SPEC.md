# Phase 6 Specification — Security Hardening, Integration Acceptance & Release Packaging

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-06` (Packaging/update mechanism)

## 1. Objective
Complete comprehensive end-to-end security hardening, full-platform integration acceptance across Desktop + Multi-Provider + Split View + Terminal + Hybrid MCP, Windows release packaging with rollback safety, and retirement of legacy pre-greenfield code.

## 2. Scope
- Full security audit and negative matrix (prompt injection, path/symlink escape, OAuth bypass, process tree containment, secret redaction).
- Full-stack E2E acceptance suite covering `REQ-PRD-001`–`REQ-PRD-035` and `REQ-NFR-001`–`REQ-NFR-012`.
- Windows installer/packager with pre-finalize smoke verification and atomic rollback.
- Owner-authorized archival/removal of deprecated legacy V1/V2 implementations per [Component Boundaries](../../architecture/COMPONENT-BOUNDARIES.md).

## 3. Dependencies
- Phase 4, Phase 5, and Owner resolution of `ODD-06`.

## 4. Deliverables
- Hardened release build & installer, full security & E2E acceptance evidence package, legacy retirement report.

## 5. Acceptance Criteria
- All 12 non-functional requirements and 35 functional requirements verified with zero critical/high open security findings.
- Clean install, upgrade, and rollback verified on Windows 11.

## 6. Security Gates
- Independent security negative matrix `PASS`; zero secrets in packaged artifacts, logs, or UI diagnostics.

## 7. Test Strategy
- Full automated regression + CUA/UIA desktop acceptance + live Hybrid MCP acceptance + installer rollback verification.

## 8. Exit Criteria
- Independent Architect Review `PASS` and explicit Owner Release Acceptance.
