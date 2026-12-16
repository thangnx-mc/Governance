# GOV-RESET-P0-C1 Cleanup Audit Report

**Status:** `COMPLETE — PENDING INDEPENDENT ARCHITECT REVIEW AND OWNER APPROVAL`  
**Task Lineage:** `GOV-RESET-P0` (`b111a672bd1e768c731663a8165b08a500cca1e0`) → `GOV-RESET-P0-C1` (`0964420d00a8094664ef52272bbad2ed3e39dfb2`) → `GOV-RESET-P0-C1-R1` (`4a83c817c29618364976e440bb1dc2ac7b1887ac`) → `GOV-RESET-P0-C1-R2`  
**Last Updated:** `2026-12-17`

---

## 1. Current Inventory Summary (`schemaVersion: 2`, `50` Unique Entries)
- **Machine-Readable Manifest:** [WORKSPACE-INVENTORY.json](../../docs/reset/WORKSPACE-INVENTORY.json) (`schemaVersion: 2`, `50` unique entries).
- **Human-Readable Summary:** [COMPLETE-WORKSPACE-INVENTORY.md](../../docs/reset/COMPLETE-WORKSPACE-INVENTORY.md).
- **Storage Architecture:** [DATA-AND-STORAGE-ARCHITECTURE.md](../../docs/architecture/DATA-AND-STORAGE-ARCHITECTURE.md) distinguishes Governance Core (`C:\PROJECT\Governance`), Project Registry canonical paths (no source duplication), optional managed workspaces, and external repositories.

## 2. Granular Legacy Source Classification (`implementation/`)
All five legacy subtrees remain **`FREEZE`** (`0` source files modified or deleted):
- **Required by installed Desktop/Broker:** `broker/src` (`4` files, `169,258` B), `owner-console/src` (`8` files, `261,144` B), `desktop/src` (`28` source files, `212,970` B), `desktop/packaging` (`3` scripts, `32,069` B), `extension-host/src` (`6` files, `139,728` B), `extension-host/bin` (`4` files, `5,530` B).
- **Installer manifest / rollback dependencies only:** `browser-extension/packages/chromium` (`6` files, `56,893` B — installer manifest check only, not Core runtime), `owner-console/packaging` (`6` files, `64,940` B — `governance.ico` + rollback), `owner-console/packaging/dist` (`1` file, `36,864` B — `GovernanceLauncher.exe` rollback), `owner-console/public` (`3` files, `92,605` B), `owner-console/bin` (`1` file, `42,579` B).
- **Historical tests only:** `broker/test` (`3` files), `owner-console/test` (`8` files), `desktop/test` (`1` file), `desktop/tests` (`6` source files), `extension-host/test` (`3` files), `browser-extension/test` (`1` file).
- **Obsolete candidates post-migration:** `broker/bin` (`1` file, `1,532` B), `owner-console/docs` (`1` file, `2,925` B), `extension-host/manifests` (`2` files, `649` B), `browser-extension/src` (`5` files, `56,273` B), `browser-extension/bin` (`1` file, `5,939` B — `build-extension.mjs`), `browser-extension/manifests` (`2` files, `1,391` B), `browser-extension/packages/firefox` (`6` files, `57,044` B).

## 3. `C:\PROJECT\broker-test` Disposition (`REMOVE_PENDING_OWNER_APPROVAL`)
- Contains 8 files (`304,793` B, `2026-12-02`–`2026-12-04`): `README.md` (identical SHA256 to `implementation/broker/README.md`), 4 `src/*.js` + `test/phase1.test.js` (superseded by larger/newer files in `implementation/broker/`), empty `state/tasks.json` (`{"paused":false,"tasks":[]}`), and 1-line `state/logs/broker.log`.
- `0` references in `C:\PROJECT\Governance\implementation/` and `0` live processes observed locally.
- **Machine-Readable Disposition:** `REMOVE_PENDING_OWNER_APPROVAL` (`approvalRequired: true`, `executableWithoutApproval: false`). **Not** an immediately executable removal; left untouched pending Owner approval.

## 4. Intentionally Skipped Cleanups
- `C:\PROJECT\broker-test` (`REMOVE_PENDING_OWNER_APPROVAL` — outside repo; awaits Owner approval).
- `implementation/desktop/packaging/dist` (`12` files, `727,709` B — gitignored; used by `install-desktop.ps1` without rebuild).
- `implementation/desktop/{src,tests}/**/bin,obj` (`600` files, `18,780,860` B — gitignored; retained to avoid rebuild churn during freeze).
- `%LOCALAPPDATA%\Governance\Desktop.backup-{14888,21456,38824}` and `owner-console/*.stale.*.bak` (outside repo in production appdata).

## 5. Verification Boundary & No-Change Confirmation
- **Git-Verifiable Evidence:** All tracked paths under `C:\PROJECT\Governance`, canonical doc metadata (`Owner`/`Purpose`), Markdown links, `.gitignore`, JSON schema/uniqueness (`50` unique entries), and `0` modifications to `implementation/` source files.
- **Local-Only Observations (Not Independently Verifiable via Git):** `C:\PROJECT\broker-test`, `C:\PROJECT\agentloop-test\AgentLoop`, `%LOCALAPPDATA%\Governance`, gitignored `bin`/`obj`/`dist`/`state` byte counts, and point-in-time local process observations (`broker.js`, `GovernanceHost.exe`, `server.js`, `host.js`, `AgentLoop`) captured during audit.
- **No Destructive Action Confirmation:** `0` files deleted, `0` files moved, `0` frozen legacy source files modified, and `0` live processes, DPAPI credentials, pairings, or production runtime directories touched.
