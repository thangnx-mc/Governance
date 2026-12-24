# Phase 6 Specification — Security Hardening, Integration Acceptance & Release Packaging

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `Electron vs. Tauri` host selection (gates concrete installer/updater technology; `ODD-06` EXE + In-App Auto Update decided)

## 1. Objective
Complete comprehensive end-to-end security hardening, full-platform integration acceptance across Desktop + Multi-Provider + Split View + Terminal + Hybrid MCP (Direct + App-backed), and Windows release packaging with rollback safety.

## 2. Scope
- Full security audit and negative matrix (prompt injection, path/symlink escape, OAuth bypass, process tree containment, secret redaction).
- Full-stack E2E acceptance suite covering `REQ-PRD-001`–`REQ-PRD-038` and `REQ-NFR-001`–`REQ-NFR-012`.
- Windows `Governance-Setup.exe` per-user default installer (`%LOCALAPPDATA%\Programs\Governance\`, no unnecessary admin elevation) + user-controlled in-app auto-update (`ODD-06`, superseding Portable ZIP/PowerShell and MSIX/WinGet for V1; WinGet future channel only): double-click install with shortcuts, manual/background update checks, user authorize/postpone/skip, cryptographic publisher authenticity verification (Authenticode / pinned signing key — never hash alone), key rotation & expiry/revocation fail-closed checks, `Restart to Update`, staged replacement in `%LOCALAPPDATA%\Governance\updates\staging\` (never modifying in-use binaries), rollback on install/startup failure, and externalized user data/workspaces/config/credentials under `%LOCALAPPDATA%\Governance\`.
- Framework-agnostic packaging/update contracts evaluated against the final `Electron vs. Tauri` host decision (`ODD-01`).

## 3. Dependencies
- Phase 5 and technical evaluation/selection of `Electron vs. Tauri` (`ODD-01`) for concrete installer/updater implementation (`ODD-06` decided).

## 4. Deliverables
- Hardened release build, `Governance-Setup.exe` installer, user-controlled auto-updater, and full security & E2E acceptance evidence package.

## 5. Acceptance Criteria
- All 12 non-functional requirements and 38 functional requirements verified with zero critical/high open security findings.
- Clean install, upgrade, and rollback verified on Windows 11.

## 6. Security Gates
- Independent security negative matrix `PASS`; zero secrets in packaged artifacts, logs, or UI diagnostics.

## 7. Test Strategy
- Full automated regression + CUA/UIA desktop acceptance + live Hybrid MCP acceptance + `Governance-Setup.exe` install, update-staging, interrupted-download, `Restart to Update`, and rollback verification.

## 8. Exit Criteria
- Independent Architect Review `PASS` and explicit Owner Release Acceptance.
