# GOV-P1-2 — Local Evidence Collector Implementation Report

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Baseline:** `2959ada705a7906b70bd57d58f71a5ed10b76921` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Implementation & File Changes
- **Created:**
  - `implementation/v2/core/src/evidence-collector.js` — Read-only, bounded Local Evidence Collector (`createEvidenceCollector`) with zero external dependencies.
  - `implementation/v2/core/test/evidence-collector.test.js` — 5 automated test suites covering all 5 evidence states, provenance/integrity, 64 KB log tailing & redaction, process allowlist, path/symlink/dangling-reparse rejection, and persistence/staleness.
  - `reports/p1/GOV-P1-2-LOCAL-EVIDENCE-REPORT.md` — This implementation report.
- **Updated:**
  - `implementation/v2/core/src/index.js` — Instantiates `evidence` in `createGovernanceCore()` and re-exports `evidence-collector.js` symbols.
  - `implementation/v2/core/README.md` — Documents `evidence-collector.js` and updated test command.
  - `docs/architecture/MVP-CONTRACTS-AND-CONNECTIVITY.md` — Aligns Section 4 evidence states (`PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, `STALE`) and provenance schema.
  - `docs/planning/PHASE-PLAN.md` — Records `GOV-P1-1` as `APPROVED` and `GOV-P1-2` as `COMPLETE — PENDING REVIEW`.

---

## 2. Evidence Schema & State Semantics

### 2.1 Five-State Model
The collector emits strictly:
- `PRESENT`: Target/artifact/process was directly observed and verified valid.
- `ABSENT`: Target/artifact/process was directly checked and confirmed not present (e.g., `ENOENT`, uninitialized store, 0 matching allowlisted processes).
- `UNKNOWN`: Observation could not be completed (e.g., loopback endpoint unreachable/timed out, process CIM query unavailable/timed out). **Never** converted to `ABSENT`.
- `ERROR`: Target was malformed, corrupt, inaccessible due to permission/integrity failure, or returned a non-200 HTTP health status.
- `STALE`: Previously `PRESENT` or `ABSENT` record whose `collectedAtUtc + ttlSeconds` has elapsed at evaluation time (`freshness.isStale === true`, preserving `freshness.originalState`). Expired `UNKNOWN` or `ERROR` records remain `UNKNOWN` or `ERROR`.

### 2.2 Contract Ambiguity Resolution
Prior canonical docs (`MVP-CONTRACTS-AND-CONNECTIVITY.md` Section 4, `PHASE-PLAN.md`) used `OBSERVED` / `NOT_OBSERVED` instead of `PRESENT` / `ABSENT`. Per `GOV-P1-2` authorization, the Local Evidence Collector uses `PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, and `STALE` (`OBSERVED → PRESENT`, `NOT_OBSERVED → ABSENT`). `project-registry.js::checkProjectAccessibility()` was left unchanged to preserve `GOV-P1-1` compatibility.

### 2.3 Provenance & Integrity Record
Every record includes:
- `schemaVersion` (`1`), `evidenceId`, `evidenceType` (`runtime_state | service_health | log_tail | build_test_result | process_status`), `state`
- `source`, `collectionMethod`, `collectedAtUtc` (ISO-8601 UTC), `scope`, `target`
- `collector`: `{ name: "governance-local-evidence-collector", version: "1.0.0" }`
- `freshness`: `{ ttlSeconds, expiresAtUtc, isStale, evaluatedAtUtc }`
- `summary`, `data`, `error` (all sanitized)
- `integrity`: `{ algorithm: "sha256", contentHash, complete: true }` — `verifyEvidenceRecord()` and `evaluateEvidenceFreshness()` recompute `contentHash` and fail closed (`state: "ERROR"`, `EVIDENCE_INTEGRITY_MISMATCH`) if tampered or incomplete.

---

## 3. Collection Boundaries & Security Controls
- **Read-Only:** Never modifies config, source files, or runtime state; never signals/terminates processes. Persistence (`persistEvidence()`) is opt-in (`persist: true`), uses `coreStore.withLock()`, caps `evidence.json` at `500` records, and logs metadata-only `evidence_collected` audit events.
- **Process Allowlist:** `collectProcessStatus()` accepts only explicit Governance `targetId` keys (`broker`, `desktop-host`, `owner-console`, `extension-host`, `tunnel-client`, `mcp-stdio-server`). Arbitrary PIDs or process names are rejected (`PROCESS_TARGET_NOT_ALLOWLISTED`). Raw command-line arguments are never included in emitted records; snapshots are capped at `50` matches / `32 KB`.
- **Loopback-Only Service Health:** `collectServiceHealth()` rejects non-`http:` or non-loopback (`127.0.0.1` / `localhost`) URLs (`UNAUTHORIZED_SCOPE`), caps timeout at `5000ms`, and caps response bodies at `16 KB`.
- **Path Jail & Size Bounds:** `collectLogTail()` and `collectBuildTestResult()` enforce `hasTraversalSegment()`, `resolveNearestExistingAncestor()` (`lstatSync`-based symlink/dangling-reparse detection), authorized root containment, and forbidden segment/file denial (`.git`, `credentials`, `state`, `*.dpapi.json`, `.env*`). Log tails and build/test artifacts are strictly capped at `64 KB` (`65536` bytes).
- **Redaction:** `sanitizeEvidenceValue()` redacts `Bearer` tokens, `(own|wrk|pet|ext)_...`, `sk-...`, `CONTROL_PLANE_API_KEY=...`, `OPENAI_ADMIN_KEY=...`, PEM private key blocks, and secret-named object keys before return or persistence.

---

## 4. Test Commands & Actual Results
Command:
```powershell
node --test implementation/v2/core/test/core-foundation.test.js implementation/v2/core/test/evidence-collector.test.js implementation/browser-extension/test/extension.test.js
```
- **Total:** `35` passed, `0` failed, `0` skipped, `0` cancelled (`14` suites).
  - `evidence-collector.test.js`: `5/5` passed (real loopback `node:http` server, real Windows directory junction & dangling junction, real `fs` 64 KB truncation + secret redaction, `runtime_state`, `build_test_result`, and `process_status` allowlist/unavailable/malformed fixtures).
  - `core-foundation.test.js`: `17/17` passed (`GOV-P1-1` / `R1` / `R2` / `R3` regression).
  - `extension.test.js`: `13/13` passed (legacy sanity).

---

## 5. Known Limitations & Unverified Cases
- **Live Win32 CIM Process Query:** In `evidence-collector.test.js`, `process_status` was exercised with an injected `queryProcessesFn` fixture to avoid depending on live production Broker/Host processes in unit tests; the default `powershell.exe Get-CimInstance Win32_Process` path was not executed against live production processes in this test run.
- **Native File Symlinks:** On non-elevated Windows without Developer Mode, `fs.symlinkSync(..., 'file')` returns `EPERM`; directory junctions and dangling directory junctions were verified natively on Windows.
- **Single-File Atomicity:** Persisting evidence uses `coreStore.withLock()` + atomic single-file `evidence.json` replacement, not multi-file ACID transactions across `evidence.json` and `audit.jsonl`.

---

## 6. Protected Resources Confirmation & Next Phase
- `%LOCALAPPDATA%\Governance\v2` was **not** created or modified (`v2_exists=False`).
- Frozen legacy v1 source (`implementation/{broker,owner-console,desktop,extension-host,browser-extension}`), `implementation/broker/state/`, DPAPI credentials, browser pairings, live Broker PID `33704`, `AgentLoop`, and `C:\PROJECT\broker-test` were **not** modified.
- **Recommended Next Phase:** `GOV-P1-3` — Minimal MCP Gateway (pending Independent Architect Review and Owner Approval of `GOV-P1-2`).
