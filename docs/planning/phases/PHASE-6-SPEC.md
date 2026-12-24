# Phase 6 Specification — Security Hardening, Integration Acceptance & Release Packaging

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-06` (Packaging/update mechanism)

## 1. Objective
Complete comprehensive end-to-end security hardening, full-platform integration acceptance across Desktop + Multi-Provider + Split View + Terminal + Hybrid MCP (Direct + App-backed), and Windows release packaging with rollback safety.

## 2. Scope
- Full security audit and negative matrix (prompt injection, path/symlink escape, OAuth bypass, process tree containment, secret redaction).
- Full-stack E2E acceptance suite covering `REQ-PRD-001`–`REQ-PRD-038` and `REQ-NFR-001`–`REQ-NFR-012`.
- Windows installer/packager with pre-finalize smoke verification and atomic rollback.

## 3. Dependencies
- Phase 5 and Owner resolution of `ODD-06`.

## 4. Deliverables
- Hardened release build & installer, and full security & E2E acceptance evidence package.

## 5. Acceptance Criteria
- All 12 non-functional requirements and 38 functional requirements verified with zero critical/high open security findings.
- Clean install, upgrade, and rollback verified on Windows 11.

## 6. Security Gates
- Independent security negative matrix `PASS`; zero secrets in packaged artifacts, logs, or UI diagnostics.

## 7. Test Strategy
- Full automated regression + CUA/UIA desktop acceptance + live Hybrid MCP acceptance + installer rollback verification.

## 8. Exit Criteria
- Independent Architect Review `PASS` and explicit Owner Release Acceptance.
