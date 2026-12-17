# Governance v2 Core Foundation (`GOV-P1-1` / `GOV-P1-1-R1`)

Zero-dependency Node.js foundation for Governance v2 (`%LOCALAPPDATA%\Governance\v2\`):

- `src/core-store.js`: Atomic single-file JSON replacement (`wx` temp file + `fsync` + bounded Windows `EPERM`/`EBUSY` rename retry), cross-process exclusive `.store.lock` (`withLock` with `timeoutMs=5000`, `staleAfterMs=30000`, dead-PID / lease-expiry stale recovery, token-verified release, and `cleanupOrphanTempFiles`), schema version checks, integrity verification, and secret-redacted `audit.jsonl`.
- `src/project-registry.js`: Canonical path registration without copying/moving external source; `..` segment rejection (even when resolving inside root), nearest-existing-ancestor symlink resolution (including nonexistent descendants and `allowedReadRoots`), and protected-segment enforcement on both canonical roots and relative paths.
- `src/owner-sid.js`: Configured Owner Windows SID bootstrap (`owner-policy.json` with `CurrentUser + SYSTEM` `FullControl` NTFS ACLs, inheritance disabled, `Deny` rules rejected) and fail-closed approval verification.
- `src/task-inbox.js`: Strict Task Inbox validator (`32 KB` limit, persisted `10/min` rate limit in `inbox.json`, `50` pending cap, `(projectId, taskId)` idempotency, fail-closed server-owned field rejection, lock-serialized mutations, and local-only approval).

## Guarantees & Known Limitations
- **Concurrency:** `withLock` serializes read-check-write mutations across processes on a single host. Storage guarantees are **locked read-modify-write + atomic single-file replacement**, NOT multi-file ACID transactions (e.g., if a crash occurs between writing `inbox.json` and appending `audit.jsonl`, `inbox.json` remains valid and `audit.jsonl` may omit the trailing event).
- **Approval Trust Boundary (`R6`):** Windows SID identifies the enrolled Windows account only, not Desktop process origin or verified human identity.
- **UI Confirmation Limitation:** Caller-supplied `confirm: true` on `enrollOwnerSid()` / `approveInboxTask()` is an API precondition only and is not proof of actual Governance Desktop UI confirmation until `GOV-P1-5` is implemented.

## Run Tests
```powershell
node --test implementation/v2/core/test/core-foundation.test.js
```
