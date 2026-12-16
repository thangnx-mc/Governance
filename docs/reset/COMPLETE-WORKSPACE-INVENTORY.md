# Complete Workspace Inventory (`GOV-RESET-P0-C1-R2`)

**Owner:** Project Owner  
**Purpose:** Human-readable summary of the complete Governance repository, `C:\PROJECT\broker-test`, build outputs, and `%LOCALAPPDATA%\Governance` read-only audit. Machine-readable manifest: [WORKSPACE-INVENTORY.json](WORKSPACE-INVENTORY.json) (`schemaVersion: 2`, `50` entries).  
**Status:** `AUTHORITATIVE — P0-C1-R2 AUDIT`  
**Last Updated:** `2026-12-17`

---

## 1. Split Legacy Source Classification (`implementation/`)

| Subtree | Classification | Files | Bytes | Necessity Tier | Action | Evidence |
|---|---|---:|---:|---|---|---|
| `implementation/broker/src` | `SOURCE` | 4 | 169,258 | Required by installed Desktop & Broker | `FREEZE` | Installed `broker.js` observed running locally at audit time; required by `GovernanceHost` |
| `implementation/broker/bin` | `SOURCE` | 1 | 1,532 | Obsolete candidate post-migration | `FREEZE` | `start-broker-with-pet.js`; no live runtime dependency |
| `implementation/broker/test` | `TEST` | 3 | 254,719 | Historical tests only | `FREEZE` | `phase1`, `ef51`, `pet-policy` suites |
| `implementation/owner-console/src` | `SOURCE` | 8 | 261,144 | Required by installed Desktop & Broker | `FREEZE` | Installed `server.js` BFF observed running locally at audit time |
| `implementation/owner-console/public` | `SOURCE` | 3 | 92,605 | Rollback-only / obsolete candidate | `FREEZE` | Legacy Edge App Mode UI; not used by WPF Console |
| `implementation/owner-console/bin` | `SOURCE` | 1 | 42,579 | Rollback-only / obsolete candidate | `FREEZE` | `launch-owner-console.js` used only by legacy `GovernanceLauncher.exe` |
| `implementation/owner-console/docs` | `DOCUMENTATION` | 1 | 2,925 | Obsolete candidate post-migration | `FREEZE` | `NATIVE-DESKTOP-MIGRATION.md` |
| `implementation/owner-console/packaging` (excl `dist`) | `SOURCE` | 6 | 64,940 | Installer (`governance.ico`) + rollback | `FREEZE` | `governance.ico` in `install-desktop.ps1`; `GovernanceLauncher.cs` rollback |
| `implementation/owner-console/packaging/dist` | `BUILD_OUTPUT` | 1 | 36,864 | Rollback-only | `FREEZE` | `GovernanceLauncher.exe` |
| `implementation/owner-console/test` | `TEST` | 8 | 362,122 | Historical tests only | `FREEZE` | Owner Console & deferred-update tests |
| `implementation/desktop/src` (excl `bin`/`obj`) | `SOURCE` | 28 | 212,970 | Required by installed Desktop | `FREEZE` | C#/.NET 10 source for `GovernanceHost.exe`, `GovernanceConsole.exe`, `Governance.Client.dll` |
| `implementation/desktop/packaging` (excl `dist`) | `SOURCE` | 3 | 32,069 | Installer & build scripts | `FREEZE` | `build-desktop.ps1`, `install-desktop.ps1`, `uninstall-desktop.ps1` |
| `implementation/desktop/test` | `TEST` | 1 | 23,677 | Historical tests only | `FREEZE` | `installer.test.js` |
| `implementation/desktop/tests` (excl `bin`/`obj`) | `TEST` | 6 | 50,923 | Historical tests only | `FREEZE` | `.NET 10` xUnit test source |
| `implementation/extension-host/src` | `SOURCE` | 6 | 139,728 | Required by installed Desktop & Broker | `FREEZE` | `dpapi.js` required by BFF; `host.js` observed running locally at audit time |
| `implementation/extension-host/bin` | `SOURCE` | 4 | 5,530 | Required by installed Desktop & Broker | `FREEZE` | `governance-broker-host.cmd` NM launcher + credential CLIs |
| `implementation/extension-host/manifests` | `SOURCE` | 2 | 649 | Obsolete candidate post-migration | `FREEZE` | Static NM manifest templates |
| `implementation/extension-host/test` | `TEST` | 3 | 156,848 | Historical tests only | `FREEZE` | Extension-host & pairing tests |
| `implementation/browser-extension/src` | `SOURCE` | 5 | 56,273 | Obsolete candidate post-migration | `FREEZE` | Extension source; C2-R1 stopped |
| `implementation/browser-extension/bin` | `SOURCE` | 1 | 5,939 | Obsolete candidate post-migration | `FREEZE` | `build-extension.mjs`; no live runtime dependency |
| `implementation/browser-extension/manifests` | `SOURCE` | 2 | 1,391 | Obsolete candidate post-migration | `FREEZE` | Chromium & Firefox MV3 source manifests |
| `implementation/browser-extension/packages/chromium` | `GENERATED_ARTIFACT` | 6 | 56,893 | Installer manifest dependency only | `FREEZE` | `packages/chromium/manifest.json` checked by `install-desktop.ps1` (not Core runtime) |
| `implementation/browser-extension/packages/firefox` | `GENERATED_ARTIFACT` | 6 | 57,044 | Obsolete candidate post-migration | `FREEZE` | Firefox not installed; no runtime or installer dependency |
| `implementation/browser-extension/test` | `TEST` | 1 | 27,040 | Historical tests only | `FREEZE` | Extension unit tests |

