# GOV-P1-1 — Core Foundation Implementation Report (`GOV-P1-1-R3` Updated)

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**GOV-P1-1 Baseline:** `0e8f6f5e67fb548cdd02997b4caa307351eba6e8` (`origin/main`)  
**GOV-P1-1-R1 Baseline:** `7074aeeef42d05711baf9104c715eebf7e3059de` (`origin/main`)  
**GOV-P1-1-R2 Baseline:** `617685e3f12419666878b2bf3418f34eb4bbf32b` (`origin/main`)  
**GOV-P1-1-R3 Baseline:** `6c7e4e77db64cd6e4b7f1d6442036fdcd69bb619` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Files Created / Modified
- **Core Implementation (`implementation/v2/core/` — zero external npm dependencies):**
  - `implementation/v2/core/README.md` (updated in `R1`/`R2`/`R3` with locking/recovery guarantees and limitations)
  - `implementation/v2/core/src/index.js`
  - `implementation/v2/core/src/core-store.js` (updated in `R1`/`R2`/`R3`: `.store.lock` cross-process lock, creator-only `.store.lock.recover` ownership & fail-closed stale/corrupt recovery, orphan temp cleanup, persisted `rateLimitTimestamps` schema)
  - `implementation/v2/core/src/project-registry.js` (updated in `R1`/`R2`: `..` segment rejection, `lstatSync`-based nearest-existing-ancestor & dangling-symlink detection, `allowedReadRoots` symlink validation, protected root-segment checks, lock-wrapped registration)
  - `implementation/v2/core/src/owner-sid.js` (updated in `R1`/`R2`: filesystem owner SID verification + `Owner + SYSTEM FullControl` ACL verification, lock-wrapped enrollment, documented `confirm: true` API limitation)
  - `implementation/v2/core/src/task-inbox.js` (updated in `R1`: lock-serialized `submitTask`/`approveInboxTask`, persisted `10/min` rate limit in `inbox.json`)
  - `implementation/v2/core/test/core-foundation.test.js` (expanded in `R1`/`R2`/`R3` to 17 tests)
- **Updated Docs:**
  - `docs/planning/PHASE-PLAN.md` (updated `GOV-P1-1-R1` status; removed stale `GOV-P1-R6` pending-approval wording)
- **Report:**
  - `reports/p1/GOV-P1-1-CORE-FOUNDATION-REPORT.md`

