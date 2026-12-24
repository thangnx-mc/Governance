# Governance — Data Model, Persistence & Worktree Architecture

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `15. File & Worktree Management`, `18. Configuration & Secrets Management`, `19. Persistence & Recovery`

---

## 1. Local-First Storage Strategy

All Governance state lives strictly locally on the Owner's Windows machine under `%LOCALAPPDATA%\Governance\` (with zero cloud DB, zero Cloudflare D1, and zero persistent cloud application state):
- **Relational Operational Store (`governance.db`, SQLite WAL):** Stores workspaces, sessions, nested/forked session links, turn messages, `Orchestrator <-> Executor` protocol messages, worktree bindings, command execution records, and Mode A broker request states.
- **Append-Only Audit & Evidence Logs (`audit/*.jsonl`, `evidence/*.json`):** Immutable, human-inspectable execution evidence and security audit events.
- **Configuration & Secrets:** Non-sensitive settings in atomic JSON (`settings.json`); sensitive provider API keys and OAuth tokens in DPAPI-encrypted envelopes (`secrets/*.dpapi.json`) with owner-only NTFS ACLs.

---

## 2. Core Data Entities

- `Workspace`: `workspaceId`, `name`, `canonicalRootPath`, `allowedReadRoots[]`, `defaultWorktreeRoot`, `activePolicyProfileId`, `createdAtUtc`.
- `WorktreeGroup`: `worktreeId`, `workspaceId`, `branchName`, `worktreePath`, `status` (`ACTIVE` | `MERGED` | `REMOVED`).
- `Session`: `sessionId`, `workspaceId`, `parentSessionId`, `rootSessionId`, `forkedFromSessionId`, `forkedFromTurnId`, `worktreeId`, `role` (`ORCHESTRATOR` | `EXECUTOR`), `providerId`, `modelId`, `state`, `createdAtUtc`, `updatedAtUtc`.
- `Message`: `messageId`, `sessionId`, `seq`, `senderRole`, `content`, `structuredPayloadJson`, `correlationId`, `createdAtUtc`.
- `CommandExecution`: `executionId`, `sessionId`, `correlationId`, `shell`, `command`, `cwd`, `pid`, `status`, `exitCode`, `durationMs`, `startedAtUtc`, `endedAtUtc`.
- `McpRequest`: `requestId`, `idempotencyKey`, `correlationId`, `mode` (`DIRECT` | `APP_BACKED`), `toolName`, `status`, `enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`.

---

## 3. Atomic Writes & Crash Recovery

1. **SQLite WAL + `busy_timeout`:** Ensures atomic multi-row updates (e.g., creating a nested session + recording delegation message in one transaction).
2. **Atomic JSON, Pre/Post Hashes & Pre-Mutation Backups:** Write to `.tmp` in same directory, flush, atomic rename. Direct MCP documentation updates/patches (`13A`) snapshot pre-mutation file contents under `%LOCALAPPDATA%\Governance\backups\<workspaceId>\<correlationId>\`, record `preMutationSha256` and `postMutationSha256`, and return `backupRef` for recovery.
3. **Startup Reconciliation:** On launch, any `CommandExecution` or `Session` left in `RUNNING` state from an ungraceful exit is reconciled to `INTERRUPTED_BY_CRASH`, and Job Object cleanup guarantees no lingering child processes.
4. **Git Worktree Management (`15`):** Creates/lists/cleans isolated Git worktrees per parallel Executor session when worktree isolation is enabled, preventing concurrent file-edit collisions.
