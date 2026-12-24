# Phase 0 Specification — Foundation, Source Replacement & Shared Contracts

**Status:** `IMPLEMENTED & REMEDIATED — PENDING INDEPENDENT RE-REVIEW & OWNER ACCEPTANCE`  
**Blocking Owner Decisions:** None (`ODD-02` resolved: single Node.js / TypeScript Core Runtime for V1)

## 1. Objective
Execute complete source-code replacement cleanup and establish the single **Node.js / TypeScript Core Runtime** (`ODD-02`, with explicitly scoped Windows native boundaries/helpers and no .NET Core runtime or .NET/Node IPC in V1) for Application Core (`2`), Workspace Management (`3`), Persistence & Recovery (`19`), Configuration & Secrets (`18`), Permission System (`16`), Execution Gateway (`9`), File & Worktree Management (`15`), Bounded Profile Runner (`10` core primitive), and Evidence & Audit System (`17`) — providing the shared contracts required by MCP (Phase 1) and Desktop App (Phase 3–4).

## 2. Scope
- **Complete Source-Code Replacement Cleanup:** Remove all tracked obsolete pre-greenfield files under `implementation/` (while preserving any Owner-protected pre-existing local uncommitted/ignored files untouched on disk) and establish the clean greenfield source root under `packages/core/` (plus root `package.json`, `tsconfig.json`, and `scripts/validate-docs.mjs`).
- SQLite WAL operational schema + migrations + crash recovery reconciliation.
- Workspace registration with canonical path confinement, traversal/symlink/junction blocking, atomic writes, diff generation, and pre-mutation backup snapshots.
- DPAPI (`CurrentUser`) + owner-only NTFS ACL secret store + deterministic secret redaction.
- Shared Permission Engine (`16`), bounded Windows Job Object profile runner, and append-only JSONL audit/evidence store (`17`).

## 3. Dependencies
- Architect/Owner baseline acceptance of the greenfield specifications (`ODD-02` resolved).

## 4. Deliverables
- Clean repository free of tracked obsolete pre-greenfield code/tests (`packages/core/` established).
- Core shared modules (`2`, `3`, `9`, `15`, `16`, `17`, `18`, `19`, `20`) and Phase 0 validation profiles (`typecheck`, `core-unit-tests`, `core-security-tests`, `doc-link-check`).
- Automated unit, concurrency, crash-recovery, atomic-backup, and security negative tests.

## 5. Acceptance Criteria
- Zero obsolete source code or old-architecture tests remain.
- Symlinks, junctions, `..` traversal, `.git`, `.env*`, and `*.dpapi.json` are blocked fail-closed.
- Atomic file mutations produce accurate diffs and pre-mutation `backupRef` snapshots.
- DPAPI secrets decrypt only for Owner SID and are redacted from all logs/evidence.

## 6. Security Gates
- Zero secrets in logs/SQLite plaintext; fail-closed policy evaluation on unknown tools, paths, or commands.

## 7. Test Strategy
- Real SQLite WAL tests, NTFS ACL/DPAPI tests, symlink/junction escape matrix, atomic write/backup tests, and Win32 Job Object tests in isolated temp workspaces.

## 8. Exit Criteria
- 100% Phase 0 tests passing, Independent Architect Review `PASS`, and Owner Phase 0 acceptance.
