# Governance v2 Core Foundation (`GOV-P1-1` / `GOV-P1-1-R1` / `GOV-P1-1-R2`)

Zero-dependency Node.js foundation for Governance v2 (`%LOCALAPPDATA%\Governance\v2\`):

- `src/core-store.js`: Atomic single-file JSON replacement (`wx` temp file + `fsync` + bounded Windows `EPERM`/`EBUSY` rename retry), cross-process exclusive `.store.lock` (`withLock` with `timeoutMs=5000`, dead-PID-only stale reclamation serialized via `.store.lock.recover` with double-checked PID/token re-verification, token-verified release, and `cleanupOrphanTempFiles`), schema version checks, integrity verification, and secret-redacted `audit.jsonl`.
- `src/project-registry.js`: Canonical path registration without copying/moving external source; `..` segment rejection (even when resolving inside root), `lstatSync`-based nearest-existing-ancestor symlink/reparse-point resolution (`DANGLING_SYMLINK_BLOCKED` for unresolvable/dangling symlinks, nonexistent descendants, and `allowedReadRoots`), and protected-segment enforcement on both canonical roots and relative paths.
- `src/owner-sid.js`: Configured Owner Windows SID bootstrap (`owner-policy.json` with filesystem owner SID verification, `CurrentUser + SYSTEM` `FullControl` NTFS ACLs, inheritance disabled, `Deny` rules rejected) and fail-closed approval verification.
- `src/task-inbox.js`: Strict Task Inbox validator (`32 KB` limit, persisted `10/min` rate limit in `inbox.json`, `50` pending cap, `(projectId, taskId)` idempotency, fail-closed server-owned field rejection, lock-serialized mutations, and local-only approval).

## Guarantees & Known Limitations
- **Concurrency & Lock Limitations:** `withLock` serializes read-check-write mutations across cooperative processes on a single host. Live PIDs are **never** evicted solely because a lease expired; stale reclamation occurs only when the recorded PID is dead (`ESRCH`) or a corrupt lockfile ages past `2000ms`, using `.store.lock.recover` and re-verifying PID/token before renaming. **Limitations:** Does not protect against OS-level PID reuse if a dead holder's PID is reassigned before inspection, does not defend against malicious same-account processes (`R6` same-account trust boundary) or arbitrary OS/filesystem failures, and machine sleep/hibernation does not affect live-PID liveness checks. Storage guarantees are **locked read-modify-write + atomic single-file replacement**, NOT multi-file ACID transactions (e.g., if a crash occurs between writing `inbox.json` and appending `audit.jsonl`, `inbox.json` remains valid and `audit.jsonl` may omit the trailing event).
- **Approval Trust Boundary (`R6`):** Windows SID identifies the enrolled Windows account only, not Desktop process origin or verified human identity.
- **UI Confirmation Limitation:** Caller-supplied `confirm: true` on `enrollOwnerSid()` / `approveInboxTask()` is an API precondition only and is not proof of actual Governance Desktop UI confirmation until `GOV-P1-5` is implemented.

## Run Tests
```powershell
node --test implementation/v2/core/test/core-foundation.test.js
```
