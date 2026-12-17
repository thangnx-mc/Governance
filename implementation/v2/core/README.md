# Governance v2 Core Foundation (`GOV-P1-1` / `GOV-P1-1-R1` / `GOV-P1-1-R2` / `GOV-P1-1-R3`)

Zero-dependency Node.js foundation for Governance v2 (`%LOCALAPPDATA%\Governance\v2\`):

- `src/core-store.js`: Atomic single-file JSON replacement (`wx` temp file + `fsync` + bounded Windows `EPERM`/`EBUSY` rename retry), cross-process exclusive `.store.lock` (`withLock` with `timeoutMs=5000`, dead-PID-only stale reclamation serialized via `.store.lock.recover` where **only** the creator via `O_CREAT | O_EXCL` may release `.store.lock.recover`, token-verified release, and `cleanupOrphanTempFiles`), schema version checks, integrity verification, and secret-redacted `audit.jsonl`.
- `src/project-registry.js`: Canonical path registration without copying/moving external source; `..` segment rejection (even when resolving inside root), `lstatSync`-based nearest-existing-ancestor symlink/reparse-point resolution (`DANGLING_SYMLINK_BLOCKED` for unresolvable/dangling symlinks, nonexistent descendants, and `allowedReadRoots`), and protected-segment enforcement on both canonical roots and relative paths.
- `src/owner-sid.js`: Configured Owner Windows SID bootstrap (`owner-policy.json` with filesystem owner SID verification, `CurrentUser + SYSTEM` `FullControl` NTFS ACLs, inheritance disabled, `Deny` rules rejected) and fail-closed approval verification.
- `src/task-inbox.js`: Strict Task Inbox validator (`32 KB` limit, persisted `10/min` rate limit in `inbox.json`, `50` pending cap, `(projectId, taskId)` idempotency, fail-closed server-owned field rejection, lock-serialized mutations, and local-only approval).

## Guarantees & Known Limitations
- **Concurrency & Recovery Lock Protocol:** `withLock` serializes read-check-write mutations across cooperative processes on a single host. Live PIDs (on both `.store.lock` and `.store.lock.recover`) are **never** evicted solely because a time threshold expired. Only the process that atomically created `.store.lock.recover` via `O_CREAT | O_EXCL` (`wx`) may release it; contenders never auto-delete or displace `.store.lock.recover`. If a recovery owner crashes or `.store.lock.recover` is corrupt/aged past the grace window (`500ms`), `withLock` fails closed with `STORE_RECOVERY_LOCK_STALE` or `STORE_RECOVERY_LOCK_CORRUPT` (fresh partial writes wait up to `timeoutMs` and fail closed with `STORE_LOCK_TIMEOUT` without deletion). **Manual/Offline Recovery Procedure:** verify no Governance process is running, then remove `.store.lock.recover` before retrying. **Limitations:** Pure Node.js/Windows `fs` has no atomic check-and-unlink primitive; does not protect against OS-level PID reuse if a dead holder's PID is reassigned before inspection, malicious same-account processes (`R6`), or arbitrary OS/filesystem failures. Storage guarantees are **locked read-modify-write + atomic single-file replacement**, NOT multi-file ACID transactions.
- **Approval Trust Boundary (`R6`):** Windows SID identifies the enrolled Windows account only, not Desktop process origin or verified human identity.
- **UI Confirmation Limitation:** Caller-supplied `confirm: true` on `enrollOwnerSid()` / `approveInboxTask()` is an API precondition only and is not proof of actual Governance Desktop UI confirmation until `GOV-P1-5` is implemented.

## Run Tests
```powershell
node --test implementation/v2/core/test/core-foundation.test.js
```
