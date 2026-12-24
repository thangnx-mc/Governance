# Governance — Data Model, Persistence & Worktree Architecture

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `15. File & Worktree Management`, `18. Configuration & Secrets Management`, `19. Persistence & Recovery`

---

## 1. Local-First Storage Strategy

All Governance state lives strictly locally on the Owner's Windows machine under `%LOCALAPPDATA%\Governance\` — kept **strictly outside replaceable application binaries** so `Governance-Setup.exe` upgrades and rollbacks never overwrite or delete user data, workspaces, settings, or credentials (`ODD-06`). Direct MCP has **no cloud-hosted compute, Gateway, database, queue, or persistent application state** (remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure; local-only operation requires no tunnel):
- **Relational Operational Store (`governance.db`, SQLite WAL):** Stores workspaces, sessions, nested/forked session links, turn messages, `Orchestrator <-> Executor` protocol messages, worktree bindings, command execution records, and Mode A broker request states.
- **Append-Only Audit & Evidence Logs (`audit/*.jsonl`, `evidence/*.json`):** Immutable, human-inspectable execution evidence and security audit events.
- **Configuration & Secrets:** Non-sensitive settings in atomic JSON (`settings.json`); sensitive provider API keys and OAuth tokens in DPAPI-encrypted envelopes (`secrets/*.dpapi.json`) with owner-only NTFS ACLs.

---

## 2. Core Data Entities

- `Workspace`: `workspaceId`, `name`, `canonicalRootPath`, `allowedReadRoots[]`, `defaultWorktreeRoot`, `activePolicyProfileId`, `createdAtUtc`.
- `WorktreeGroup`: `worktreeId`, `workspaceId`, `branchName`, `worktreePath`, `status` (`ACTIVE` | `MERGED` | `REMOVED`).
- `Session`: `sessionId`, `workspaceId`, `parentSessionId`, `rootSessionId`, `forkedFromSessionId`, `forkedFromTurnId`, `worktreeId`, `role` (`ORCHESTRATOR` | `EXECUTOR`), `providerId`, `modelId`, `permissionMode` (`REVIEW` | `AUTO` | `TURBO`), `permissionModeSource` (`INHERITED_DEFAULT` | `EXPLICIT_OVERRIDE`), `state`, `createdAtUtc`, `updatedAtUtc`. (Per-chat `permissionMode` is persisted per session in `governance.db`, strictly separated from `globalDefaultPermissionMode` in `settings.json`.)
- `Message`: `messageId`, `sessionId`, `seq`, `senderRole`, `content`, `structuredPayloadJson`, `correlationId`, `createdAtUtc`.
- `CommandExecution`: `executionId`, `sessionId`, `correlationId`, `shell`, `command`, `cwd`, `pid`, `status`, `exitCode`, `durationMs`, `startedAtUtc`, `endedAtUtc`.
- `McpRequest`: `requestId`, `idempotencyKey`, `correlationId`, `mode` (`DIRECT` | `APP_BACKED`), `toolName`, `status`, `enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`.

---

## 3. Atomic Writes & Crash Recovery

1. **SQLite WAL + `busy_timeout`:** Ensures atomic multi-row updates (e.g., creating a nested session + recording delegation message in one transaction).
2. **Atomic JSON, Pre/Post Hashes & Pre-Mutation Backups:** Write to `.tmp` in same directory, flush, atomic rename. Direct MCP documentation updates/patches (`13A`) snapshot pre-mutation file contents under `%LOCALAPPDATA%\Governance\backups\<workspaceId>\<correlationId>\`, record `preMutationSha256` and `postMutationSha256`, and return `backupRef` for recovery.
3. **Startup Reconciliation:** On launch, any `CommandExecution` or `Session` left in `RUNNING` state from an ungraceful exit is reconciled to `INTERRUPTED_BY_CRASH`, and Job Object cleanup guarantees no lingering child processes.
4. **Adaptive Workspace Isolation, File Ownership Lock & Git Worktree Management (`15`, `ODD-05`):**
   - **Workspace Policy:** Single Executor uses the Shared Workspace; Read-only Subagents inherit the workspace; Write Subagents require File Ownership or an isolated workspace; Parallel Executors use isolated Git worktrees by default; Swarm / Agent Teams (future stage) require workspace ownership plus an integration gate.
   - **File Ownership Lock (`file_ownership_locks`):** Persists `agentId`, `sessionId`, `workspaceId`, `canonicalPath`, `acquiredAtUtc`, `heartbeatAtUtc`, `leaseMs`, and `status` (`ACTIVE` | `RELEASED` | `RECOVERED_STALE`). Acquisition and release are transactional in SQLite (`UNIQUE` active lock per `(workspaceId, canonicalPath)`); release requires matching `(agentId, sessionId)` (or explicit Owner override) to protect active writers. **Stale-lock recovery never uses timeout alone** — it requires expired lease/heartbeat **plus** corroborated dead/exited owner process or crashed/terminated session state. Falls back to isolated Git worktree execution whenever independent write ownership cannot be established safely.
   - **Crash Preservation:** Uncommitted and unprotected changes from an unexpectedly terminated Agent are **always preserved** for recovery — never automatically deleted.
   - **Integration Gate:** Workspace isolation is distinct from Multi-Agent Orchestration; every Agent's changes must be reviewed and verified before integration and must never silently overwrite another Agent's changes.
