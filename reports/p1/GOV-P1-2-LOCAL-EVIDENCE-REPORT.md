# GOV-P1-2 — Local Evidence Collector Implementation Report (`GOV-P1-2-R4` Updated)

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**GOV-P1-2 Baseline:** `2959ada705a7906b70bd57d58f71a5ed10b76921` (`origin/main`)  
**GOV-P1-2-R1 Baseline:** `8141c95c5c57bc4fcdc9c128f768faa8b6c36de7` (`origin/main`)  
**GOV-P1-2-R2 Baseline:** `bcde394b32fd005a96a9627be5b41fa8662f27d3` (`origin/main`)  
**GOV-P1-2-R3 Baseline:** `17368489367ab448cee8362f009d4770278adae0` (`origin/main`)  
**GOV-P1-2-R4 Baseline:** `e412eb2e2e2379e08a731770ef9d3d56f3a32bfc` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Implementation & File Changes
- **Created:**
  - `implementation/v2/core/src/evidence-collector.js` — Read-only, bounded Local Evidence Collector (`createEvidenceCollector`) with zero external dependencies.
  - `implementation/v2/core/test/evidence-collector.test.js` — 5 `describe` suites (13 tests) covering all 5 evidence states, builder initial-state contract (`INVALID_INITIAL_EVIDENCE_STATE`), provenance/integrity, strict ISO-8601 UTC timestamps, 64 KB log tailing & redaction, process allowlist, path/symlink/dangling-reparse/non-directory-ancestor rejection, and persistence/staleness.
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
- `STALE`: Previously `PRESENT` or `ABSENT` record whose `collectedAtUtc + ttlSeconds` has elapsed at evaluation time (`freshness.isStale === true`, preserving `freshness.originalState`). `STALE` is strictly an evaluation-derived state: `buildEvidenceRecord({ state: 'STALE' })` rejects `STALE` with `INVALID_INITIAL_EVIDENCE_STATE`, and `verifyEvidenceRecord()` rejects `collectedState === 'STALE'`. Expired `UNKNOWN` or `ERROR` records remain `UNKNOWN` or `ERROR`.

### 2.2 Contract Ambiguity Resolution
Prior canonical docs (`MVP-CONTRACTS-AND-CONNECTIVITY.md` Section 4, `PHASE-PLAN.md`) used `OBSERVED` / `NOT_OBSERVED` instead of `PRESENT` / `ABSENT`. Per `GOV-P1-2` authorization, the Local Evidence Collector uses `PRESENT`, `ABSENT`, `UNKNOWN`, `ERROR`, and `STALE` (`OBSERVED → PRESENT`, `NOT_OBSERVED → ABSENT`). `project-registry.js::checkProjectAccessibility()` was left unchanged to preserve `GOV-P1-1` compatibility.

### 2.3 Provenance, Integrity & Freshness Semantics (`GOV-P1-2-R1`)
Every record includes:
- `schemaVersion` (`1`), `evidenceId`, `evidenceType` (`runtime_state | service_health | log_tail | build_test_result | process_status`), `state` (current/evaluated), and immutable `collectedState`
- `source`, `collectionMethod`, `collectedAtUtc` (ISO-8601 UTC), `scope`, `target`
- `collector`: `{ name: "governance-local-evidence-collector", version: "1.0.0" }`
- `freshness`: immutable `{ ttlSeconds, expiresAtUtc }` (`expiresAtUtc === collectedAtUtc + ttlSeconds * 1000`) plus derived evaluation fields `{ isStale, evaluatedAtUtc, originalState }`
- `summary`, `data`, `error` (all sanitized)
- `integrity`: `{ algorithm: "sha256", contentHash, complete: true }`

**Integrity Guarantees & Limitations (`GOV-P1-2-R2` / `GOV-P1-2-R3`):**
- `computeEvidenceHash()` hashes `schemaVersion`, `evidenceId`, `evidenceType`, `collectedState`, `source`, `collectionMethod`, `collectedAtUtc`, `scope`, `target`, `collector.{name,version}`, `freshness.{ttlSeconds,expiresAtUtc}`, `summary`, `data`, and `error`.
- `verifyEvidenceRecord()` requires `collectedAtUtc`, `freshness.expiresAtUtc`, and `freshness.evaluatedAtUtc` to match strict ISO-8601 UTC (`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`) with valid calendar round-trip (`new Date(ms).toISOString() === value`), validates `expiresAtUtc === collectedAtUtc + ttlSeconds * 1000` and `evaluatedAtUtc >= collectedAtUtc`, requires boolean `isStale === (evaluatedAtUtc > expiresAtUtc)`, enforces `originalState === collectedState` when stale (and if present when fresh), and enforces `state === 'STALE'` for expired `PRESENT`/`ABSENT` records (and `state === collectedState` when `evaluatedAtUtc <= expiresAtUtc`), then verifies `contentHash`. Evaluated fresh and `STALE` records remain consistently verifiable across JSON persistence and reload without two conflicting hash sources of truth.
- **Limitation:** SHA-256 content hashing detects accidental corruption and unsynchronized edits to provenance, freshness, state, or payload, **not** cryptographic authenticity against an attacker able to rewrite both the record and its hash.

