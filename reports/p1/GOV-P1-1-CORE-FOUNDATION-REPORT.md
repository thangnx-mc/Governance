# GOV-P1-1 — Core Foundation Implementation Report

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Baseline:** `0e8f6f5e67fb548cdd02997b4caa307351eba6e8` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Files Created / Modified
- **Created (`implementation/v2/core/` — zero external npm dependencies):**
  - `implementation/v2/core/README.md`
  - `implementation/v2/core/src/index.js`
  - `implementation/v2/core/src/core-store.js`
  - `implementation/v2/core/src/project-registry.js`
  - `implementation/v2/core/src/owner-sid.js`
  - `implementation/v2/core/src/task-inbox.js`
  - `implementation/v2/core/test/core-foundation.test.js`
- **Updated:**
  - `docs/planning/PHASE-PLAN.md` (recorded `GOV-P1-1` completion pending review)
- **Report:**
  - `reports/p1/GOV-P1-1-CORE-FOUNDATION-REPORT.md`

## 2. Store Schema & Migration Behavior (`core-store.js`)
- Default root: `%LOCALAPPDATA%\Governance\v2\` (overridable for isolated tests).
- Manages `store-meta.json` (`schemaVersion: 1`), `projects.json`, `tasks.json`, `inbox.json`, `evidence.json`, and `audit.jsonl` via atomic temp-file + `fsync` + rename writes.
- `initialize()` is idempotent and does **not** auto-create `owner-policy.json`. `checkIntegrity()` fails closed on `STORE_NOT_INITIALIZED`, `SCHEMA_VERSION_UNSUPPORTED`, or `STORE_CORRUPT`. `appendAudit()` redacts tokens/secrets.

## 3. Project Registry Validation & Exclusions (`project-registry.js`)
- Registers projects by canonical absolute path (`path.resolve` + `fs.realpathSync`) without copying or moving external source trees.
- Rejects relative paths, drive roots, credential roots, `..` traversal, symlink escapes, and protected segments/files (`.git`, `credentials`, `state`, `node_modules`, `bin`, `obj`, `*.dpapi.json`, `.env`, `.env.*`).
- `checkProjectAccessibility()` probes the filesystem directly and returns `OBSERVED`, `NOT_OBSERVED`, or `ERROR` with `checkedAtUtc`.

## 4. Owner SID Enrollment & ACL Behavior (`owner-sid.js`)
- Implements `R6` Configured Owner Windows SID trust boundary at `%LOCALAPPDATA%\Governance\v2\owner-policy.json`:
  - `prepareEnrollmentPreview()` displays the Windows account and SID before enrollment.
  - `enrollOwnerSid()` requires explicit `confirm: true` and matching `expectedSid`, refuses silent replacement (`OWNER_ALREADY_ENROLLED`), and applies/verifies restrictive `CurrentUser + SYSTEM` NTFS ACLs.
  - `verifyLocalApprovalPrincipal()` fails closed on `OWNER_NOT_ENROLLED`, `OWNER_POLICY_INVALID`, `OWNER_POLICY_ACL_INVALID`, `OWNER_SID_UNVERIFIED`, or `OWNER_SID_MISMATCH`.
  - Records `approvalSource = "owner-desktop"`, `approvedPrincipal = "windows-sid:<SID>"`, and `approvedBy = "UNKNOWN_ACTOR"` (`humanIdentityVerified: false`).
  - **Limitations:** Same-account processes share the OS SID and `CurrentUser` ACL access; `CurrentUser + SYSTEM` ACLs protect against *other* OS users only; multiple humans sharing the same Windows account cannot be distinguished. Mandatory login remains disabled (`ADR-007`).

## 5. Task Inbox Validator & Approval (`task-inbox.js`)
- Enforces the 9-field caller allowlist; rejects unknown fields (`UNKNOWN_FIELD`) and caller-supplied server-owned fields (`FORBIDDEN_SERVER_OWNED_FIELD`), `> 32 KB` payloads (`413 PAYLOAD_TOO_LARGE`), `> 10/min` (`429 RATE_LIMITED`), `> 50` pending items (`409 INBOX_FULL`), and conflicting `(projectId, taskId)` payloads (`409 DUPLICATE_TASK_ID_CONFLICT`), while returning `200 OK` on identical idempotent replays.
- `approveInboxTask()` is local-only (`approvalSource === 'owner-desktop'` required; rejects MCP/other channels with `403 APPROVAL_CHANNEL_FORBIDDEN`) and requires `ownerSidManager.verifyLocalApprovalPrincipal()`.

## 6. Automated Test Results
Command: `node --test C:\PROJECT\Governance\implementation\v2\core\test\core-foundation.test.js C:\PROJECT\Governance\implementation\browser-extension\test\extension.test.js`
- **Total:** `17` passed, `0` failed, `0` skipped (`core-foundation.test.js`: `4/4` including real Windows `Set-Acl` + `icacls` tamper test; `extension.test.js`: `13/13` legacy sanity).

## 7. Protected Data & Scope Confirmation
- No production Owner enrollment was executed (`%LOCALAPPDATA%\Governance\v2\` was not created).
- Frozen legacy v1 source (`implementation/{broker,owner-console,desktop,extension-host,browser-extension}`), `%LOCALAPPDATA%\Governance`, DPAPI credentials, pairings, live Broker PID `33704`, `C:\PROJECT\broker-test`, and `AgentLoop` were **not** modified.
