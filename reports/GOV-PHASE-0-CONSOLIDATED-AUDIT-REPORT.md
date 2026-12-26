# GOV-PHASE-0-CONSOLIDATED-AUDIT-REPORT — Consolidated Security & Correctness Audit

**Task ID:** `GOV-PHASE-0-CONSOLIDATED-SECURITY-AND-CORRECTNESS-REMEDIATION-01`  
**Repository:** `thangnx-mc/Governance`  
**Branch:** `main`  
**Audit Baseline SHA:** `a23c11958f538ec9bd5e47adc0cb0a7dedba5c80` (`HEAD == origin/main` at start)  
**Environment:** `Microsoft Windows NT 10.0.26300.0`, Node.js `v24.16.0`, npm `11.13.0`  
**Protected Local State:** `M implementation/v2/mcp-cloud/wrangler.toml` (untouched, unstaged, excluded from commits)  
**Final Recommendation:** `READY_FOR_INDEPENDENT_ARCHITECT_REVIEW` *(recommendation only; not Owner acceptance)*

---

## 1. Scope, Methodology & Documentation Authority
This audit re-examined the complete Phase 0 implementation (`packages/core/src/`, `packages/core/test/`, `scripts/validate-docs.mjs`) against the authoritative greenfield documentation hierarchy:
1. **Tier 1 — Product Constitution & Design Decisions:** [PRODUCT-CONSTITUTION.md](../docs/product/PRODUCT-CONSTITUTION.md), [UNRESOLVED-DESIGN-DECISIONS.md](../docs/planning/UNRESOLVED-DESIGN-DECISIONS.md) (`ODD-02`, `ODD-04`, `ODD-05`, `ODD-07`, `ODD-08`), [ARCHITECTURE-DECISION-RECORDS.md](../docs/planning/ARCHITECTURE-DECISION-RECORDS.md).
2. **Tier 2–4 — Architecture & Engineering Contracts:** [SECURITY-AND-PERMISSION-MODEL.md](../docs/architecture/SECURITY-AND-PERMISSION-MODEL.md), [DATA-AND-STORAGE-ARCHITECTURE.md](../docs/architecture/DATA-AND-STORAGE-ARCHITECTURE.md), [TERMINAL-AND-PROCESS-SUPERVISION.md](../docs/architecture/TERMINAL-AND-PROCESS-SUPERVISION.md), [EVENT-AND-EVIDENCE-SPECIFICATION.md](../docs/architecture/EVENT-AND-EVIDENCE-SPECIFICATION.md), [CONFIGURATION-AND-SECRETS-MANAGEMENT.md](../docs/engineering/CONFIGURATION-AND-SECRETS-MANAGEMENT.md), [TESTING-STRATEGY.md](../docs/engineering/TESTING-STRATEGY.md).
3. **Tier 5 — Phase 0 Specification:** [PHASE-PLAN.md](../docs/planning/PHASE-PLAN.md), [PHASE-0-SPEC.md](../docs/planning/phases/PHASE-0-SPEC.md) (Phases 1–6 remain `PROPOSED — NOT AUTHORIZED`).

Every module was audited for authorization boundaries, immutability, concurrency/race conditions, Windows path/process/ACL behavior, fail-closed error handling, and cross-component interactions.

---

## 2. Consolidated Findings Register (`NEW-01` – `NEW-10` + Cross-Component)

