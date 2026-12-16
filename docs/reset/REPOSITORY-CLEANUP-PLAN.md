# Repository Cleanup Plan (`GOV-RESET-P0`)

**Owner:** Project Owner  
**Purpose:** Auditable plan for every rewrite, archive, ignore rule, freeze marker, and non-removal decision in `GOV-RESET-P0`.  
**Status:** `APPROVED — EXECUTION BASELINE`  
**Last Updated:** `2026-12-17`

---

## 1. Planned Actions & Rollback

| Action | Target(s) | Destination / Change | Evidence & Rationale | Rollback |
|---|---|---|---|---|
| `REWRITE` | `README.md` | Rewrite with Personal AI Operations Platform overview, `docs/README.md` link, binding Executor rule, and legacy freeze notice | Old `README.md` was 12 bytes (`# Governance`) | `git checkout <pre-reset-sha> -- README.md` |
| `CREATE` | `.gitignore` | Ignore DPAPI/env secrets, `implementation/broker/state/`, lock/log files, `.NET` `bin/`/`obj/`, `dist/`, `node_modules/`, installer temp backups | Root `.gitignore` was missing; `implementation/broker/state/` was untracked | `git rm .gitignore` |
| `ARCHIVE` | 12 legacy files in `docs/` (`ARCHITECTURE.md` .. `TESTING_AND_EVIDENCE.md`) | `git mv` to `docs/archive/legacy-v1/` + add `docs/archive/legacy-v1/README.md` | Zero references in `implementation/`; superseded by new canonical `docs/` hierarchy | `git mv docs/archive/legacy-v1/*.md docs/` |
| `ARCHIVE` | `reports/agentloop/` and `reports/architecture/` | `git mv` to `reports/archive/legacy-v1/agentloop/` and `reports/archive/legacy-v1/architecture/` + add `README.md` | Preserves immutable P1/P2 audit history while clearing `reports/` for post-reset reports | `git mv reports/archive/legacy-v1/* reports/` |
| `FREEZE` | `implementation/*` (`broker`, `owner-console`, `desktop`, `extension-host`, `browser-extension`) | Add `implementation/LEGACY-FREEZE.md`; keep all source files intact | All 5 components are actively referenced by installed Desktop, live Broker `33704`, live host `33652`, or regression tests | Remove `implementation/LEGACY-FREEZE.md` |
| `REMOVE` (Source) | **None (0 source files removed)** | N/A | Dependency analysis proved all 5 `implementation/` subtrees are active or required by `install-desktop.ps1` / rollback | N/A |
| `KEEP` / `REMOVE_PENDING_OWNER_APPROVAL` | `C:\PROJECT\agentloop-test` (KEEP), `C:\PROJECT\broker-test` (`REMOVE_PENDING_OWNER_APPROVAL`), `%LOCALAPPDATA%\Governance\` (KEEP) | Untouched in P0/P0-C1/R1/R2 | `agentloop-test` runs live MCP processes (`25828`, `10032`, `33120`); `broker-test` is fully superseded by `implementation/broker/` with `0` references; `%LOCALAPPDATA%\Governance` holds live production state | N/A |

---

## 2. Intentionally Skipped Cleanup Actions (`GOV-RESET-P0-C1`)

| Target | Classification | Reason Intentionally Skipped |
|---|---|---|
| `C:\PROJECT\broker-test` (8 files, 304,793 B) | `SOURCE` / `RUNTIME_STATE` | Outside `C:\PROJECT\Governance`; encoded as `REMOVE_PENDING_OWNER_APPROVAL` (`approvalRequired: true`), not an immediately executable removal |
| `implementation/desktop/packaging/dist` (12 files, 727,709 B) | `BUILD_OUTPUT` | Gitignored; required by `install-desktop.ps1` without forcing a rebuild |
| `implementation/desktop/{src,tests}/**/bin,obj` (610 files, 18.78 MB) | `BUILD_OUTPUT` | Gitignored; retained to preserve frozen `.NET` build state |
| `%LOCALAPPDATA%\Governance\Desktop.backup-{14888,21456,38824}` & `owner-console/*.stale.*.bak` | `BACKUP` / `RUNTIME_STATE` | Outside repo under `%LOCALAPPDATA%\Governance`; production appdata must not be modified |