## 2. Store Schema, Locking & Concurrency Guarantees (`core-store.js`)
- Default root: `%LOCALAPPDATA%\Governance\v2\` (overridable for isolated tests).
- Manages `store-meta.json` (`schemaVersion: 1`), `projects.json`, `tasks.json`, `inbox.json` (with persisted `rateLimitTimestamps: []`), `evidence.json`, and `audit.jsonl`.
- **Cross-Process Lock (`withLock`):** Uses exclusive `O_CREAT | O_EXCL` (`wx`) `.store.lock` containing `{ pid, token, acquiredAtUtc, acquiredAtMs, staleAfterMs }`, with in-process re-entrancy (`lockDepth`) and `5000ms` default `timeoutMs` (`STORE_LOCK_TIMEOUT` / HTTP `409`).
- **Stale-Lock & Recovery-Lock Ownership Protocol (`R2`/`R3`):** Never evicts a live PID on `.store.lock` or `.store.lock.recover` merely because a time threshold expires. Reclamation of `.store.lock` is serialized via `.store.lock.recover` (`O_CREAT | O_EXCL` / `wx`) and revalidates `.store.lock` PID and `token` immediately before renaming/unlinking. **Only the creator of `.store.lock.recover` may release it**; contenders never auto-delete or displace `.store.lock.recover`. If `.store.lock.recover` belongs to a dead PID or is corrupt past the `500ms` grace window, `withLock` fails closed (`STORE_RECOVERY_LOCK_STALE` / `STORE_RECOVERY_LOCK_CORRUPT`); fresh partial writes fail closed with `STORE_LOCK_TIMEOUT` without deletion. Manual/offline recovery: verify no Governance process is running and remove `.store.lock.recover` before retrying.
- **Lock & Transaction Limitations:** Pure Node.js/Windows `fs` lacks an atomic check-and-unlink primitive; does not protect against OS-level PID reuse if a dead holder's PID is reassigned before inspection, does not defend against malicious same-account processes (`R6`), and does not claim immunity to all OS/filesystem failures. `writeJsonAtomic()` provides locked read-modify-write + atomic single-file replacement, **not** multi-file ACID transactions across separate collection/audit files.

## 3. Project Registry Validation & Symlink Hardening (`project-registry.js`)
- Registers projects by canonical absolute path (`path.resolve` + `fs.realpathSync`) without copying or moving external source trees; `registerProject()` is serialized via `coreStore.withLock()`.
- Rejects protected segments (`.git`, `credentials`, `state`, `node_modules`, `bin`, `obj`, `*.dpapi.json`, `.env*`) in both `canonicalRootPath` (`PROHIBITED_ROOT_PATH`) and relative paths (`PROHIBITED_PATH`).
- Rejects any `..` segment in `allowedReadRoots`, `docsRoot`, `reportsRoot`, and `validateReadablePath()` (`PATH_TRAVERSAL_BLOCKED`), even when lexical normalization would resolve back inside the project root.
- Always runs `resolveNearestExistingAncestor()` using `lstatSync` (so dangling symlinks/junctions are detected rather than skipped as nonexistent) and verifies `allowedReadRoots` using resolved realpaths, blocking dangling symlinks (`DANGLING_SYMLINK_BLOCKED`), directory junctions, intermediate symlinks, symlinked `allowedReadRoots`, nonexistent descendants under escaping parents, and file symlinks (`SYMLINK_ESCAPE_BLOCKED` / `PATH_OUTSIDE_ALLOWED_ROOTS`).

## 4. Owner SID Enrollment & ACL Behavior (`owner-sid.js`)
- Implements `R6` Configured Owner Windows SID trust boundary at `%LOCALAPPDATA%\Governance\v2\owner-policy.json`:
  - `prepareEnrollmentPreview()` displays the Windows account and SID before enrollment.
  - `enrollOwnerSid()` is serialized via `coreStore.withLock()`, requires explicit `confirm: true` and matching `expectedSid`, refuses silent replacement (`OWNER_ALREADY_ENROLLED`), and applies/verifies restrictive `CurrentUser + SYSTEM` `FullControl` NTFS ACLs.
  - `verifyRestrictiveAcl()` inspects the actual filesystem owner (`$acl.GetOwner([SecurityIdentifier]).Value === expectedOwnerSid`) and enforces `AreAccessRulesProtected === true`, `IsInherited === false` on every rule, `AccessControlType === 'Allow'` only, no unexpected SIDs, and **both** enrolled `ownerWindowsSid` and `SYSTEM` (`S-1-5-18`) present with `FullControl` rights.
  - `verifyLocalApprovalPrincipal()` fails closed on `OWNER_NOT_ENROLLED`, `OWNER_POLICY_INVALID`, `OWNER_POLICY_ACL_INVALID`, `OWNER_SID_UNVERIFIED`, or `OWNER_SID_MISMATCH`.
  - **Limitations:** Same-account processes share the OS SID and `CurrentUser` ACL access; `CurrentUser + SYSTEM` ACLs protect against *other* OS users only; multiple humans sharing the same Windows account cannot be distinguished. Caller-supplied `confirm: true` is an API precondition only and is not proof of actual Governance Desktop UI confirmation until `GOV-P1-5` is implemented. Mandatory login remains disabled (`ADR-007`).

## 5. Task Inbox Validator, Persisted Rate Limit & Approval (`task-inbox.js`)
- Enforces the 9-field caller allowlist; rejects unknown fields (`UNKNOWN_FIELD`) and caller-supplied server-owned fields (`FORBIDDEN_SERVER_OWNED_FIELD`), `> 32 KB` payloads (`413 PAYLOAD_TOO_LARGE`), `> 10/min` (`429 RATE_LIMITED`), `> 50` pending items (`409 INBOX_FULL`), and conflicting `(projectId, taskId)` payloads (`409 DUPLICATE_TASK_ID_CONFLICT`), while returning `200 OK` on identical idempotent replays.
- `submitTask()` and `approveInboxTask()` run inside `coreStore.withLock()` (returning `409 STORE_LOCK_TIMEOUT` on lock contention timeout). Rate-limit timestamps are persisted in `inbox.json` (`rateLimitTimestamps`) so restarts or new Core instances do not reset the `10/min` window.
- `approveInboxTask()` is local-only (`approvalSource === 'owner-desktop'` required; rejects MCP/other channels with `403 APPROVAL_CHANNEL_FORBIDDEN`) and requires `ownerSidManager.verifyLocalApprovalPrincipal()`.

## 6. Automated Test Results
Command: `node --test implementation/v2/core/test/core-foundation.test.js implementation/browser-extension/test/extension.test.js`
- **Total:** `30` passed, `0` failed, `0` skipped, `0` cancelled.
  - `core-foundation.test.js`: `17/17` passed (including all 6 `R3` deterministic interleaving/ownership/fail-closed recovery-lock tests, `R2` lock/dangling-symlink/file-owner tests, and `R1` concurrency/symlink/ACL tests).
  - `extension.test.js`: `13/13` passed (legacy sanity).

## 7. Protected Data & Scope Confirmation
- No production Owner enrollment was executed (`%LOCALAPPDATA%\Governance\v2\` was not created).
- Frozen legacy v1 source (`implementation/{broker,owner-console,desktop,extension-host,browser-extension}`), `%LOCALAPPDATA%\Governance`, DPAPI credentials, pairings, live Broker PID `33704`, `C:\PROJECT\broker-test`, and `AgentLoop` were **not** modified.
