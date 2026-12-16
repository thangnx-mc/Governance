# GOV-RESET-P0-C1 Cleanup Audit Report

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Baseline:** `b111a672bd1e768c731663a8165b08a500cca1e0` (`origin/main`)  
**Last Updated:** `2026-12-17`

---

## 1. Audit Scope & Live Runtime Preservation
- Audited `C:\PROJECT\Governance`, `C:\PROJECT\broker-test`, `C:\PROJECT\agentloop-test\AgentLoop`, and `%LOCALAPPDATA%\Governance` (read-only).
- Machine-readable manifest: [WORKSPACE-INVENTORY.json](../../docs/reset/WORKSPACE-INVENTORY.json).
- Human-readable summary: [COMPLETE-WORKSPACE-INVENTORY.md](../../docs/reset/COMPLETE-WORKSPACE-INVENTORY.md).
- Live processes preserved untouched: Broker `33704`, `GovernanceHost.exe` `11444`, `server.js` `30300`, `host.js` `33652`, and `AgentLoop` (`25828`, `10032`, `33120`).

## 2. Granular Legacy Source Classification (`implementation/`)
- **Required by installed Desktop/Broker:** `broker/src` (`33704`), `owner-console/src` (`30300`), `desktop/src` & `packaging` (`11444`), `extension-host/src` (`33652`, `dpapi.js`).
- **Required by installer manifest / rollback:** `owner-console/packaging` (`governance.ico`, `GovernanceLauncher.exe`), `owner-console/public` & `bin`, `browser-extension/packages/chromium/manifest.json`.
- **Required only by historical tests / staging:** `broker/{bin,test}`, `owner-console/test`, `desktop/{test,tests}`, `extension-host/test`, `browser-extension/{src,manifests,packages/firefox,test}`.
- Zero frozen source files were modified or deleted.

## 3. `broker-test` Investigation (`C:\PROJECT\broker-test`)
- Contains 8 files (`304,793 B`, `2026-12-02`–`2026-12-04`): `README.md` (identical SHA256 to `implementation/broker/README.md`), 4 `src/*.js` + `test/phase1.test.js` (all superseded by larger/newer files in `implementation/broker/`), empty `state/tasks.json` (`{"paused":false,"tasks":[]}`), and 1-line `state/logs/broker.log`.
- `0` references in `C:\PROJECT\Governance\implementation/` and `0` live processes.
- **Recommendation:** `REMOVE (PENDING OWNER APPROVAL)` — left untouched in `GOV-RESET-P0-C1` because it sits outside `C:\PROJECT\Governance`.

## 4. Cleanup Executed vs. Intentionally Skipped
- **Executed:** Updated documentation/inventory/storage architecture only (`0` destructive deletions, `0` source edits).
- **Intentionally Skipped:**
  - `C:\PROJECT\broker-test`: outside repo; awaits Owner approval.
  - `implementation/desktop/packaging/dist` (`727,709 B`): gitignored; required by `install-desktop.ps1` without rebuild.
  - `implementation/desktop/{src,tests}/**/bin,obj` (`610` files, `18.78 MB`): gitignored; retained to avoid rebuild churn during freeze.
  - `%LOCALAPPDATA%\Governance\Desktop.backup-{14888,21456,38824}` and `owner-console/*.stale.*.bak`: outside repo in production appdata.

## 5. Validation
- `WORKSPACE-INVENTORY.json` parsed cleanly with `ConvertFrom-Json`.
- All canonical docs contain `**Owner:**` and `**Purpose:**`; `0` broken relative Markdown links.
- `git diff` contains only approved inventory/documentation/audit changes; `implementation/broker/state/` remains ignored.

---

## 6. `GOV-RESET-P0-C1-R1` Corrections (`Baseline: 0964420d00a8094664ef52272bbad2ed3e39dfb2`)

1. **Split Mixed Legacy Entries (`WORKSPACE-INVENTORY.json` `schemaVersion: 2`, `COMPLETE-WORKSPACE-INVENTORY.md`):**
   - Separated `implementation/browser-extension/{src, bin, manifests, packages/chromium, packages/firefox, test}`, `implementation/owner-console/{src, public, bin, docs, packaging, packaging/dist, test}`, `implementation/desktop/{src, packaging, packaging/dist, test, tests}`, and `implementation/extension-host/{src, bin, manifests, test}` with exact measured file counts and byte sizes.
   - Distinguished `browser-extension/packages/chromium` as an installer manifest dependency only (not Core runtime) and marked `packages/firefox`, `browser-extension/{src, manifests}`, `owner-console/{public, bin, docs}`, `broker/bin`, and `extension-host/manifests` as obsolete candidates post-migration.
2. **Machine-Readable Approval Gate for `C:\PROJECT\broker-test`:**
   - Replaced bare `REMOVE` with `REMOVE_PENDING_OWNER_APPROVAL`, `approvalRequired: true`, `executableWithoutApproval: false`, and embedded the 8-file `inventoryFiles` list.
3. **Planning Blocker Synchronization:**
   - Updated `docs/planning/PHASE-PLAN.md` and `docs/planning/ROADMAP.md` so `P1` is explicitly blocked on independent Architect review and Owner approval of both `GOV-RESET-P0` and `GOV-RESET-P0-C1` (including `C1-R1`).
4. **Verification Boundary (Git-Verifiable vs. Local-Only):**
   - **Git-verifiable:** All tracked paths under `C:\PROJECT\Governance`, canonical doc metadata, Markdown links, `.gitignore`, JSON schema/uniqueness, and `0` modifications to frozen source files.
   - **Local-only (not independently verifiable from Git alone):** `C:\PROJECT\broker-test`, `C:\PROJECT\agentloop-test\AgentLoop`, `%LOCALAPPDATA%\Governance`, gitignored `bin`/`obj`/`dist`/`state` byte counts, and point-in-time local process observations (`broker.js`, `GovernanceHost.exe`, `server.js`, `host.js`, `AgentLoop`) captured during local inspection.
5. **Zero Destructive Actions Performed:**
   - Confirmed `0` files deleted, `0` files moved, `0` frozen source files modified, and `0` live processes or production runtime directories touched.
