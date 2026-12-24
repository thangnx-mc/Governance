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

## 2. Owner Approval vs. Policy-Auto-Approved Matrix

| Operation Category | Default Policy | Notes |
|---|---|---|
| Read permitted project files / docs / Git status | **Auto-Approved (Policy)** | Confined to workspace roots; secrets redacted |
| Read-only MCP Mode B queries (authenticated) | **Auto-Approved (Policy)** | Requires `mcp:read` scope |
| Run pre-defined build/test profile (`dotnet test`, `node --test`) | **Configurable (Auto or Approval)** | Governed by project profile allowlist (`ODD-04`) |
| Edit files inside assigned workspace / worktree | **Configurable (Auto or Approval)** | Never `.git/`, `.env`, `*.dpapi.json`, or outside root |
| Arbitrary / non-allowlisted shell commands | **Owner Approval Required** | Explicit inline approval prompt with exact command & cwd |
| Destructive Git mutations (`push`, `reset --hard`, `rebase`) | **Owner Approval Required** | Never auto-executed by Executor or MCP |
| External network calls / cloud deploy / secret changes | **Owner Approval Required** | Disabled for Executors by default |

---

## 3. Controls Across All Required Security Domains

- **Process Isolation:** Windows Job Objects (`KILL_ON_JOB_CLOSE`), sanitized env vars, bounded runtime/memory/timeouts.
- **Path Restrictions:** Canonical `realpath` resolution, `..` traversal rejection, symlink/junction/dangling-link blocking, protected segment blocklist (`.git`, `.env*`, `*.dpapi.json`, `state`).
- **Secret Protection:** Windows DPAPI (`CurrentUser`) + owner-only NTFS ACLs (`Owner + SYSTEM FullControl`); automatic secret redaction in logs, evidence, and MCP responses.
- **Network Access Restrictions:** Loopback binding for local services; strict `Origin` + `Host` DNS-rebinding protection; HTTPS + OAuth 2.1 PKCE for remote MCP.
- **Audit Integrity:** Append-only JSONL audit trail with `correlationId`, actor, role, decision, and outcome.
