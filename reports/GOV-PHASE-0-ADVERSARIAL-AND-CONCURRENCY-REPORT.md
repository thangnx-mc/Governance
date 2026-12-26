# GOV-PHASE-0-ADVERSARIAL-AND-CONCURRENCY-REPORT — Adversarial, Concurrency & Fault-Injection Verification

**Environment:** `Microsoft Windows NT 10.0.26300.0`, Node.js `v24.16.0`

## 1. Multi-Process Concurrency Tests (Real OS Processes)
- **File Ownership Lock Race (`storage-recovery.test.ts`):** 4 independent Node.js child processes raced simultaneously on SQLite WAL using 4 Windows path-casing/separator variants (`src/shared.ts`, `SRC\shared.ts`, `src/SHARED.TS`, absolute path). Result: `1` winner, `3` `isolationFallbackRequired: true`, non-winner release rejected (`LOCK_RELEASE_FORBIDDEN`), corroborated recovery succeeded after winner exited.
- **Audit Append Serialization Race (`policy-audit-redaction.test.ts`, `NEW-08`):** 4 independent Node.js child processes each appended 5 audit events concurrently (`20` total) into the same `security-audit.jsonl` (exercising Windows `EEXIST`/`EPERM` lockfile contention retry). Result: `verifyAuditChain()` returned `{ valid: true, count: 20 }`.
- **Evidence No-Clobber Race (`policy-audit-redaction.test.ts`, `NEW-09`):** The same 4 concurrent Node.js child processes raced to call `writeEvidence({ evidenceId: 'ev_race_shared', ... })`. Result: `1` creator succeeded, `3` failed with `EVIDENCE_ALREADY_EXISTS_IMMUTABLE`, and the winning payload was preserved intact.

## 2. Adversarial Security Tests
- **Profile Authorization & Manifest Mutation (`NEW-01`, `NEW-02`):** Tested missing auth (`OWNER_AUTH_REQUIRED`), `{ role: 'OWNER' }` spoof (`OWNER_AUTH_INVALID`), forged HMAC (`OWNER_AUTH_FORGED`), wrong scope (`OWNER_AUTH_SCOPE_MISMATCH`), wrong target (`OWNER_AUTH_TARGET_MISMATCH`), expired token (`OWNER_AUTH_EXPIRED`), token replay (`OWNER_AUTH_REPLAYED`), and top-level/array mutation (`TypeError`).
- **Secret Environment Denylist (`NEW-03`):** Tested 8 credential env patterns (`OPENAI_API_KEY`, `GOV_SECRET_TOKEN`, `GITHUB_TOKEN`, `DB_PASSWORD`, `AWS_ACCESS_KEY_ID`, `CLIENT_SECRET`, `PRIVATE_KEY`, `GOV_JOB_CFG`) — all rejected on registration (`SECRET_ENV_KEY_DENIED`) and stripped by `buildSanitizedChildEnv()`.
- **Streaming Byte-Bounded Output (`NEW-04`):** Spawned a child writing >2 MB concurrently to `stdout` and `stderr` with multibyte UTF-8 (`🚀`) at a `1023`-byte cap. Process exited `0` without deadlock, `truncated: true`, `Buffer.byteLength <= 1023`, zero `\uFFFD` replacement characters.
- **Permission Ceiling & Fail-Closed Settings (`NEW-05`):** Verified `ceiling: 'REVIEW'` blocks explicit `ALLOW` rules, explicit `DENY` beats `BOUNDARY_ASK`, non-boolean `killSwitchActive` fails closed, and deleted/corrupted `settings.json` fails closed via `evaluatePermissionWithSettings()`.
- **Forged Lock Admin Release & Live-Process Liveness (`NEW-06`, `XC-01`, `XC-02`):** Verified `{ ownerAdminOverride: true }`, wrong scope, forged HMAC, and replayed tokens all fail closed; verified `ALIVE` PID + `TERMINAL` session fails closed (`OWNER_PROCESS_STILL_ALIVE_DESPITE_TERMINAL_SESSION`); verified startup reconciliation skips live PIDs (`liveCommandsSkipped=1`).
- **Windows Path Alias Attacks (`NEW-07`):** Verified NTFS junctions, `..` traversal, `.git.`/`.git `/`state.`, NTFS ADS (`:ads`), reserved device names (`NUL`, `CON.txt`), drive-relative (`C:docs/ok.md`), extended/UNC (`\\?\...`, `\\localhost\c$`), trailing space in directory segment, and NFC/NFD Unicode equivalence.
- **DPAPI/ACL Tampering (`AUD-05`, `XC-03`):** Verified `icacls.exe /inheritance:e` triggers `SECRET_ACL_VERIFICATION_FAILED` and corrupted envelope triggers `INVALID_DPAPI_ENVELOPE`.

## 3. Deterministic Fault-Injection Tests
- **Atomic File Writes (`NEW-10`, `path-atomic-backup.test.ts`):** Verified `PARTIAL_WRITE_LOOP` (3-byte chunk loop completes intact), `ZERO_BYTE_WRITE`, `AFTER_WRITE`, `FSYNC_FAILED`, `CLOSE_FAILED`, `BEFORE_RENAME`, `RENAME_FAILED`, and `CLEANUP_FAILED` (preserving original file and surfacing `TEMP_CLEANUP_FAILED`), plus repeated `correlationId` backup non-collision.
- **Windows Job Object & Native Handle Cleanup (`P1.1`–`P1.19`):** All `windows-native.test.ts` tests (`9/9 PASS`, `391366.47ms`) verified real OS process termination and handle cleanup via `withProcessSupervisor`.
