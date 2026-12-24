# Governance — Hybrid MCP Architecture & Tool Contract

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `11. MCP Gateway & Server`, `12. App-Backed MCP Request Broker`, `13A. Direct MCP Runtime`, `13B. Direct MCP Validation Runtime`

---

## 1. Hybrid Operating Architecture (MCP-First Ready)

Governance MCP is independently testable in **Phase 1** (before the Desktop App exists) and integrates live App-backed execution in **Phase 4**. It separates three bounded execution paths sharing identical Policy (`16`), File/Worktree (`15`), and Evidence (`17`) contracts:

| Path | Component | Independent of Desktop App? | Allowed Capabilities | When Desktop App Is Offline |
|---|---|---|---|---|
| **Direct MCP Runtime** | `13A` | **YES** (Phase 1) | Read permitted files, search docs, inspect Git state, retrieve evidence, and **bounded documentation create/update/patch** (`allowedDocRoots`) | **Operates normally** within policy |
| **Direct MCP Validation Runtime** | `13B` | **YES** (Phase 1) | Run **predefined, explicitly approved validation profiles** via bounded Job Object execution (no arbitrary shell) | **Operates normally** within policy |
| **Mode A — App-Backed Execution** | `12` → `9` | **NO** (Contract in Phase 1; Live E2E in Phase 4) | Submit structured `TaskAssignment` / work requests, general source-code implementation, Executor workflows, interactive/approval-gated operations | **Fails closed (`APP_OFFLINE`)** — never fabricates completion |

---

## 2. MCP Tool Capability Matrix

| Tool Name | Path | Scope Required | Purpose & Constraints |
|---|---|---|---|
| `list_workspaces` | `13A` Direct | `mcp:read` | List registered workspaces/projects (non-sensitive metadata). |
| `list_project_docs` | `13A` Direct | `mcp:read` | List readable files under `allowedDocRoots` / `allowedReadRoots`. |
| `read_project_file` | `13A` Direct | `mcp:read` | Bounded UTF-8 read (`<= 128 KB`), symlink/traversal blocked, secrets redacted. |
| `search_project_docs` | `13A` Direct | `mcp:read` | Bounded search across permitted documentation roots. |
| `inspect_git_state` | `13A` Direct | `mcp:read` | Read-only branch, HEAD SHA, status, and recent commit summary. |
| `get_evidence` | `13A` Direct | `mcp:read` | Retrieve persisted build/test/doc-mutation/audit evidence records. |
| `create_doc_file` | `13A` Direct | `mcp:docs:write` | Create a new documentation file strictly inside `allowedDocRoots` (refuses overwrite). |
| `update_doc_file` | `13A` Direct | `mcp:docs:write` | Replace/update an existing documentation file inside `allowedDocRoots` with atomic write + backup. |
| `patch_doc_file` | `13A` Direct | `mcp:docs:write` | Apply scoped search/replace or unified patch inside `allowedDocRoots` with preview/diff + backup. |
| `run_validation_profile` | `13B` Direct | `mcp:validate` | Execute a named, predefined validation profile (no arbitrary shell); returns exit code, stdout/stderr, duration, timeout/cancel status, and SHA/worktree evidence. |
| `submit_work_request` | `12` Mode A | `mcp:app:write` | Enqueue structured work/implementation request for Desktop App Orchestrator/Executor (`correlationId`, `idempotencyKey`, TTL). |
| `apply_app_code_change` | `12` Mode A | `mcp:app:write` | Request general source-code changes routed through Desktop App Execution Gateway (`9`). |
| `get_execution_status` | `12` Mode A | `mcp:read` | Retrieve status, `correlationId`, and stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`). |

---

## 3. Direct vs. App-Backed Execution Sequence

```mermaid
sequenceDiagram
  participant AI as External AI (ChatGPT Web)
  participant MCP as 11. MCP Gateway (OAuth 2.1 PKCE)
  participant Doc as 13A. Direct Doc Runtime
  participant Val as 13B. Direct Validation Runtime
  participant Brk as 12. Mode A Request Broker
  participant App as Desktop App Execution Gateway (9)

  AI->>MCP: tools/call (Bearer JWT + correlationId)
  alt Direct Doc Mutation (create_doc_file / update_doc_file / patch_doc_file)
    MCP->>Doc: Check mcp:docs:write + allowedDocRoots + approval policy (ODD-08)
    Doc->>Doc: Canonicalize -> Backup -> Atomic write -> Diff + Audit/Evidence
    Doc-->>AI: { ok, path, diffSummary, backupRef, evidenceId }
  else Direct Validation (run_validation_profile)
    MCP->>Val: Check mcp:validate + predefined profile allowlist (ODD-07)
    Val->>Val: Spawn Job Object (no arbitrary shell) -> Capture exitCode/stdout/stderr
    Val-->>AI: { ok, exitCode, durationMs, commitSha, worktreePath, evidenceId }
  else Mode A App-Backed (submit_work_request / apply_app_code_change)
    MCP->>Brk: Enqueue (idempotencyKey, TTL)
    alt App Online (Phase 4+)
      Brk->>App: Forward via authenticated App channel
      App-->>Brk: Structured result + evidence
      Brk-->>AI: Result + stage timestamps
    else App Offline
      Brk-->>AI: Fail closed { ok: false, code: "APP_OFFLINE" }
    end
  end
