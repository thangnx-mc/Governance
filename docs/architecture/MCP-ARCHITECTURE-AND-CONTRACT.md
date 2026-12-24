# Governance — Hybrid MCP Architecture & Tool Contract

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `11. MCP Gateway & Server`, `12. App-Backed MCP Request Broker`, `13A. Direct MCP Runtime`, `13B. Direct MCP Validation Runtime`

---

## 1. Local MCP + Owner-Managed Tunnel Topology (`ODD-03` Decided)

Governance MCP executes **locally on the Owner's Windows PC** (`11`, `12`, `13A`, `13B`), bound strictly to **loopback (`127.0.0.1` / `localhost`)** — never exposed directly to the public Internet. Remote AI clients (such as ChatGPT Web) connect through an **Owner-managed secure tunnel** (**Cloudflare Tunnel** is the preferred candidate).

### 1.1 On-Demand Lifecycle (Not 24/7)
1. Owner starts the Windows PC.
2. Owner starts the Governance Local Runtime / MCP Server (bound to loopback).
3. Owner starts the Owner-managed secure tunnel.
4. ChatGPT Web connects over HTTPS through the tunnel to the local MCP Server.
5. MCP requests execute locally against the Owner's workspace.
6. Owner stops the MCP Server and secure tunnel when finished.

### 1.2 No Cloud-Hosted Platform Dependencies (Tunnel Transport Clarification)
Direct MCP and the Local Runtime have **no cloud-hosted compute, Gateway, database, queue, or persistent application state** (zero Cloudflare Workers Gateway, zero Cloudflare D1, zero Durable Objects). Source code, documentation, build/test execution, and evidence remain strictly local. Remote access still depends on Internet connectivity and the selected tunnel provider's transport infrastructure; local-only operation does not require a tunnel. No mandatory paid cloud infrastructure is required; Cloudflare Tunnel availability, account requirements, auth compatibility, and free-plan limits must be verified rather than assumed.

### 1.3 Explicit Offline Behavior
- **PC Off / Sleeping / Disconnected, or Local MCP / Tunnel Stopped:** ChatGPT Web cannot reach the local MCP Server and receives an explicit unavailable/connection error. Governance never fabricates results and never assumes remote or background execution while the PC or server is offline.
- **Local MCP Online, Desktop App Offline:** Direct MCP (`13A` + `13B`) operates normally on the Owner's PC within policy, while Mode A App-Backed requests (`12`) fail closed with `APP_OFFLINE`.

---

## 2. Hybrid Operating Architecture (MCP-First Ready)

Governance MCP is independently testable in **Phase 1** (before the Desktop App exists) and integrates live App-backed execution in **Phase 4**. It separates three bounded execution paths sharing identical Policy (`16`), File/Worktree (`15`), and Evidence (`17`) contracts:

| Path | Component | Independent of Desktop App? | Allowed Capabilities | When Desktop App Is Offline |
|---|---|---|---|---|
| **Direct MCP Runtime** | `13A` | **YES** (Phase 1) | Read permitted files, search docs, inspect Git state, retrieve evidence, and **policy-auto-approved bounded documentation create/update/patch** (`allowedDocRoots`) | **Operates normally** within local policy |
| **Direct MCP Validation Runtime** | `13B` | **YES** (Phase 1) | Run **immutable, Owner-configured predefined validation profiles** via bounded Job Object execution (no arbitrary shell) | **Operates normally** within local policy |
| **Mode A — App-Backed Execution** | `12` → `9` | **NO** (Contract in Phase 1; Live E2E in Phase 4) | Submit structured `TaskAssignment` / work requests, general source-code implementation, Executor workflows, interactive/approval-gated operations | **Fails closed (`APP_OFFLINE`)** — never fabricates completion |

---

## 3. MCP Tool Capability Matrix