---

## 2. Build Outputs & Runtime State (Inside Repo, Gitignored)

| Path | Classification | Files | Bytes | Action | Rationale |
|---|---|---:|---:|---|---|
| `implementation/desktop/src/**/bin|obj` | `BUILD_OUTPUT` | 367 | 6,051,523 | `KEEP` (Skipped) | Gitignored; intentionally skipped to avoid rebuild churn |
| `implementation/desktop/tests/**/bin|obj` | `BUILD_OUTPUT` | 233 | 12,729,337 | `KEEP` (Skipped) | Gitignored; intentionally skipped |
| `implementation/desktop/packaging/dist` | `BUILD_OUTPUT` | 12 | 727,709 | `KEEP` (Skipped) | Gitignored; published binaries used by `install-desktop.ps1` |
| `implementation/broker/state` | `RUNTIME_STATE` | 3 | 364 | `KEEP` (Ignored) | Repo-local test/dev state; excluded by `.gitignore` |

---

## 3. `C:\PROJECT\broker-test` Investigation (`REMOVE_PENDING_OWNER_APPROVAL`)

| File | `C:\PROJECT\broker-test` | `implementation\broker` | Disposition |
|---|---|---|---|
| `README.md` | 464 B (`2026-12-02`) | 464 B (identical SHA256) | Superseded |
| `src\broker-mcp.js` | 7,742 B (`2026-12-03`) | 9,989 B (`2026-12-09`) | Superseded |
| `src\broker.js` | 13,127 B (`2026-12-04`) | 21,766 B (`2026-12-09`) | Superseded |
| `src\store.js` | 83,462 B (`2026-12-04`) | 106,027 B (`2026-12-09`) | Superseded |
| `src\webhook.js` | 21,122 B (`2026-12-04`) | 31,476 B (`2026-12-09`) | Superseded |
| `test\phase1.test.js` | 174,325 B (`2026-12-04`) | 201,265 B (`2026-12-09`) | Superseded |
| `state\tasks.json` | 37 B (`{"paused":false,"tasks":[]}`) | Non-Git | No unique user data |
| `state\logs\broker.log` | 50 B (`2026-12-03T06:50:13Z`) | — | No unique runtime data |

- **Machine-Readable State:** `proposedAction: "REMOVE_PENDING_OWNER_APPROVAL"`, `approvalRequired: true`, `executableWithoutApproval: false`. Left untouched in `GOV-RESET-P0-C1-R2`.

---

## 4. `%LOCALAPPDATA%\Governance` (Local-Only Read-Only Snapshot)

| Folder | Classification | Files | Bytes | Action |
|---|---|---:|---:|---|
| `Desktop` | `RUNTIME_STATE` / Installed App | 106 | 2,977,885 | `KEEP` |
| `credentials` | `CREDENTIAL_OR_SECRET` | 4 | 2,235 | `KEEP` |
| `pairings` | `CREDENTIAL_OR_SECRET` | 2 | 2,105 | `KEEP` |
| `native-messaging` | `RUNTIME_STATE` | 3 | 2,228 | `KEEP` |
| `owner-console` | `RUNTIME_STATE` (`.launcher.lock` + 9 `.stale.*.bak`) | 10 | 3,861 | `KEEP` |
| `App` | `GENERATED_ARTIFACT` (Legacy rollback) | 55 | 1,413,497 | `KEEP` |
| `Desktop.backup-14888`, `21456`, `38824` | `BACKUP` | 51 | 2,252,890 | `KEEP` |
