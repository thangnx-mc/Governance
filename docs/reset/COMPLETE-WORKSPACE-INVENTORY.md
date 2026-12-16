# Complete Workspace Inventory (`GOV-RESET-P0-C1`)

**Owner:** Project Owner  
**Purpose:** Human-readable summary of the complete Governance repository, `C:\PROJECT\broker-test`, build outputs, and `%LOCALAPPDATA%\Governance` read-only audit. Machine-readable manifest: [WORKSPACE-INVENTORY.json](WORKSPACE-INVENTORY.json).  
**Status:** `AUTHORITATIVE — P0-C1 AUDIT`  
**Last Updated:** `2026-12-17`

---

## 1. Granular Legacy Source Classification (`implementation/`)

| Subtree | Classification | Necessity Tier | Active Runtime / PIDs | Action | Evidence |
|---|---|---|---|---|---|
| `implementation/broker/src` | `SOURCE` | Required by installed Desktop & Broker | Yes (`33704`) | `FREEZE` | `broker.js` running at `33704`; required by `GovernanceHost` Core check |
| `implementation/broker/bin`, `test` | `SOURCE` / `TEST` | Required by deferred staging & historical tests | No | `FREEZE` | Copied into `.pending-updates/broker/` by `install-desktop.ps1` |
| `implementation/owner-console/src` | `SOURCE` | Required by installed Desktop & Broker | Yes (`30300`) | `FREEZE` | `server.js` running BFF at `30300` |
| `implementation/owner-console/public`, `bin` | `SOURCE` | Required only by old installer/rollback | No | `FREEZE` | Legacy Edge App Mode UI & `launch-owner-console.js` |
| `implementation/owner-console/packaging` | `SOURCE` | Required by installed Desktop (`governance.ico`) & rollback (`GovernanceLauncher.exe`) | No | `FREEZE` | `governance.ico` is in `install-desktop.ps1` `$RequiredSources` |
| `implementation/desktop/src`, `packaging` | `SOURCE` | Required by installed Desktop | Yes (`11444`) | `FREEZE` | `GovernanceHost.exe` running at `11444` |
| `implementation/extension-host/src`, `bin`, `manifests` | `SOURCE` | Required by installed Desktop, Broker & live NM Host | Yes (`33652`) | `FREEZE` | `host.js` (`33652`) runs directly from repo; `dpapi.js` required by BFF |
| `implementation/browser-extension/` | `SOURCE` / `TEST` | Required by `install-desktop.ps1` manifest (`packages/chromium/manifest.json`) & frozen tests | No | `FREEZE` | No new C2-R1 development; safe to archive after P1/P2 migration plan |

---

## 2. Build Outputs & Runtime State (Inside Repo, Gitignored)

| Path | Classification | Files | Bytes | Action | Rationale |
|---|---|---:|---:|---|---|
| `implementation/desktop/src/**/bin|obj` | `BUILD_OUTPUT` | 377 | 6,053,477 | `KEEP` (Skipped) | Gitignored; intentionally left untouched to avoid rebuild churn |
| `implementation/desktop/tests/**/bin|obj` | `BUILD_OUTPUT` | 233 | 12,729,337 | `KEEP` (Skipped) | Gitignored; intentionally left untouched |
| `implementation/desktop/packaging/dist` | `BUILD_OUTPUT` | 12 | 727,709 | `KEEP` (Skipped) | Gitignored; required by `install-desktop.ps1` |
| `implementation/broker/state` | `RUNTIME_STATE` | 3 | 364 | `KEEP` (Ignored) | Local test/dev state; excluded by `.gitignore` |

---

## 3. `C:\PROJECT\broker-test` Investigation

| Metric / File | `C:\PROJECT\broker-test` | `implementation\broker` | Disposition |
|---|---|---|---|
| `README.md` | 464 B (`2026-12-02`) | 464 B (identical SHA256) | Superseded |
| `src\broker-mcp.js` | 7,742 B (`2026-12-03`) | 9,989 B (`2026-12-09`) | Superseded |
| `src\broker.js` | 13,127 B (`2026-12-04`) | 21,766 B (`2026-12-09`) | Superseded |
| `src\store.js` | 83,462 B (`2026-12-04`) | 106,027 B (`2026-12-09`) | Superseded |
| `src\webhook.js` | 21,122 B (`2026-12-04`) | 31,476 B (`2026-12-09`) | Superseded |
| `test\phase1.test.js` | 174,325 B (`2026-12-04`) | 201,265 B (`2026-12-09`) | Superseded |
| `state\tasks.json` | 37 B (`{"paused":false,"tasks":[]}`) | Empty tasks, non-Git | No unique user data |
| `state\logs\broker.log` | 50 B (`2026-12-03T06:50:13Z broker_started`) | — | No unique runtime data |

- **References & Processes:** `0` references in `C:\PROJECT\Governance\implementation\` and `0` running processes.
- **Recommendation:** **`REMOVE` (Pending Owner Approval)** — not deleted in `GOV-RESET-P0-C1` because it sits outside `C:\PROJECT\Governance`.

---

## 4. `%LOCALAPPDATA%\Governance` (Read-Only Snapshot — Never Modified)

| Folder | Classification | Files | Bytes | Active PIDs | Action |
|---|---|---:|---:|---|---|
| `Desktop` | `RUNTIME_STATE` / Installed App | 106 | 2,977,885 | `33704`, `11444`, `30300` | `KEEP` |
| `credentials` | `CREDENTIAL_OR_SECRET` | 4 | 2,235 | `33704`, `33652`, `30300` | `KEEP` |
| `pairings` | `CREDENTIAL_OR_SECRET` | 2 | 2,105 | `33652` | `KEEP` |
| `native-messaging` | `RUNTIME_STATE` | 3 | 2,228 | `33652` | `KEEP` |
| `owner-console` | `RUNTIME_STATE` (`.launcher.lock` + 9 `.stale.*.bak`) | 10 | 3,861 | `11444` | `KEEP` |
| `App` | `GENERATED_ARTIFACT` (Legacy rollback) | 55 | 1,413,497 | — | `KEEP` |
| `Desktop.backup-14888`, `21456`, `38824` | `BACKUP` | 51 | 2,252,890 | — | `KEEP` |