| Tool Name | Path | Scope Required | Purpose & Constraints |
|---|---|---|---|
| `list_workspaces` | `13A` Direct | `mcp:read` | List registered workspaces/projects (non-sensitive metadata). |
| `list_project_docs` | `13A` Direct | `mcp:read` | List readable files under `allowedDocRoots` / `allowedReadRoots`. |
| `read_project_file` | `13A` Direct | `mcp:read` | Bounded UTF-8 read (`<= 128 KB`), symlink/traversal blocked, secrets redacted. |
| `search_project_docs` | `13A` Direct | `mcp:read` | Bounded search across permitted documentation roots. |
| `inspect_git_state` | `13A` Direct | `mcp:read` | Read-only branch, HEAD SHA, status, and recent commit summary. |
| `get_evidence` | `13A` Direct | `mcp:read` | Retrieve persisted build/test/doc-mutation/audit evidence records. |
| `create_doc_file` | `13A` Direct | `mcp:docs:write` | Policy-auto-approved creation of a documentation file strictly inside `allowedDocRoots` (refuses overwrite). |
| `update_doc_file` | `13A` Direct | `mcp:docs:write` | Policy-auto-approved replacement/update of an existing documentation file inside `allowedDocRoots` with atomic write, backup, pre/post SHA-256 hashes, and diff. |
| `patch_doc_file` | `13A` Direct | `mcp:docs:write` | Policy-auto-approved scoped search/replace or unified patch inside `allowedDocRoots` with preview/diff, backup, and pre/post SHA-256 hashes. |
| `run_validation_profile` | `13B` Direct | `mcp:validate` | Policy-auto-approved execution of an immutable, Owner-configured validation profile (caller supplies `profileId` only; server resolves approved manifest & verifies `manifestHash` internally; no arbitrary shell). |
| `submit_work_request` | `12` Mode A | `mcp:app:write` | Enqueue structured work/implementation request for Desktop App Orchestrator/Executor (`correlationId`, `idempotencyKey`, TTL). |
| `apply_app_code_change` | `12` Mode A | `mcp:app:write` | Request general source-code changes routed through Desktop App Execution Gateway (`9`). |
| `get_execution_status` | `12` Mode A | `mcp:read` | Retrieve status, `correlationId`, and stage timestamps (`enqueuedAtUtc`, `claimedAtUtc`, `completedAtUtc`, `respondedAtUtc`). |

---

## 4. Direct vs. App-Backed Execution Sequence

```mermaid
sequenceDiagram
  participant AI as External AI (ChatGPT Web)
  participant Tun as Owner-Managed Tunnel (Transport Only)
  participant MCP as 11. Local MCP Gateway (Loopback + OAuth 2.1 PKCE)
  participant Doc as 13A. Direct Doc Runtime
  participant Val as 13B. Direct Validation Runtime
  participant Brk as 12. Mode A Request Broker
  participant App as Desktop App Execution Gateway (9)

  AI->>Tun: HTTPS tools/call (Bearer JWT + correlationId)
  Tun->>MCP: Forward to 127.0.0.1 (Transport Only)
  alt Direct Doc Mutation (create_doc_file / update_doc_file / patch_doc_file)
    MCP->>Doc: Check mcp:docs:write + allowedDocRoots + policy (ODD-08)
    Doc->>Doc: Canonicalize -> Pre-Hash -> Backup -> Atomic write -> Post-Hash -> Diff + Audit/Evidence
    Doc-->>AI: { ok, path, preMutationSha256, postMutationSha256, diffSummary, backupRef, evidenceId }
  else Direct Validation (run_validation_profile)
    MCP->>Val: Check mcp:validate + resolve profileId -> verify manifestHash internally (ODD-07)
    Val->>Val: Spawn Job Object (no arbitrary shell) -> Capture exitCode/stdout/stderr
    Val-->>AI: { ok, profileId, profileVersion, manifestHash, exitCode, durationMs, commitSha, worktreePath, evidenceId }
  else Mode A App-Backed (submit_work_request / apply_app_code_change)
    MCP->>Brk: Enqueue locally (idempotencyKey, TTL)
    alt App Online (Phase 4+)
      Brk->>App: Forward via authenticated local App channel
      App-->>Brk: Structured result + evidence
      Brk-->>AI: Result + stage timestamps
    else App Offline
      Brk-->>AI: Fail closed { ok: false, code: "APP_OFFLINE" }
    end
  end
```

---

## 5. Tunnel Transport Boundary & Security Controls

1. **Tunnel Is Transport Only:** The Owner-managed tunnel provides HTTPS ingress to the loopback-bound local MCP Server and is **not** the MCP Server, authorization engine, execution runtime, or cloud broker.
2. **Mandatory Application-Layer OAuth 2.1 + PKCE & Compatibility Verification:**
   - Application-layer MCP OAuth 2.1 + PKCE (`mcp:read`, `mcp:docs:write`, `mcp:validate`, `mcp:app:write`) is mandatory.
   - **Cloudflare Access alone does NOT substitute for MCP OAuth.**
   - Phase 1 must explicitly investigate and verify compatibility between ChatGPT Web remote MCP OAuth 2.1 + PKCE requirements, the selected MCP SDK, and Cloudflare Tunnel / Cloudflare Access (including verifying that tunnel/Access rules do not intercept or break `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/token`, or `/mcp`).
