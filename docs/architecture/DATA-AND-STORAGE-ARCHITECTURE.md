# Data and Storage Architecture

**Owner:** Project Owner  
**Purpose:** Define authoritative storage locations, local-first persistence rules, and Git vs. local-only boundaries.  
**Status:** `AUTHORITATIVE`  
**Last Updated:** `2026-12-19`

---

## 1. Storage Classification

| Data Category | Canonical Location | Tracked in Git? | Protection / Rules |
|---|---|---|---|
| **Canonical Docs & ADRs** | `C:\PROJECT\Governance\docs\` | **Yes** | Updated in place per Owner approval |
| **Task Reports & Reset Records** | `C:\PROJECT\Governance\reports\` | **Yes** | Immutable after review/acceptance |
| **Source Code & Tests** | `C:\PROJECT\Governance\` | **Yes** | Legacy `implementation/` frozen; new modules added per approved plan |
| **DPAPI Credentials & Secrets** | `%LOCALAPPDATA%\Governance\credentials\` (or local protected store) | **Never** | Windows DPAPI CurrentUser + restrictive NTFS ACLs; excluded by `.gitignore` |
| **Runtime State, Locks & Logs** | `%LOCALAPPDATA%\Governance\Desktop\implementation\broker\state\`, `implementation/broker/state/`, `%LOCALAPPDATA%\Governance\v2\` (incl. `owner-policy.json` and isolated `assistant-prototype/` venv/hermes-src) | **Never** | Excluded by `.gitignore`; `v2` Core store (`projects.json`, `tasks.json`, `inbox.json`, `evidence.json`, `audit.jsonl`, `owner-policy.json`) isolated from frozen `v1` |
| **Build Outputs & Installer Backups** | `**/bin/`, `**/obj/`, `packaging/dist/`, `.install-backups/`, `.pending-updates/` | **Never** | Reproducible build artifacts; excluded by `.gitignore` |

## 2. Project Registry & External Workspace Boundaries
Governance distinguishes four workspace scopes and **never** automatically copies or moves external project source:

1. **Governance Core Root (`C:\PROJECT\Governance`) & Local Runtime (`%LOCALAPPDATA%\Governance`):** Stores Governance's own source, canonical docs, task records, DPAPI credentials, and internal runtime state.
2. **Managed Projects (Registered by Canonical Absolute Path):** The **Project Registry** (`GOV-P1-1`, Owner-approved) records canonical absolute paths and project metadata (e.g., project ID, doc paths, status) only; it must **not** duplicate project source trees.
3. **Optional Centrally Managed Workspaces:** Only when the Owner explicitly chooses to create a new project inside a Governance-managed workspace root does Governance own that workspace directory.
4. **External Project Repositories:** Remain untouched at their existing filesystem paths (e.g., `C:\PROJECT\agentloop-test\AgentLoop`).

## 3. Chat vs. Project State
Chat conversations are **never** the authoritative project-state store. All binding decisions, requirements, plans, and task outcomes must be persisted in Git-tracked canonical documents or reports.
