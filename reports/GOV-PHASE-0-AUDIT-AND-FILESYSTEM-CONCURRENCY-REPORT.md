# GOV-PHASE-0-AUDIT-AND-FILESYSTEM-CONCURRENCY-REPORT — Audit Lock, Atomic Mutation & TOCTOU

## 1. Crash-Safe Cross-Process Audit Lock (`IR-03`, [audit-evidence.ts](../packages/core/src/audit-evidence.ts))
- `withCrossProcessLockFile()` ([atomic-file.internal.ts](../packages/core/src/atomic-file.internal.ts)) writes `{ pid, acquiredAtMs, nonce }` via `openSync('wx')` + `fsyncSync`.
- On contention (`EEXIST`/`EPERM`/`EACCES`), recovery only runs when `ageMs >= staleAfterMs` AND `isPidAlive(pid) === false`, using atomic `fs.renameSync(lockPath, claimPath)` so at most one concurrent recoverer wins. Live owners (`LOCK_HELD_BY_LIVE_PROCESS`) and ambiguous/corrupt locks (`LOCK_AMBIGUOUS_FAIL_CLOSED`) fail closed.
- Both `readAuditEvents()` and `verifyAuditChain()` acquire the same cross-process lock so readers never observe partial lines.
- Verified in [policy-audit-redaction.test.ts](../packages/core/test/policy-audit-redaction.test.ts) (`IR-03`, `NEW-08 & NEW-09`): real child crash (`exit 1`) + 2-process concurrent recovery + live-owner rejection + 4-process concurrent append (`20/20` valid chained events).

## 2. Atomic Documentation Mutation & TOCTOU Defense (`IR-04`, `IR-05`, [atomic-file.ts](../packages/core/src/atomic-file.ts))
- `mutateFileWithBackupInternal()` serializes read -> `lstatSync` symlink/directory check -> `expectedPreMutationSha256` conflict check -> collision-free no-clobber `.bak` (`linkSync`) -> `writeAllSync` + `fsyncSync` + `renameSync` inside `withCrossProcessLockFile()`.
- `mutateConfinedFileWithBackup()` validates `resolveConfinedPath()` before locking, re-validates inside the lock before reading, and re-validates in `beforeRenameCheck` immediately prior to `fs.renameSync`.
- **Documented Node.js Limitation:** Standard Node.js `fs.renameSync()` operates on paths rather than Win32 `SetFileInformationByHandle(FileRenameInfo)` handle-pinned renames; `beforeRenameCheck` + `lstatSync` minimizes the window within ODD-02 Node.js bounds.
- Verified in [path-atomic-backup.test.ts](../packages/core/test/path-atomic-backup.test.ts) (`IR-04 & IR-05`): real 2-process concurrent mutation produced a linearizable SHA-256 chain (`v0 -> post1 == pre2 -> post2`) with both backups intact; optimistic conflict and TOCTOU junction swap both failed closed.