3. **Host, Origin & Replay Protections:**
   - Loopback bind (`127.0.0.1`), strict `Origin` + `Host` validation, and DNS-rebinding protection.
   - Server-side JWT/token audience and scope validation, request expiry (`TTL`), replay protection (nonce/JTI + `idempotencyKey`), append-only audit logging, and deterministic secret redaction (including tunnel tokens/credentials).
4. **Safe Startup, Shutdown, Reconnection & Interrupted Requests:**
   - Startup binds loopback only after Policy, Store, and Auth initialization succeed.
   - Graceful shutdown stops accepting new requests, cancels or drains active work cleanly, terminates supervised Job Object children, and flushes SQLite/audit state.
   - Tunnel drops or reconnects fail in-flight requests cleanly without partial file/DB corruption; retries with the same `idempotencyKey` do not double-execute mutating operations.

---

## 6. Direct Documentation Mutation Contract (`ODD-08` Resolved)

1. **Policy-Auto-Approved Bounded Scope:** `create_doc_file`, `update_doc_file`, and `patch_doc_file` are **policy-auto-approved** strictly inside explicitly Owner-configured `allowedDocRoots` and approved documentation file types (e.g., `docs/`, `reports/`, `README.md`, `*.md`). Direct MCP never expands into general source-code implementation (`implementation/`, `src/`, build configs, `.gitignore`, secrets).
2. **Mandatory Mutation Safeguards:**
   - **Canonical Root Confinement:** `realpath` resolution inside `canonicalRootPath` and `allowedDocRoots`.
   - **Symlink/Junction/Traversal/Protected-File Rejection:** Reject `..`, symlinks, NTFS junctions, dangling links, `.git`, `.env*`, `*.dpapi.json`, and outside-root paths.
   - **Pre-Mutation Backup & Atomic Writes:** Snapshot pre-mutation file bytes to `%LOCALAPPDATA%\Governance\backups\<workspaceId>\<correlationId>\` (`backupRef`) before atomic temp-file + flush + rename.
   - **Pre/Post Hashes & Diff:** Record `preMutationSha256` and `postMutationSha256`, return `diffSummary` on every write, and keep `dryRun: true` preview available without requiring a separate per-write Owner prompt for policy-covered writes.
   - **Owner Control Over Policy:** Changes to `allowedDocRoots`, protected-file rules, or policy settings require explicit Owner authorization.
   - **Audit & Evidence:** Every mutation emits an append-only audit entry and structured evidence record preserving rollback/recovery.

---

## 7. Direct Validation Profile Contract (`ODD-07` Architect Delegated)

1. **Policy-Auto-Approved Immutable Profiles:** `run_validation_profile` is **policy-auto-approved** solely for immutable, explicitly Owner-configured validation profiles.
2. **Profile Integrity & Anti-Escalation:**
   - The caller supplies **only** `profileId` (+ optional bounded `worktreeId`) — **never** arbitrary shell, raw command strings, or a caller-supplied `manifestHash`.
   - The server resolves the Owner-approved, versioned manifest internally and verifies its `manifestHash` before execution (fixing executable, arguments, `cwd`, environment policy, timeout, resource limits, and output handling).
   - Profile registration/modification requires explicit Owner authorization; an AI caller **cannot** modify a profile and execute it in the same authorization context.
   - Unknown, modified, unverified, or unauthorized profiles fail closed.
3. **Execution & Evidence:** Runs inside a Windows Job Object (`KILL_ON_JOB_CLOSE`) with explicit timeout and cancellation, recording `profileId`, `profileVersion`, server-verified `manifestHash`, `commitSha`, `worktreePath`, `exitCode`, bounded `stdout`/`stderr`, `durationMs`, `timedOut`, `cancelled`, and `evidenceId`.

---

## 8. Architectural Decisions Reference

See [Design Decisions](../planning/UNRESOLVED-DESIGN-DECISIONS.md):
- **Owner Decided:** `ODD-01` (React + TS UI; `Electron vs. Tauri` host container open), `ODD-02` (Node.js/TS Core Runtime), `ODD-03` (Local MCP + Owner-Managed Tunnel), `ODD-04` (Unified `Review`/`Auto`/`Turbo` permission model + two-level persistence), `ODD-05` (Adaptive Workspace Isolation B+), `ODD-06` (`Governance-Setup.exe` + User-Controlled In-App Auto Update).
- **Architect Delegated:** `ODD-07` (Immutable Hash-Verified Validation Profiles), `ODD-08` (Policy-Auto-Approved Bounded Doc Mutations).
- **Pending Technical Selection:** Desktop Host Container (`Electron vs. Tauri` under `ODD-01`).
