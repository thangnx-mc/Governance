# Governance — Security & Permission Model

**Status:** `PROPOSED GREENFIELD BASELINE — PENDING INDEPENDENT ARCHITECT REVIEW & OWNER ACCEPTANCE`  
**Components Covered:** `16. Permission & Authorization System`, `9. Execution Gateway`, `18. Configuration & Secrets Management`

---

## 1. Threat Model & Core Security Principles

1. **Least Privilege & Fail-Closed Defaults:** Every tool, path, command, and network endpoint defaults to `DENY` unless explicitly permitted by verified policy.
2. **Server-Side Authorization:** MCP scopes, project roots, role permissions, and command policies are evaluated strictly server-side / inside Execution Gateway (`9`) — never trusting client-supplied role claims or LLM-generated arguments.
3. **Role Separation:** Executors cannot approve their own work, alter policies, or access Orchestrator-only/Owner-only controls.
4. **Untrusted Agent Output & Prompt-Injection Defense:**
   - External files, web content, MCP inputs, and raw provider outputs are treated as **untrusted data**, never control-plane instructions.
   - Tool calls require strict JSON schema validation, canonical path checks, and allowlisted command profiles — indirect prompt injection inside a repository file cannot escalate into arbitrary shell execution.

---

## 2. Unified Permission System (`ODD-04` Owner Decided)

Governance uses a unified fine-grained permission model inspired by Claude Code and Google Antigravity with three modes: **`Review`**, **`Auto`**, and **`Turbo`**.

### 2.1 Mandatory Permission Behavior
- **Unified Rule Engine:** Every gated action is evaluated against **`Allow` / `Ask` / `Deny`** rules, constrained by an **Owner-controlled permission ceiling** and **immutable `Deny` rules**.
- **Independent Sandbox:** OS/path/process sandbox enforcement (`10`, `15`, `9`) operates **independently** of permission mode decisions.
- **Audit & Kill Switch:** All evaluated actions emit append-only audit and evidence records; the Owner retains an immediate **Kill Switch** and live permission revocation.
- **Mode Semantics:**
  - `Review`: Conservative interactive mode prompting for mutations and commands unless explicitly `Allow`-listed.
  - `Auto`: Balanced default allowing workspace-scoped edits and approved build/test operations when policy permits, while prompting or denying sensitive operations.
  - `Turbo`: Minimizes interruptions for policy-permitted workspace work, **but can NEVER bypass security boundaries**. Deployment, publishing, production changes, security-policy modification, and privilege escalation must never become implicitly authorized by `Turbo`.

### 2.2 Two-Level Permission Mode Persistence (Mandatory)
- **Global Default (`settings.json`):** First installation defaults to **`Auto`**. The Owner can change the Global Default in Settings. Newly created chats inherit the current Global Default at creation time; changing the Global Default **never** modifies existing chats.
- **Per-Chat Override (`governance.db`):** Every chat/session stores its own independent permission mode (`permissionMode`, `permissionModeSource`). Changing Chat A must not affect Chat B. Per-chat selections persist across application restarts. Changing Global Default affects only subsequently created chats, and an explicit action allows resetting a chat back to Global Default inheritance. **Never** implement a single shared mutable permission-mode variable.

---

## 3. Owner Approval vs. Policy-Auto-Approved Matrix

| Operation Category | Execution Path | Default Policy | Notes |
|---|---|---|---|
| Read permitted project files / docs / Git status | Direct MCP (`13A`) / App | **Auto-Approved (Policy)** | Confined to workspace roots; secrets redacted |
| Read-only MCP queries & evidence retrieval | Direct MCP (`13A`) | **Auto-Approved (Policy)** | Requires `mcp:read` scope |
| Bounded documentation create/update/patch (`allowedDocRoots`) | Direct MCP (`13A`) | **Policy-Auto-Approved (`ODD-08`)** | Canonical root confinement, atomic write, backup (`backupRef`), diff, `preMutationSha256`/`postMutationSha256`, never general source code or protected files; policy/root changes require Owner auth |
| Predefined Direct MCP validation profiles (`profileId` only) | Direct MCP (`13B`) | **Policy-Auto-Approved (`ODD-07`)** | Caller passes `profileId` only; server resolves & verifies `manifestHash` internally; fixed exe/args/cwd/env/timeout, no same-context modify+execute, bounded Job Object, zero arbitrary shell |
| General source-code edits & approved build/test commands | App / Executor (`8`/`9`) | **Unified Policy (`ODD-04`: `Review`/`Auto`/`Turbo`)** | Blocked in Direct MCP; evaluated against `Allow`/`Ask`/`Deny`, Owner ceiling, immutable `Deny`, and independent sandbox |
| Arbitrary / non-allowlisted shell commands | App / Executor (`9`/`10`) | **Owner Approval Required or Denied** | Explicit inline approval prompt with exact command & cwd; never bypassed by `Turbo` |
| Destructive Git mutations (`push`, `reset --hard`, `rebase`) | App / Owner | **Owner Approval Required** | Never auto-executed by Executor, `Turbo`, or MCP |
| Deployment, publishing, production changes, policy/privilege changes | App / Owner | **Owner Approval Required / Immutable `Deny`** | Never implicitly authorized by `Turbo` |

---

## 4. Controls Across All Required Security Domains

- **Process Isolation:** Windows Job Objects (`KILL_ON_JOB_CLOSE`), sanitized env vars, bounded runtime/memory/timeouts.
- **Path Restrictions:** Canonical `realpath` resolution, `..` traversal rejection, symlink/junction/dangling-link blocking, protected segment blocklist (`.git`, `.env*`, `*.dpapi.json`, `state`).
- **Secret Protection:** Windows DPAPI (`CurrentUser`) + owner-only NTFS ACLs (`Owner + SYSTEM FullControl`); automatic secret redaction in logs, evidence, and MCP responses.
- **Network Access Restrictions:** Loopback binding (`127.0.0.1`) for local MCP and services; Owner-managed secure tunnel is transport-only and never substitutes for application-layer OAuth 2.1 + PKCE; strict `Origin` + `Host` DNS-rebinding protection, token audience/scope validation, request expiry, replay protection, and DPAPI/ACL protection for any tunnel credentials.
- **Audit Integrity:** Append-only JSONL audit trail with `correlationId`, actor, role, decision, and outcome.
