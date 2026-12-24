# Phase 0 Specification — Foundation, Core Runtime & Security Baseline

**Status:** `PROPOSED — NOT AUTHORIZED`  
**Blocking Owner Decisions:** `ODD-02` (Core runtime language)

## 1. Objective
Establish the greenfield Application Core (`2`), Workspace & Project Management (`3`), Persistence & Recovery (`19`), Configuration & Secrets (`18`), Permission & Authorization System (`16`), Execution Gateway (`9`), File & Worktree Management (`15`), and Evidence & Audit System (`17`).

## 2. Scope
- **Complete Source-Code Replacement Cleanup:** Remove obsolete application source code, obsolete MCP source code, obsolete old-architecture tests, and obsolete runtime/packaging implementations (no compatibility layers unless explicitly approved by the Owner).
- SQLite WAL operational database schema + migrations + crash recovery reconciliation.
- Workspace/project registration with canonical path confinement, traversal/symlink/junction blocking, and protected segment denial.
- DPAPI (`CurrentUser`) + owner-only NTFS ACL secret store + deterministic secret redaction.
- Permission policy engine (Owner approval vs policy auto-approval) and Execution Gateway choke point.
- Append-only JSONL security audit and structured evidence store.
- Git worktree create/list/cleanup primitives.

## 3. Dependencies
- Owner resolution of `ODD-02` and Architect approval of greenfield baseline.

## 4. Deliverables
- Core runtime modules (`2`, `3`, `9`, `15`, `16`, `17`, `18`, `19`, `20`).
- Automated unit, concurrency, crash-recovery, and security negative tests.

## 5. Acceptance Criteria
- All file mutations and command checks route exclusively through Execution Gateway (`9`).
- Symlinks, junctions, `..` traversal, `.git`, `.env*`, and `*.dpapi.json` are blocked fail-closed.
- DPAPI secrets decrypt only for current Owner SID and are redacted from all logs/evidence.
- Crash recovery reconciles interrupted states cleanly.

## 6. Security Gates
- Zero secrets in logs/SQLite plaintext.
- Fail-closed policy evaluation on unknown tools, paths, or commands.

## 7. Test Strategy
- Real SQLite WAL tests, NTFS ACL/DPAPI tests, symlink/junction escape matrix, and atomic crash-recovery tests in isolated temp workspaces.

## 8. Exit Criteria
- 100% Phase 0 tests passing, Independent Architect Review `PASS`, and Owner Phase 0 acceptance.