| ID | Severity | Component / Call Path | Root Cause & Exploitability | Resolution Status |
|---|---|---|---|---|
| `NEW-01` | Critical | [windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts) `registerApprovedManifest()` | Optional caller-supplied `{ role: 'OWNER' }` object was trusted as authorization; missing auth defaulted to allowed | **FIXED** via [owner-authority.ts](../packages/core/src/owner-authority.ts) |
| `NEW-02` | High | [windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts) `resolveAndVerify()` | Returned mutable manifest/arrays and lacked `timingSafeEqual` against an isolated `#approvedHashes` map | **FIXED** (deep-frozen copies + `#approvedHashes`) |
| `NEW-03` | High | [windows-job-runner.ts](../packages/core/src/native/windows-job-runner.ts), [windows-job-runner.internal.ts](../packages/core/src/native/windows-job-runner.internal.ts) | No independent secret env denylist; allowlisted secret keys (`OPENAI_API_KEY`, `GOV_*`) could leak to child | **FIXED** (`isDeniedSecretEnvKey` + `buildSanitizedChildEnv`) |
| `NEW-04` | High | [windows-job-runner.internal.ts](../packages/core/src/native/windows-job-runner.internal.ts) | Unbounded `ReadToEndAsync()` buffered entire output in memory before UTF-16 char truncation | **FIXED** (`GovBoundedPipeReader` streaming byte cap + drain) |
| `NEW-05` | Critical | [permission-engine.ts](../packages/core/src/permission-engine.ts) `evaluatePermission()` | Explicit `ALLOW` rule ran before `ceiling`, bypassing Owner Permission Ceiling; `settings.json` unavailable not handled | **FIXED** (deterministic precedence + `evaluatePermissionWithSettings`) |
| `NEW-06` | Critical | [file-ownership-lock.ts](../packages/core/src/file-ownership-lock.ts) `release()` | Caller-controlled `ownerAdminOverride: true` boolean allowed any caller to release another session's active lock | **FIXED** (requires `LOCK_ADMIN_RELEASE` `OwnerAuthorizationToken`) |
| `NEW-07` | High | [path-confinement.ts](../packages/core/src/path-confinement.ts), [file-ownership-lock.ts](../packages/core/src/file-ownership-lock.ts) | Missing drive-relative/UNC/extended-length/trailing-space/NFC/8.3 `realpathSync.native` canonicalization | **FIXED** across confinement + lock identity |
| `NEW-08` | High | [audit-evidence.ts](../packages/core/src/audit-evidence.ts) `appendAudit()` | Unsynchronized read-last-hash + append allowed concurrent writers to fork `prevHash` | **FIXED** (cross-process lockfile + pre-append chain check + `fsync`) |
| `NEW-09` | High | [audit-evidence.ts](../packages/core/src/audit-evidence.ts) `writeEvidence()` | Separate `existsSync` + `writeFileAtomic` had TOCTOU race allowing silent overwrite | **FIXED** (`openSync('wx')` + `fs.linkSync` kernel `EEXIST`) |
| `NEW-10` | High | [atomic-file.internal.ts](../packages/core/src/atomic-file.internal.ts) `writeFileAtomicInternal()` | Single `writeSync` assumed full write; repeated `correlationId` backups could collide | **FIXED** (`writeAllSync` loop + collision-free no-clobber backups) |
| `XC-01` | High | [file-ownership-lock.ts](../packages/core/src/file-ownership-lock.ts) `recoverStaleLock()` | `TERMINAL` session overrode `ALIVE` process, stealing lock from a live writer | **FIXED** (fail closed whenever `procState === 'ALIVE'`) |
| `XC-02` | High | [storage.ts](../packages/core/src/storage.ts) `reconcileInterruptedOnStartup()` | Unconditionally marked all `RUNNING` rows crashed, ignoring live processes | **FIXED** (skips live PIDs + terminal transition guard) |
| `XC-03` | Medium | [windows-dpapi-acl.ts](../packages/core/src/native/windows-dpapi-acl.ts) `applyOwnerOnlyNtfsAcl()` | `Get-Acl`/`Set-Acl` touched SACL, emitting `SeSecurityPrivilege` stderr errors; parent dir ACL not verified | **FIXED** (`FileSecurity`/`DirectorySecurity` Access+Owner only + dir verify) |

---

## 3. Owner Decisions & Residual Risk Register

- **Owner Decisions Required:** None blocking Phase 0. (`Electron vs. Tauri` host selection under `ODD-01` remains open for Phase 3/6.)
- **Accepted Technical Limitations:**
  1. **Unanchored SHA-256 Audit Chain:** `security-audit.jsonl` detects accidental corruption, partial writes, and single-line tampering, but cannot defend against an attacker with full filesystem write privileges who rewrites the entire file and recomputes all hashes.
  2. **Pre-Assignment Runner Termination:** If `AssignProcessToJobObject` fails *and* both `taskkill.exe` and Win32 `TerminateProcess` fail, or if the runner host `powershell.exe` is externally killed before `CloseHandle`, uncontained pre-assignment child processes cannot be terminated by the Job Object (`TERMINATION_UNCONFIRMED` is reported fail-closed).
  3. **Windows PID Reuse:** Theoretical PID reuse between process exit and `Test-OsPidAlive` / `process.kill(pid, 0)` is mitigated by immediate post-exit checks and `Job Object` handle ownership.
  4. **In-Process Authority Key:** `OwnerAuthorizationAuthority` holds an in-memory 256-bit HMAC key per `GovernanceCoreHost` lifecycle (appropriate for single-host V1 Core Runtime; persistent cross-restart Owner tokens are out of Phase 0 scope).
