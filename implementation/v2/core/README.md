# Governance v2 Core Foundation (`GOV-P1-1`)

Zero-dependency Node.js foundation for Governance v2 (`%LOCALAPPDATA%\Governance\v2\`):

- `src/core-store.js`: Atomic JSON collections, schema version checks, integrity verification, and secret-redacted `audit.jsonl`.
- `src/project-registry.js`: Canonical path registration without copying/moving external source; traversal, symlink-escape, and protected-path enforcement.
- `src/owner-sid.js`: Configured Owner Windows SID bootstrap (`owner-policy.json` with `CurrentUser + SYSTEM` NTFS ACL) and fail-closed approval verification.
- `src/task-inbox.js`: Strict Task Inbox validator (`32 KB` limit, `10/min` rate limit, `50` pending cap, `(projectId, taskId)` idempotency, fail-closed server-owned field rejection, and local-only approval).

## Run Tests
```powershell
node --test implementation/v2/core/test/core-foundation.test.js
```