```

---

## 4. Direct Documentation Mutation Contract (vs. General Source Code)

1. **Documentation vs. Source-Code Boundary:** Direct MCP (`13A`) is permitted to mutate **only** files inside configured `allowedDocRoots` (e.g., `docs/`, `reports/`, `README.md`, `*.md` as defined by project policy). General source-code implementation (`implementation/`, `src/`, build configs, `.gitignore`, secrets) is **blocked** in Direct MCP and must go through Mode A / Desktop App Execution Gateway (`9`) and Orchestrator/Executor (`7`/`8`).
2. **Mandatory Mutation Safeguards:**
   - **Canonical Root Confinement:** `realpath` resolution inside `canonicalRootPath` and `allowedDocRoots`.
   - **Symlink/Junction/Traversal Rejection:** Reject `..`, symlinks, NTFS junctions, dangling links, `.git`, `.env*`, `*.dpapi.json`.
   - **Atomic Writes:** Write temp file in target directory, flush, atomic rename.
   - **Diff / Preview Support:** Support `dryRun: true` preview returning unified diff before applying; always return `diffSummary` on write.
   - **Backup / Recovery Strategy:** Snapshot pre-mutation file bytes to `%LOCALAPPDATA%\Governance\backups\<workspaceId>\<correlationId>\` before overwrite/patch, returning `backupRef`.
   - **Approval Policy:** Governed by `ODD-08` (Owner choice: auto-approve inside `allowedDocRoots` vs. prompt/preview).
   - **Audit & Evidence:** Every mutation emits an append-only audit entry and structured evidence record.

---

## 5. Direct Validation Profile Contract

- Accepts **only** `profileId` (e.g., `node-tests`, `dotnet-release-tests`, `doc-link-check`) + optional bounded `worktreeId` — **never** raw `command` or `shell` strings.
- Executes in a Windows Job Object (`KILL_ON_JOB_CLOSE`) with explicit timeout and cancellation.
- Returns `exitCode`, bounded `stdout`/`stderr`, `durationMs`, `timedOut`, `cancelled`, and evidence bound to exact `commitSha` and `worktreePath`.

---

## 6. Architectural Questions Surfaced for Owner Decision

See [Unresolved Design Decisions](../planning/UNRESOLVED-DESIGN-DECISIONS.md) for trade-offs on:
1. Direct MCP predefined validation profile execution & approval (`ODD-07`).
2. Which documentation mutations can be policy-auto-approved vs. Owner-approved (`ODD-08`).
3. General file/source mutation approval (`ODD-04`).
4. Remote MCP connectivity to the local machine (`ODD-03`).
5. App-backed `APP_OFFLINE` fail-closed behavior (`REQ-PRD-029`, Section 1 above).
6. Shared Security & Evidence contracts (Section 1 above + [Security Model](SECURITY-AND-PERMISSION-MODEL.md) + [Event & Evidence](EVENT-AND-EVIDENCE-SPECIFICATION.md)).
