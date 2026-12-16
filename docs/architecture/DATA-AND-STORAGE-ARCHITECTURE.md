# Data and Storage Architecture

**Owner:** Project Owner  
**Purpose:** Define authoritative storage locations, local-first persistence rules, and Git vs. local-only boundaries.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-17`

---

## 1. Storage Classification

| Data Category | Canonical Location | Tracked in Git? | Protection / Rules |
|---|---|---|---|
| **Canonical Docs & ADRs** | `C:\PROJECT\Governance\docs\` | **Yes** | Updated in place per Owner approval |
| **Task Reports & Reset Records** | `C:\PROJECT\Governance\reports\` | **Yes** | Immutable after review/acceptance |
| **Source Code & Tests** | `C:\PROJECT\Governance\` | **Yes** | Legacy `implementation/` frozen; new modules added per approved plan |
| **DPAPI Credentials & Secrets** | `%LOCALAPPDATA%\Governance\credentials\` (or local protected store) | **Never** | Windows DPAPI CurrentUser + restrictive NTFS ACLs; excluded by `.gitignore` |
| **Runtime State, Locks & Logs** | `%LOCALAPPDATA%\Governance\Desktop\implementation\broker\state\`, `implementation/broker/state/` | **Never** | Excluded by `.gitignore`; never committed |
| **Build Outputs & Installer Backups** | `**/bin/`, `**/obj/`, `packaging/dist/`, `.install-backups/`, `.pending-updates/` | **Never** | Reproducible build artifacts; excluded by `.gitignore` |

## 2. Chat vs. Project State
Chat conversations are **never** the authoritative project-state store. All binding decisions, requirements, plans, and task outcomes must be persisted in Git-tracked canonical documents or reports.