---

## 3. Collection Boundaries & Security Controls
- **Read-Only:** Never modifies config, source files, or runtime state; never signals/terminates processes. Persistence (`persistEvidence()`) is opt-in (`persist: true`), uses `coreStore.withLock()`, caps `evidence.json` at `500` records, and logs metadata-only `evidence_collected` audit events.
- **Process Allowlist, Identity & Completeness (`GOV-P1-2-R1`):** `collectProcessStatus()` accepts only explicit Governance `targetId` keys (`broker`, `desktop-host`, `owner-console`, `extension-host`, `tunnel-client`, `mcp-stdio-server`). Arbitrary PIDs or process names are rejected (`PROCESS_TARGET_NOT_ALLOWLISTED`). `defaultQueryWindowsProcesses()` filters identity in PowerShell **before** applying the `50`-match cap so >50 unrelated `node.exe` processes cannot crowd out Governance targets. Script targets are parsed via `extractNodeScriptArgument()` and must match both an authorized root (`DEFAULT_AUTHORIZED_PROCESS_ROOTS` / `options.authorizedProcessRoots`) and exact `expectedScriptRelPath` (no arbitrary substring matching). If any candidate lacks `ExecutablePath`/`CommandLine` or the query reports `complete: false` with 0 matches, `collectProcessStatus()` returns `UNKNOWN` (`PROCESS_IDENTITY_INCOMPLETE` / `PROCESS_QUERY_INCOMPLETE`) rather than `ABSENT`. Raw command-line arguments are omitted from emitted records; snapshots are capped at `50` matches / `32 KB`.
- **Confirmed `ENOENT` vs. Non-Directory / Dangling Ancestor & Inspection Failure (`GOV-P1-2-R2` / `GOV-P1-2-R3`):** `inspectPathExistence()` delegates to `resolveNearestExistingAncestor()` from `project-registry.js`, and when `remainingSegments.length > 0` verifies `statSync(anc.realExistingPath).isDirectory()`. `collectRuntimeState()` (including `ownerPolicyPresent`), `collectLogTail()`, and `collectBuildTestResult()` classify targets as `ABSENT` **only** under a valid, resolvable directory ancestor without any dangling symlink/reparse point, and fail closed with `ERROR` (`ANCESTOR_NOT_DIRECTORY`, `DANGLING_SYMLINK_BLOCKED`, `PATH_INACCESSIBLE`) when an ancestor is a regular file, dangling junction, or raises `EACCES`.
- **Loopback-Only Service Health:** `collectServiceHealth()` rejects non-`http:` or non-loopback (`127.0.0.1` / `localhost`) URLs (`UNAUTHORIZED_SCOPE`), caps timeout at `5000ms`, and caps response bodies at `16 KB`.
- **Path Jail & Size Bounds:** `collectLogTail()` and `collectBuildTestResult()` enforce `hasTraversalSegment()`, `resolveNearestExistingAncestor()` (`lstatSync`-based symlink/dangling-reparse detection), authorized root containment, and forbidden segment/file denial (`.git`, `credentials`, `state`, `*.dpapi.json`, `.env*`). Log tails and build/test artifacts are strictly capped at `64 KB` (`65536` bytes).
- **Redaction:** `sanitizeEvidenceValue()` redacts `Bearer` tokens, `(own|wrk|pet|ext)_...`, `sk-...`, `CONTROL_PLANE_API_KEY=...`, `OPENAI_ADMIN_KEY=...`, PEM private key blocks, and secret-named object keys before return or persistence.

---

## 4. Test Commands & Actual Results
Command:
```powershell
node --test implementation/v2/core/test/core-foundation.test.js implementation/v2/core/test/evidence-collector.test.js implementation/browser-extension/test/extension.test.js
```
- **Total:** `43` passed, `0` failed, `0` skipped, `0` cancelled (`18` suites).
  - `evidence-collector.test.js`: `13/13` passed across 5 `describe` suites (including `GOV-P1-2-R4` initial `STALE` rejection and `PRESENT`/`ABSENT`/`UNKNOWN`/`ERROR` expiry verification, `R3` `ANCESTOR_NOT_DIRECTORY` & strict ISO-8601 UTC tests, `R2` freshness consistency & dangling-parent tests, and `R1` integrity & process identity tests).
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
